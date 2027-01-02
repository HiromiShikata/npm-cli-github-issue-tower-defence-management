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

const VIDEO_RETRY_BASE_MS = 8000;
const VIDEO_RETRY_MAX_MS = 10 * 60 * 1000;

type VideoRetry = {
  proxyUrl: string;
  cacheKey: string | null;
  fetchUrl: ConsoleMediaFetch;
  gate: ConsoleRequestPriorityGate;
  dependencies: VideoPrefetchDependencies;
  retryCount: number;
  timer: number;
};

const videoRetries = new Map<string, VideoRetry>();

const videoRetryKeyOf = (proxyUrl: string, cacheKey: string | null): string =>
  cacheKey ?? proxyUrl;

const cancelVideoRetry = (retryKey: string): void => {
  const retry = videoRetries.get(retryKey);
  if (retry === undefined) return;
  window.clearTimeout(retry.timer);
  videoRetries.delete(retryKey);
};

const storeAssembledVideoCopy = async (
  cacheKey: string,
  chunks: Uint8Array[],
  contentType: string,
): Promise<void> => {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
  await cache.put(
    cacheKey,
    new Response(new Blob(chunks as BlobPart[], { type: contentType }), {
      headers: { 'Content-Type': contentType },
    }),
  );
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
  for (;;) {
    const next = await reader.read();
    if (next.done) return;
    download.chunks.push(next.value);
    download.receivedBytes += next.value.byteLength;
  }
};

const MAX_ATTEMPTS_WITHOUT_PROGRESS = 3;

class StructuralVideoResponseError extends Error {}

const downloadVideo = async (
  proxyUrl: string,
  cacheKey: string | null,
  fetchUrl: ConsoleMediaFetch,
  gate: ConsoleRequestPriorityGate,
  dependencies: VideoPrefetchDependencies,
): Promise<boolean> => {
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
    await whenImagesIdle();
    let release = await waitForBackgroundSlot(gate);
    while (!isImagesIdle()) {
      release();
      await whenImagesIdle();
      release = await waitForBackgroundSlot(gate);
    }
    const controller = new AbortController();
    const receivedAtAttemptStart = download.receivedBytes;
    let foregroundStarted = false;
    let completed = false;
    let sizeMismatch = false;
    let responseRejected = false;
    let structuralFailure = false;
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
      const response = await fetchUrl(proxyUrl, controller.signal, headers);
      try {
        acceptVideoResponse(response, download);
      } catch (cause: unknown) {
        responseRejected = true;
        throw cause;
      }
      const contentType = response.headers.get('content-type');
      if (
        contentType !== null &&
        !contentType.toLowerCase().startsWith('video/')
      ) {
        structuralFailure = true;
        throw new StructuralVideoResponseError(
          `Video response has content type ${contentType}`,
        );
      }
      if (contentType === null && download.responses === 1) {
        structuralFailure = true;
        throw new StructuralVideoResponseError(
          'Video response has no content type',
        );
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
      if (completed && download.responses > 1 && cacheKey !== null) {
        await storeAssembledVideo(
          cacheKey,
          download.chunks,
          download.contentType,
        );
      }
    } catch (cause: unknown) {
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
          !structuralFailure &&
          !responseRejected &&
          download.receivedBytes > 0 &&
          attemptsWithoutProgress < MAX_ATTEMPTS_WITHOUT_PROGRESS));
  }
  return (
    download.responses > 0 &&
    download.receivedBytes > 0 &&
    (download.totalBytes === null ||
      download.receivedBytes === download.totalBytes)
  );
};

const runVideoRetry = async (retryKey: string): Promise<void> => {
  const retry = videoRetries.get(retryKey);
  if (retry === undefined) return;
  videoRetries.delete(retryKey);
  const stored = await downloadVideo(
    retry.proxyUrl,
    retry.cacheKey,
    retry.fetchUrl,
    retry.gate,
    retry.dependencies,
  );
  if (!stored) {
    scheduleVideoRetry(
      retry.proxyUrl,
      retry.cacheKey,
      retry.fetchUrl,
      retry.gate,
      retry.dependencies,
      retry.retryCount + 1,
    );
  }
};

const scheduleVideoRetry = (
  proxyUrl: string,
  cacheKey: string | null,
  fetchUrl: ConsoleMediaFetch,
  gate: ConsoleRequestPriorityGate,
  dependencies: VideoPrefetchDependencies,
  retryCount = 0,
): void => {
  const retryKey = videoRetryKeyOf(proxyUrl, cacheKey);
  if (videoRetries.has(retryKey)) return;
  const delay = Math.min(
    VIDEO_RETRY_MAX_MS,
    VIDEO_RETRY_BASE_MS * 2 ** retryCount * (0.8 + Math.random() * 0.4),
  );
  const retry: VideoRetry = {
    proxyUrl,
    cacheKey,
    fetchUrl,
    gate,
    dependencies,
    retryCount,
    timer: 0,
  };
  retry.timer = window.setTimeout(() => {
    void runVideoRetry(retryKey);
  }, delay);
  videoRetries.set(retryKey, retry);
};

const runVideoRetriesImmediately = (): void => {
  for (const retryKey of [...videoRetries.keys()]) {
    const retry = videoRetries.get(retryKey);
    if (retry === undefined) continue;
    window.clearTimeout(retry.timer);
    void runVideoRetry(retryKey);
  }
};

window.addEventListener('online', runVideoRetriesImmediately);
window.addEventListener('pageshow', runVideoRetriesImmediately);
window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') runVideoRetriesImmediately();
});

export const prefetchAttachmentVideos = async (
  itemUrl: string,
  sources: readonly string[],
  fetchUrl: ConsoleMediaFetch = fetchSameOrigin,
  gate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
  dependencies: VideoPrefetchDependencies = {},
): Promise<void> => {
  await prefetchAttachmentKinds(itemUrl, sources, fetchUrl);
  for (const src of sources) {
    try {
      const kind = readCachedAttachmentKind(itemUrl, src);
      if (kind !== 'video') continue;
      const proxyUrl = buildAttachmentMediaUrl(src, itemUrl);
      const cacheKey = storedMediaCacheKeyOf(proxyUrl);
      const retryKey = videoRetryKeyOf(proxyUrl, cacheKey);
      cancelVideoRetry(retryKey);
      if (cacheKey !== null && typeof caches !== 'undefined') {
        const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
        if ((await cache.match(cacheKey)) !== undefined) continue;
      }
      const stored = await downloadVideo(
        proxyUrl,
        cacheKey,
        fetchUrl,
        gate,
        dependencies,
      );
      if (!stored) {
        scheduleVideoRetry(proxyUrl, cacheKey, fetchUrl, gate, dependencies);
      }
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
