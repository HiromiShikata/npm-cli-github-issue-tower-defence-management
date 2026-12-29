import {
  type ConsoleV2RepositoryTokenResolver,
  type ConsoleV2UpstreamFetch,
  fetchConsoleV2UpstreamFollowingRedirects,
  parseConsoleV2UpstreamUrl,
  resolveConsoleV2RepositoryToken,
} from './consoleV2GitHubUpstream';
import type { ConsoleV2HttpResponse } from './consoleV2HttpRequest';

const jsonError = (
  statusCode: number,
  error: string,
): ConsoleV2HttpResponse => ({
  kind: 'json',
  statusCode,
  body: { error },
});

// Streams an attachment that GitHub serves as a video, with Range requests
// passed through so the browser can seek. Any other content type is refused
// before its body is read.
export const consoleV2AttachmentMediaResponse = async (input: {
  url: string;
  itemUrl: string;
  range: string | undefined;
  resolveToken: ConsoleV2RepositoryTokenResolver | undefined;
  fetchUpstream: ConsoleV2UpstreamFetch;
}): Promise<ConsoleV2HttpResponse> => {
  const tokenResult = resolveConsoleV2RepositoryToken(
    input.itemUrl,
    input.resolveToken,
  );
  if (!tokenResult.ok)
    return jsonError(tokenResult.statusCode, tokenResult.error);
  const allowedUrl = parseConsoleV2UpstreamUrl(input.url);
  if (allowedUrl === null) return jsonError(400, 'url not in allowed domain');
  const headers: Record<string, string> =
    input.range === undefined ? {} : { Range: input.range };
  const fetched = await fetchConsoleV2UpstreamFollowingRedirects(
    allowedUrl,
    tokenResult.token,
    headers,
    input.fetchUpstream,
  );
  if (!fetched.ok) return jsonError(fetched.statusCode, fetched.error);
  const upstream = fetched.response;
  if (upstream.status !== 200 && upstream.status !== 206) {
    await upstream.body?.cancel();
    return jsonError(502, `upstream ${upstream.status}`);
  }
  const contentType = upstream.headers['content-type'];
  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (
    contentType === undefined ||
    mediaType === undefined ||
    !mediaType.startsWith('video/')
  ) {
    await upstream.body?.cancel();
    return jsonError(415, 'unsupported media content type');
  }
  if (upstream.body === null) return jsonError(502, 'upstream has no body');
  return {
    kind: 'stream',
    statusCode: upstream.status,
    headers: {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      ...(upstream.headers['content-length'] === undefined
        ? {}
        : { 'Content-Length': upstream.headers['content-length'] }),
      ...(upstream.headers['content-range'] === undefined
        ? {}
        : { 'Content-Range': upstream.headers['content-range'] }),
      'Cache-Control': 'private, max-age=300',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    },
    body: upstream.body,
  };
};
