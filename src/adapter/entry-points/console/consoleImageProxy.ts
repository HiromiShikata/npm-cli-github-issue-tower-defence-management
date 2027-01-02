import { createHash } from 'crypto';
import { resolveAllowedUpstreamUrl } from './consoleUpstreamUrl';
const RASTER_IMAGE_CONTENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);
const UPSTREAM_REQUEST_TIMEOUT_MILLISECONDS = 10000;

const isRasterImageContentType = (
  contentType: string | null,
): contentType is string =>
  contentType !== null &&
  RASTER_IMAGE_CONTENT_TYPES.has(
    contentType.split(';', 1)[0].trim().toLowerCase(),
  );

export const parseAllowedImageUrl = (url: string): URL | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') {
    return null;
  }
  return resolveAllowedUpstreamUrl(url) === null ? null : parsed;
};

export const isAllowedImageUrl = (url: string): boolean =>
  parseAllowedImageUrl(url) !== null;

export const isImmutableImageUrl = (url: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return (
    (parsed.hostname === 'github.com' &&
      resolveAllowedUpstreamUrl(url) !== null) ||
    parsed.hostname === 'user-images.githubusercontent.com' ||
    parsed.hostname === 'private-user-images.githubusercontent.com'
  );
};

export type ProxiedImageSuccess = {
  ok: true;
  contentType: string;
  body: Buffer;
};

export type ProxiedImageFailure = {
  ok: false;
  statusCode: number;
  error: string;
};

export type ProxiedImageResult = ProxiedImageSuccess | ProxiedImageFailure;

export type ImageByteCache = {
  getOrLoad(
    key: string,
    immutable: boolean,
    load: () => Promise<ProxiedImageResult>,
  ): Promise<ProxiedImageResult>;
};

export const createImageByteCache = (options: {
  maxTotalBytes: number;
  maxEntryBytes: number;
  immutableTtlMs: number;
  mutableTtlMs: number;
  now?: () => number;
}): ImageByteCache => {
  const now = options.now ?? Date.now;
  const entries = new Map<
    string,
    { result: ProxiedImageSuccess; expiresAt: number }
  >();
  const inFlight = new Map<string, Promise<ProxiedImageResult>>();
  let totalBytes = 0;
  const evict = (): void => {
    while (totalBytes > options.maxTotalBytes) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      const entry = entries.get(oldest);
      entries.delete(oldest);
      if (entry !== undefined) totalBytes -= entry.result.body.length;
    }
  };
  return {
    getOrLoad: (key, immutable, load) => {
      const existing = entries.get(key);
      if (existing !== undefined && existing.expiresAt > now()) {
        entries.delete(key);
        entries.set(key, existing);
        return Promise.resolve(existing.result);
      }
      if (existing !== undefined) {
        entries.delete(key);
        totalBytes -= existing.result.body.length;
      }
      const running = inFlight.get(key);
      if (running !== undefined) return running;
      const promise = load().then((result) => {
        if (result.ok && result.body.length <= options.maxEntryBytes) {
          entries.set(key, {
            result,
            expiresAt:
              now() +
              (immutable ? options.immutableTtlMs : options.mutableTtlMs),
          });
          totalBytes += result.body.length;
          evict();
        }
        return result;
      });
      inFlight.set(key, promise);
      void promise.then(
        () => inFlight.delete(key),
        () => inFlight.delete(key),
      );
      return promise;
    },
  };
};

export type ImageFetcher = (
  url: string,
  headers: Record<string, string>,
) => Promise<{
  status: number;
  contentType: string | null;
  body: Buffer;
}>;

const defaultImageFetcher: ImageFetcher = async (url, headers) => {
  const resolved = resolveAllowedUpstreamUrl(url);
  if (resolved === null) {
    throw new Error('url not in allowed domain');
  }
  const abortController = new AbortController();
  const timeoutHandle = setTimeout(
    () => abortController.abort(),
    UPSTREAM_REQUEST_TIMEOUT_MILLISECONDS,
  );
  try {
    const response = await fetch(resolved, {
      headers,
      redirect: 'follow',
      signal: abortController.signal,
    });
    const arrayBuffer = await response.arrayBuffer();
    return {
      status: response.status,
      contentType: response.headers.get('content-type'),
      body: Buffer.from(arrayBuffer),
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
};

export const fetchProxiedImage = async (
  url: string,
  githubToken: string,
  fetcher: ImageFetcher = defaultImageFetcher,
  cache?: ImageByteCache,
): Promise<ProxiedImageResult> => {
  if (url.length === 0) {
    return { ok: false, statusCode: 400, error: 'missing url parameter' };
  }
  const allowedUrl = parseAllowedImageUrl(url);
  if (allowedUrl === null) {
    return { ok: false, statusCode: 400, error: 'url not in allowed domain' };
  }
  const load = async (): Promise<ProxiedImageResult> => {
    let result: {
      status: number;
      contentType: string | null;
      body: Buffer;
    };
    try {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      try {
        result = await Promise.race([
          fetcher(allowedUrl.toString(), {
            Authorization: `token ${githubToken}`,
          }),
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(
              () => reject(new Error('upstream request timed out')),
              UPSTREAM_REQUEST_TIMEOUT_MILLISECONDS,
            );
          }),
        ]);
      } finally {
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`[console-image-proxy] ${detail}`);
      return { ok: false, statusCode: 502, error: `proxy error: ${detail}` };
    }
    if (result.status < 200 || result.status >= 300) {
      const logUrl = new URL(allowedUrl.toString());
      logUrl.search = '';
      console.error(
        `[console-image-proxy] upstream status ${result.status} url ${logUrl.toString()}`,
      );
      return {
        ok: false,
        statusCode: result.status,
        error: `upstream ${result.status}`,
      };
    }
    const contentType = result.contentType;
    if (!isRasterImageContentType(contentType)) {
      return {
        ok: false,
        statusCode: 415,
        error: 'unsupported image content type',
      };
    }
    return {
      ok: true,
      contentType: contentType ?? 'application/octet-stream',
      body: result.body,
    };
  };
  if (cache === undefined) return load();
  const key = createHash('sha256')
    .update(`${githubToken}:${allowedUrl.toString()}`)
    .digest('hex');
  return cache.getOrLoad(key, isImmutableImageUrl(allowedUrl.toString()), load);
};

export const computeImageEntityTag = (body: Buffer): string =>
  `"${createHash('sha1').update(body).digest('hex')}"`;
