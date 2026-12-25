import {
  prefetchAttachmentKinds,
  readCachedAttachmentKind,
} from '../hooks/useAttachmentKinds';
import { buildAttachmentMediaUrl } from './attachmentMedia';
import { recordClientDiagnostic } from './clientDiagnostics';
import { CONSOLE_IMAGE_CACHE_NAME } from './consoleImagePrefetch';
import { fetchConsolePrefetch } from './consolePrefetchAbort';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';

export type ConsoleMediaFetch = (
  url: string,
  signal?: AbortSignal,
) => Promise<Response>;

const fetchSameOrigin: ConsoleMediaFetch = fetchConsolePrefetch;

const waitForBackgroundSlot = async (
  gate: ConsoleRequestPriorityGate,
): Promise<() => void> => {
  const release = gate.tryStartBackground('speculative', 'detail');
  if (release !== null) return release;
  return new Promise<() => void>((resolve) => {
    let unsubscribe: (() => void) | null = null;
    const tryStart = (): void => {
      const nextRelease = gate.tryStartBackground('speculative', 'detail');
      if (nextRelease === null) return;
      unsubscribe?.();
      resolve(nextRelease);
    };
    unsubscribe = gate.onBackgroundMayStart(tryStart, 'speculative');
    tryStart();
  });
};

const downloadVideo = async (
  proxyUrl: string,
  fetchUrl: ConsoleMediaFetch,
  gate: ConsoleRequestPriorityGate,
): Promise<void> => {
  let retryAfterForeground = true;
  while (retryAfterForeground) {
    retryAfterForeground = false;
    const release = await waitForBackgroundSlot(gate);
    const controller = new AbortController();
    let foregroundStarted = false;
    const unsubscribeForeground = gate.onForegroundStart(() => {
      foregroundStarted = true;
      controller.abort();
      release();
    });
    try {
      const response = await fetchUrl(proxyUrl, controller.signal);
      await response.blob();
    } catch (cause: unknown) {
      if (!foregroundStarted) {
        console.warn('Failed to prefetch an attachment video:', cause);
      }
    } finally {
      unsubscribeForeground();
      release();
    }
    retryAfterForeground = foregroundStarted;
  }
};

export const prefetchAttachmentVideos = async (
  itemUrl: string,
  sources: readonly string[],
  fetchUrl: ConsoleMediaFetch = fetchSameOrigin,
  gate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
): Promise<void> => {
  await prefetchAttachmentKinds(itemUrl, sources, fetchUrl);
  for (const src of sources) {
    try {
      const kind = readCachedAttachmentKind(itemUrl, src);
      if (kind !== 'video') continue;
      const proxyUrl = buildAttachmentMediaUrl(src, itemUrl);
      const cacheKey = storedMediaCacheKeyOf(proxyUrl);
      if (cacheKey !== null && typeof caches !== 'undefined') {
        const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
        if ((await cache.match(cacheKey)) !== undefined) continue;
      }
      await downloadVideo(proxyUrl, fetchUrl, gate);
    } catch (cause: unknown) {
      console.warn('Failed to prefetch an attachment video:', cause);
    }
  }
};

const MEDIA_REPOSITORY_PATTERN =
  /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/\d+$/;

const RETAINED_STORED_VIDEO_LIMIT = 8;
const retainedStoredVideos = new Map<string, HTMLVideoElement>();
const storedVideoWarmupHost = document.createElement('div');
storedVideoWarmupHost.style.position = 'fixed';
storedVideoWarmupHost.style.left = '-10000px';
storedVideoWarmupHost.style.top = '0';
storedVideoWarmupHost.style.width = '1px';
storedVideoWarmupHost.style.height = '1px';
storedVideoWarmupHost.style.overflow = 'hidden';
storedVideoWarmupHost.style.opacity = '0';
storedVideoWarmupHost.style.pointerEvents = 'none';
document.body.append(storedVideoWarmupHost);

export const storedMediaCacheKeyOf = (proxyUrl: string): string | null => {
  const params = new URL(proxyUrl, window.location.href).searchParams;
  const mediaUrl = params.get('url');
  const itemUrl = params.get('itemUrl');
  if (mediaUrl === null || itemUrl === null) return null;
  const match = MEDIA_REPOSITORY_PATTERN.exec(itemUrl);
  if (match === null) return null;
  return `/api/media?url=${encodeURIComponent(mediaUrl)}&repo=${encodeURIComponent(`${match[1]}/${match[2]}`)}`;
};

const lookupStoredMediaResponse = async (
  proxyUrl: string,
): Promise<Response | undefined> => {
  if (typeof caches === 'undefined') return undefined;
  const cacheKey = storedMediaCacheKeyOf(proxyUrl);
  if (cacheKey === null) return undefined;
  const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
  return cache.match(cacheKey);
};

export const hasStoredMediaCopy = async (
  proxyUrl: string,
): Promise<boolean> => {
  try {
    return (await lookupStoredMediaResponse(proxyUrl)) !== undefined;
  } catch (cause: unknown) {
    console.warn('Failed to look up the stored copy of a video:', cause);
    return false;
  }
};

export const hasStoredVideoCopy = async (
  proxyUrl: string,
): Promise<boolean> => {
  try {
    const response = await lookupStoredMediaResponse(proxyUrl);
    return response?.headers.get('content-type')?.startsWith('video/') ?? false;
  } catch (cause: unknown) {
    console.warn('Failed to look up the stored video copy:', cause);
    return false;
  }
};

export const prefetchStoredMediaCopy = async (
  proxyUrl: string,
): Promise<void> => {
  if (await hasStoredMediaCopy(proxyUrl)) return;
  try {
    const response = await fetchConsolePrefetch(proxyUrl);
    if (response.ok) await response.blob();
  } catch (cause: unknown) {
    console.warn('Failed to prefetch the displayed media copy:', cause);
  }
};

export const recordVideoShownWhenLoaded = (video: HTMLVideoElement): void => {
  const src = video.getAttribute('src');
  if (src === null) return;
  const startedAt = performance.now();
  const cacheHitPromise = hasStoredMediaCopy(src);
  const record = (): void => {
    const elapsedMs = Math.round(performance.now() - startedAt);
    void cacheHitPromise.then((cacheHit) => {
      recordClientDiagnostic({
        type: 'media_shown',
        mediaKind: 'video',
        cacheHit,
        elapsedMs,
      });
    });
  };
  if (video.readyState >= 2) {
    record();
    return;
  }
  video.addEventListener('loadeddata', record, { once: true });
};

export const takeRetainedStoredVideo = (
  proxyUrl: string,
): HTMLVideoElement | null => {
  const video = retainedStoredVideos.get(proxyUrl) ?? null;
  if (video !== null) retainedStoredVideos.delete(proxyUrl);
  return video;
};

export const retainStoredVideo = (proxyUrl: string): HTMLVideoElement => {
  const retainedVideo = retainedStoredVideos.get(proxyUrl);
  if (retainedVideo !== undefined) return retainedVideo;
  if (retainedStoredVideos.size >= RETAINED_STORED_VIDEO_LIMIT) {
    const oldestUrl =
      [...retainedStoredVideos.entries()].find(
        ([, video]) => video.readyState < 2,
      )?.[0] ?? retainedStoredVideos.keys().next().value;
    if (oldestUrl !== undefined) {
      const oldestVideo = retainedStoredVideos.get(oldestUrl);
      retainedStoredVideos.delete(oldestUrl);
      oldestVideo?.removeAttribute('src');
      oldestVideo?.load();
      oldestVideo?.remove();
    }
  }
  const video = document.createElement('video');
  video.preload = 'auto';
  video.src = proxyUrl;
  storedVideoWarmupHost.append(video);
  video.load();
  retainedStoredVideos.set(proxyUrl, video);
  return video;
};
