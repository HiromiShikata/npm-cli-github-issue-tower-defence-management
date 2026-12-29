import { createHash } from 'node:crypto';
import {
  type ConsoleV2RepositoryTokenResolver,
  type ConsoleV2UpstreamFetch,
  fetchConsoleV2UpstreamFollowingRedirects,
  parseConsoleV2UpstreamUrl,
  readConsoleV2UpstreamBody,
  resolveConsoleV2RepositoryToken,
} from './consoleV2GitHubUpstream';
import type { ConsoleV2HttpResponse } from './consoleV2HttpRequest';

export const CONSOLE_V2_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

const RASTER_IMAGE_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);

const jsonError = (
  statusCode: number,
  error: string,
): ConsoleV2HttpResponse => ({
  kind: 'json',
  statusCode,
  body: { error },
});

// Fetches one image from an allowed GitHub host for the console. An image that
// is not a raster type, or is larger than the limit, is refused. A response
// that GitHub marks as an immutable asset may be cached by the browser for a
// year; any other image for five minutes.
export const consoleV2ImageProxyResponse = async (input: {
  url: string;
  itemUrl: string;
  resolveToken: ConsoleV2RepositoryTokenResolver | undefined;
  fetchUpstream: ConsoleV2UpstreamFetch;
  maxBytes?: number;
}): Promise<ConsoleV2HttpResponse> => {
  const tokenResult = resolveConsoleV2RepositoryToken(
    input.itemUrl,
    input.resolveToken,
  );
  if (!tokenResult.ok)
    return jsonError(tokenResult.statusCode, tokenResult.error);
  const allowedUrl = parseConsoleV2UpstreamUrl(input.url);
  if (allowedUrl === null) return jsonError(400, 'url not in allowed domain');
  const fetched = await fetchConsoleV2UpstreamFollowingRedirects(
    allowedUrl,
    tokenResult.token,
    {},
    input.fetchUpstream,
  );
  if (!fetched.ok) return jsonError(fetched.statusCode, fetched.error);
  const upstream = fetched.response;
  if (upstream.status < 200 || upstream.status >= 300) {
    await upstream.body?.cancel();
    return jsonError(502, `upstream ${upstream.status}`);
  }
  const contentType = upstream.headers['content-type'];
  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (
    contentType === undefined ||
    mediaType === undefined ||
    !RASTER_IMAGE_CONTENT_TYPES.has(mediaType)
  ) {
    await upstream.body?.cancel();
    return jsonError(415, 'unsupported image content type');
  }
  const maxBytes = input.maxBytes ?? CONSOLE_V2_IMAGE_MAX_BYTES;
  const declaredLength = Number(upstream.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await upstream.body?.cancel();
    return jsonError(413, 'image is too large');
  }
  const bytes = await readConsoleV2UpstreamBody(upstream.body, maxBytes);
  if (bytes === null) return jsonError(413, 'image is too large');
  const isImmutable =
    allowedUrl.hostname === 'github.com' ||
    allowedUrl.hostname === 'user-images.githubusercontent.com' ||
    allowedUrl.hostname === 'private-user-images.githubusercontent.com';
  return {
    kind: 'bytes',
    statusCode: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': isImmutable
        ? 'private, max-age=31536000, immutable'
        : 'private, max-age=300',
      ETag: `"${createHash('sha1').update(bytes).digest('hex')}"`,
      'X-Content-Type-Options': 'nosniff',
    },
    body: bytes,
  };
};
