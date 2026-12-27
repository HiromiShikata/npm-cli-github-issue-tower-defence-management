export type AttachmentKind = 'image' | 'video' | 'other';

export const CONSOLE_IMAGE_CACHE_NAME = 'console-image-v1';

export const BARE_GITHUB_ATTACHMENT_URL_PATTERN =
  /^https:\/\/github\.com\/user-attachments\/assets\/[A-Za-z0-9_-]+$/;

export const collectBareAttachmentUrls = (markdown: string): string[] => {
  const found = new Set<string>();
  for (const line of markdown.split('\n')) {
    const url = line.trim();
    if (BARE_GITHUB_ATTACHMENT_URL_PATTERN.test(url)) found.add(url);
  }
  return [...found];
};

export const buildAttachmentKindUrl = (src: string, itemUrl: string): string =>
  `/api/attachment-kind?url=${encodeURIComponent(src)}&itemUrl=${encodeURIComponent(itemUrl)}`;

export const buildAttachmentMediaUrl = (src: string, itemUrl: string): string =>
  `/api/media?url=${encodeURIComponent(src)}&itemUrl=${encodeURIComponent(itemUrl)}`;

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

export const readStoredVideoAttachmentKind = async (
  src: string,
  itemUrl: string,
  cacheStorage: Pick<CacheStorage, 'open'> | undefined = typeof caches ===
  'undefined'
    ? undefined
    : caches,
): Promise<AttachmentKind | undefined> => {
  if (cacheStorage === undefined) return undefined;
  const cacheKey = storedMediaCacheKeyOf(buildAttachmentMediaUrl(src, itemUrl));
  if (cacheKey === null) return undefined;
  const cache = await cacheStorage.open(CONSOLE_IMAGE_CACHE_NAME);
  const response = await cache.match(cacheKey);
  return response?.headers.get('content-type')?.startsWith('video/')
    ? 'video'
    : undefined;
};
