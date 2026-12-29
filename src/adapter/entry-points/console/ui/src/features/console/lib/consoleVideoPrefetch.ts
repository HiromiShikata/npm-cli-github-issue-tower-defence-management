import {
  prefetchAttachmentKinds,
  readCachedAttachmentKind,
} from '../hooks/useAttachmentKinds';
import {
  buildAttachmentMediaUrl,
  CONSOLE_IMAGE_CACHE_NAME,
  storedMediaCacheKeyOf,
} from './attachmentMedia';
import { recordClientDiagnostic } from './clientDiagnostics';
import { fetchConsolePrefetch } from './consolePrefetchAbort';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';

export type ConsoleMediaFetch = (
  url: string,
  signal?: AbortSignal,
  headers?: Record<string, string>,
) => Promise<Response>;

export type VideoPrefetchDependencies = {
  whenImagesIdle?: () => Promise<void>;
  storeAssembledVideo?: (
    cacheKey: string,
    chunks: Uint8Array[],
    contentType: string,
  ) => Promise<void>;
};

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
  dependencies: VideoPrefetchDependencies = {},
): Promise<void> => {
  void dependencies;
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

export const RETAINED_STORED_VIDEO_LIMIT = 8;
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

export { storedMediaCacheKeyOf } from './attachmentMedia';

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
  const key = storedMediaCacheKeyOf(proxyUrl) ?? proxyUrl;
  const video = retainedStoredVideos.get(key) ?? null;
  if (video !== null) retainedStoredVideos.delete(key);
  return video;
};

export const lookupRetainedStoredVideo = (
  proxyUrl: string,
): HTMLVideoElement | null =>
  retainedStoredVideos.get(storedMediaCacheKeyOf(proxyUrl) ?? proxyUrl) ?? null;

const itemUrlOfProxyUrl = (proxyUrl: string): string | null =>
  new URL(proxyUrl, window.location.href).searchParams.get('itemUrl');

const releaseRetainedStoredVideo = (url: string): void => {
  const video = retainedStoredVideos.get(url);
  if (video === undefined) return;
  retainedStoredVideos.delete(url);
  if (video.parentElement !== storedVideoWarmupHost) return;
  video.removeAttribute('src');
  video.load();
  video.remove();
};

const consoleOpenedItemStartedVideoTake = (
  proxyUrl: string,
): HTMLVideoElement | null => {
  const video = window.consoleOpenedItemStartedVideo;
  if (video === undefined || video.getAttribute('src') !== proxyUrl) {
    return null;
  }
  delete window.consoleOpenedItemStartedVideo;
  video.style.cssText = '';
  return video;
};

const consoleStoredVideoCreate = (proxyUrl: string): HTMLVideoElement => {
  const video = document.createElement('video');
  video.controls = true;
  video.preload = 'auto';
  video.src = proxyUrl;
  video.load();
  return video;
};

export const retainStoredVideo = (proxyUrl: string): HTMLVideoElement => {
  const key = storedMediaCacheKeyOf(proxyUrl) ?? proxyUrl;
  const retainedVideo = retainedStoredVideos.get(key);
  if (retainedVideo !== undefined) {
    retainedStoredVideos.delete(key);
    retainedStoredVideos.set(key, retainedVideo);
    return retainedVideo;
  }
  const itemUrl = itemUrlOfProxyUrl(proxyUrl);
  while (retainedStoredVideos.size >= RETAINED_STORED_VIDEO_LIMIT) {
    const evictableEntry = [...retainedStoredVideos.entries()].find(
      ([, video]) =>
        itemUrl === null || itemUrlOfProxyUrl(video.src) !== itemUrl,
    );
    if (evictableEntry === undefined) break;
    releaseRetainedStoredVideo(evictableEntry[0]);
  }
  const video =
    consoleOpenedItemStartedVideoTake(proxyUrl) ??
    consoleStoredVideoCreate(proxyUrl);
  if (video.parentElement === null) storedVideoWarmupHost.append(video);
  retainedStoredVideos.set(key, video);
  return video;
};
