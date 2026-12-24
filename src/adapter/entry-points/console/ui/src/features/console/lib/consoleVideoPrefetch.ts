import {
  type AttachmentKind,
  buildAttachmentKindUrl,
  buildAttachmentMediaUrl,
} from './attachmentMedia';
import { recordClientDiagnostic } from './clientDiagnostics';
import { CONSOLE_IMAGE_CACHE_NAME } from './consoleImagePrefetch';

export type ConsoleMediaFetch = (url: string) => Promise<Response>;

const fetchSameOrigin: ConsoleMediaFetch = (url) =>
  fetch(url, { credentials: 'same-origin' });

const isAttachmentKind = (value: unknown): value is AttachmentKind =>
  value === 'image' || value === 'video' || value === 'other';

const readAttachmentKind = async (
  src: string,
  itemUrl: string,
  fetchUrl: ConsoleMediaFetch,
): Promise<AttachmentKind | null> => {
  const response = await fetchUrl(buildAttachmentKindUrl(src, itemUrl));
  if (!response.ok) return null;
  const body: unknown = await response.json();
  return typeof body === 'object' &&
    body !== null &&
    'kind' in body &&
    isAttachmentKind(body.kind)
    ? body.kind
    : null;
};

export const prefetchAttachmentVideos = async (
  itemUrl: string,
  sources: readonly string[],
  fetchUrl: ConsoleMediaFetch = fetchSameOrigin,
): Promise<void> => {
  for (const src of sources) {
    try {
      const kind = await readAttachmentKind(src, itemUrl, fetchUrl);
      if (kind !== 'video') continue;
      const response = await fetchUrl(buildAttachmentMediaUrl(src, itemUrl));
      if (response.ok && typeof caches !== 'undefined') {
        const cacheKey = storedMediaCacheKeyOf(
          buildAttachmentMediaUrl(src, itemUrl),
        );
        if (cacheKey !== null) {
          const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
          await cache.put(cacheKey, response.clone());
        }
      }
      await response.body?.cancel();
    } catch (cause: unknown) {
      console.warn('Failed to prefetch an attachment video:', cause);
    }
  }
};

const MEDIA_REPOSITORY_PATTERN =
  /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/\d+$/;

export const storedMediaCacheKeyOf = (proxyUrl: string): string | null => {
  const params = new URL(proxyUrl, window.location.href).searchParams;
  const mediaUrl = params.get('url');
  const itemUrl = params.get('itemUrl');
  if (mediaUrl === null || itemUrl === null) return null;
  const match = MEDIA_REPOSITORY_PATTERN.exec(itemUrl);
  if (match === null) return null;
  return `/api/media?url=${encodeURIComponent(mediaUrl)}&repo=${encodeURIComponent(`${match[1]}/${match[2]}`)}`;
};

export const hasStoredMediaCopy = async (
  proxyUrl: string,
): Promise<boolean> => {
  try {
    if (typeof caches === 'undefined') return false;
    const cacheKey = storedMediaCacheKeyOf(proxyUrl);
    if (cacheKey === null) return false;
    const cache = await caches.open(CONSOLE_IMAGE_CACHE_NAME);
    return (await cache.match(cacheKey)) !== undefined;
  } catch (cause: unknown) {
    console.warn('Failed to look up the stored copy of a video:', cause);
    return false;
  }
};

export const recordVideoShownWhenLoaded = (video: HTMLVideoElement): void => {
  const src = video.getAttribute('src');
  if (src === null) return;
  const startedAt = performance.now();
  const cacheHitPromise = hasStoredMediaCopy(src);
  video.addEventListener(
    'loadeddata',
    () => {
      const elapsedMs = Math.round(performance.now() - startedAt);
      void cacheHitPromise.then((cacheHit) => {
        recordClientDiagnostic({
          type: 'media_shown',
          mediaKind: 'video',
          cacheHit,
          elapsedMs,
        });
      });
    },
    { once: true },
  );
};
