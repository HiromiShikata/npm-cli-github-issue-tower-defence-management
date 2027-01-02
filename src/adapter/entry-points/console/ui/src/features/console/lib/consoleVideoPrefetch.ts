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
  isImagesIdle?: () => boolean;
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

type VideoDownload = {
  chunks: Uint8Array[];
  receivedBytes: number;
  totalBytes: number | null;
  responseEndBytes: number | null;
  contentType: string;
  responses: number;
};

const CONTENT_RANGE_PATTERN = /^bytes (\d+)-(\d+)\/(\d+)$/;

// MEASUREMENT ONLY - never merge
const markPrefetch = (event: string, detail: string): void => {
  const w = window as unknown as {
    __videoPrefetchMarks?: { t: number; event: string; detail: string }[];
  };
  w.__videoPrefetchMarks = w.__videoPrefetchMarks ?? [];
  w.__videoPrefetchMarks.push({ t: performance.now(), event, detail });
};
const targetLabelOf = (url: string): string =>
  decodeURIComponent(url).match(/production-video-target-\d+/)?.[0] ??
  url.slice(0, 60);

const storeAssembledVideoCopy = async (
  cacheKey: string,
  chunks: Uint8Array[],
  contentType: string,
): Promise<void> => {
  if (typeof caches === 'undefined') return;
  markPrefetch('store-start', cacheKey.slice(-40));
  const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
  markPrefetch('store-opened', cacheKey.slice(-40));
  const blob = new Blob(chunks as BlobPart[], { type: contentType });
  markPrefetch('assembled', cacheKey.slice(-40));
  await cache.put(
    cacheKey,
    new Response(blob, {
      headers: { 'Content-Type': contentType },
    }),
  );
  markPrefetch('store-done', cacheKey.slice(-40));
};

const acceptVideoResponse = (
  response: Response,
  download: VideoDownload,
): void => {
  if (response.status !== 200 && response.status !== 206) {
    throw new Error(`Video response status ${response.status}`);
  }
  download.responses += 1;
  download.contentType =
    response.headers.get('content-type') ?? download.contentType;
  if (response.status === 206) {
    const match = CONTENT_RANGE_PATTERN.exec(
      response.headers.get('content-range') ?? '',
    );
    const start = match === null ? null : Number(match[1]);
    const end = match === null ? null : Number(match[2]);
    if (start !== download.receivedBytes) {
      throw new Error(
        `Resumed video starts at byte ${start ?? 'unknown'}, expected ${download.receivedBytes}`,
      );
    }
    download.responseEndBytes = end === null ? null : end + 1;
    download.totalBytes = match === null ? null : Number(match[3]);
    return;
  }
  download.chunks = [];
  download.receivedBytes = 0;
  const contentLength = Number(response.headers.get('content-length'));
  download.totalBytes =
    Number.isSafeInteger(contentLength) && contentLength > 0
      ? contentLength
      : null;
  download.responseEndBytes = null;
};

const readVideoBody = async (
  response: Response,
  download: VideoDownload,
): Promise<void> => {
  if (response.body === null) return;
  const reader = response.body.getReader();
  let firstChunkMarked = false;
  for (;;) {
    const next = await reader.read();
    if (next.done) {
      markPrefetch('body-done', `bytes=${download.receivedBytes}`);
      return;
    }
    if (!firstChunkMarked) {
      firstChunkMarked = true;
      markPrefetch('first-chunk', `bytes=${next.value.byteLength}`);
    }
    download.chunks.push(next.value);
    download.receivedBytes += next.value.byteLength;
  }
};

const MAX_ATTEMPTS_WITHOUT_PROGRESS = 3;

const downloadVideo = async (
  proxyUrl: string,
  cacheKey: string | null,
  fetchUrl: ConsoleMediaFetch,
  gate: ConsoleRequestPriorityGate,
  dependencies: VideoPrefetchDependencies,
): Promise<void> => {
  const whenImagesIdle =
    dependencies.whenImagesIdle ?? (() => Promise.resolve());
  const isImagesIdle = dependencies.isImagesIdle ?? (() => true);
  const storeAssembledVideo =
    dependencies.storeAssembledVideo ?? storeAssembledVideoCopy;
  const download: VideoDownload = {
    chunks: [],
    receivedBytes: 0,
    totalBytes: null,
    responseEndBytes: null,
    contentType: 'video/mp4',
    responses: 0,
  };
  let retryInterruptedDownload = true;
  let attemptsWithoutProgress = 0;
  while (retryInterruptedDownload) {
    retryInterruptedDownload = false;
    markPrefetch('attempt-wait', targetLabelOf(proxyUrl));
    await whenImagesIdle();
    let release = await waitForBackgroundSlot(gate);
    while (!isImagesIdle()) {
      release();
      await whenImagesIdle();
      release = await waitForBackgroundSlot(gate);
    }
    markPrefetch('slot-acquired', targetLabelOf(proxyUrl));
    const controller = new AbortController();
    const receivedAtAttemptStart = download.receivedBytes;
    let foregroundStarted = false;
    let completed = false;
    let sizeMismatch = false;
    let responseRejected = false;
    const unsubscribeForeground = gate.onForegroundStart(() => {
      foregroundStarted = true;
      controller.abort();
      release();
    });
    try {
      const headers =
        download.receivedBytes > 0
          ? { Range: `bytes=${download.receivedBytes}-` }
          : undefined;
      markPrefetch(
        'request-start',
        `${targetLabelOf(proxyUrl)} range=${headers?.Range ?? '-'}`,
      );
      const response = await fetchUrl(proxyUrl, controller.signal, headers);
      markPrefetch(
        'response-headers',
        `${targetLabelOf(proxyUrl)} status=${response.status}`,
      );
      try {
        acceptVideoResponse(response, download);
      } catch (cause: unknown) {
        responseRejected = true;
        throw cause;
      }
      await readVideoBody(response, download);
      const hasCompleteVideo =
        download.totalBytes === null ||
        download.receivedBytes === download.totalBytes;
      if (!hasCompleteVideo && download.totalBytes !== null) {
        if (
          download.responseEndBytes === null ||
          download.receivedBytes !== download.responseEndBytes ||
          download.receivedBytes > download.totalBytes
        ) {
          sizeMismatch = true;
          throw new Error(
            `Video ended at ${download.receivedBytes} of ${download.totalBytes} bytes`,
          );
        }
      }
      if (hasCompleteVideo) {
        completed = true;
      }
      markPrefetch(
        'attempt-end',
        `${targetLabelOf(proxyUrl)} completed=${completed} foreground=${foregroundStarted}`,
      );
      if (completed && download.responses > 1 && cacheKey !== null) {
        await storeAssembledVideo(
          cacheKey,
          download.chunks,
          download.contentType,
        );
      }
    } catch (cause: unknown) {
      markPrefetch(
        'attempt-error',
        `${targetLabelOf(proxyUrl)} foreground=${foregroundStarted} ${String(cause).slice(0, 80)}`,
      );
      if (!foregroundStarted) {
        console.warn('Failed to prefetch an attachment video:', cause);
      }
    } finally {
      unsubscribeForeground();
      release();
    }
    attemptsWithoutProgress =
      download.receivedBytes > receivedAtAttemptStart
        ? 0
        : attemptsWithoutProgress + 1;
    retryInterruptedDownload =
      !completed &&
      (foregroundStarted ||
        (!sizeMismatch &&
          !responseRejected &&
          download.receivedBytes > 0 &&
          attemptsWithoutProgress < MAX_ATTEMPTS_WITHOUT_PROGRESS));
  }
};

export const prefetchAttachmentVideos = async (
  itemUrl: string,
  sources: readonly string[],
  fetchUrl: ConsoleMediaFetch = fetchSameOrigin,
  gate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
  dependencies: VideoPrefetchDependencies = {},
): Promise<void> => {
  markPrefetch('prefetch-start', itemUrl.slice(-30));
  await prefetchAttachmentKinds(itemUrl, sources, fetchUrl);
  markPrefetch('kinds-done', String(sources.length));
  for (const src of sources) {
    try {
      const kind = readCachedAttachmentKind(itemUrl, src);
      if (kind !== 'video') continue;
      const proxyUrl = buildAttachmentMediaUrl(src, itemUrl);
      const cacheKey = storedMediaCacheKeyOf(proxyUrl);
      markPrefetch('video-begin', targetLabelOf(proxyUrl));
      if (cacheKey !== null && typeof caches !== 'undefined') {
        const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
        if ((await cache.match(cacheKey)) !== undefined) {
          markPrefetch('cache-hit', targetLabelOf(proxyUrl));
          continue;
        }
      }
      await downloadVideo(proxyUrl, cacheKey, fetchUrl, gate, dependencies);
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
