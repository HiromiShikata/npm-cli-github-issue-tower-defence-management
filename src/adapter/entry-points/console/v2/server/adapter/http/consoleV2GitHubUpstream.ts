export type ConsoleV2UpstreamResponse = {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: ReadableStream<Uint8Array> | null;
};

export type ConsoleV2UpstreamFetch = (
  url: URL,
  headers: Readonly<Record<string, string>>,
) => Promise<ConsoleV2UpstreamResponse>;

export type ConsoleV2RepositoryTokenResolver = (owner: string) => string | null;

export type ConsoleV2UpstreamFailure = {
  ok: false;
  statusCode: number;
  error: string;
};

const GITHUB_ATTACHMENT_PATH = /^\/user-attachments\/.+/;
const LEGACY_GITHUB_ASSET_PATH =
  /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/assets\/[0-9]+\/[A-Za-z0-9_-]+$/;
const GITHUB_CONTENT_HOSTS: ReadonlySet<string> = new Set([
  'avatars.githubusercontent.com',
  'avatars0.githubusercontent.com',
  'avatars1.githubusercontent.com',
  'avatars2.githubusercontent.com',
  'avatars3.githubusercontent.com',
  'camo.githubusercontent.com',
  'media.githubusercontent.com',
  'objects.githubusercontent.com',
  'private-user-images.githubusercontent.com',
  'raw.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'repository-images.githubusercontent.com',
  'user-images.githubusercontent.com',
]);
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);
const MAX_REDIRECTS = 5;

// The hosts and paths the V2 server fetches on behalf of the console. Anything
// else, including plain http and a non-default port, is refused.
export const parseConsoleV2UpstreamUrl = (value: string): URL | null => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    return null;
  }
  if (url.hostname === 'github.com') {
    return GITHUB_ATTACHMENT_PATH.test(url.pathname) ||
      LEGACY_GITHUB_ASSET_PATH.test(url.pathname)
      ? url
      : null;
  }
  return GITHUB_CONTENT_HOSTS.has(url.hostname) ? url : null;
};

export const consoleV2RepositoryOwnerOf = (itemUrl: string): string | null => {
  const match =
    /^https:\/\/github\.com\/([^/]+)\/[^/]+\/(?:issues|pull)\/\d+$/.exec(
      itemUrl,
    );
  return match === null ? null : match[1];
};

export const resolveConsoleV2RepositoryToken = (
  itemUrl: string,
  resolveToken: ConsoleV2RepositoryTokenResolver | undefined,
): { ok: true; token: string } | ConsoleV2UpstreamFailure => {
  const owner = consoleV2RepositoryOwnerOf(itemUrl);
  if (owner === null) {
    return {
      ok: false,
      statusCode: 400,
      error: 'missing or unreadable itemUrl parameter',
    };
  }
  const token = resolveToken?.(owner) ?? null;
  if (token === null || token === '') {
    return {
      ok: false,
      statusCode: 502,
      error: 'github token is not configured',
    };
  }
  return { ok: true, token };
};

// Each redirect hop is checked against the same allowlist before it is
// followed. The token is sent only to the github.com origin it was issued for.
export const fetchConsoleV2UpstreamFollowingRedirects = async (
  start: URL,
  token: string,
  headers: Readonly<Record<string, string>>,
  fetchUpstream: ConsoleV2UpstreamFetch,
): Promise<
  { ok: true; response: ConsoleV2UpstreamResponse } | ConsoleV2UpstreamFailure
> => {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const hopHeaders =
      current.origin === start.origin
        ? { ...headers, Authorization: `token ${token}` }
        : { ...headers };
    const response = await fetchUpstream(current, hopHeaders);
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { ok: true, response };
    }
    await response.body?.cancel();
    const location = response.headers.location;
    if (location === undefined) {
      return {
        ok: false,
        statusCode: 502,
        error: 'upstream redirect without location',
      };
    }
    const next = parseConsoleV2UpstreamUrl(new URL(location, current).href);
    if (next === null) {
      return {
        ok: false,
        statusCode: 502,
        error: 'redirect to a refused host',
      };
    }
    current = next;
  }
  return { ok: false, statusCode: 502, error: 'too many redirects' };
};

// Reads the body up to maxBytes. A longer body is refused and its stream is
// cancelled, so the server never holds more than the limit.
export const readConsoleV2UpstreamBody = async (
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | null> => {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

export const defaultConsoleV2UpstreamFetch: ConsoleV2UpstreamFetch = async (
  url,
  headers,
) => {
  const response = await fetch(url, { headers, redirect: 'manual' });
  return {
    status: response.status,
    headers: Object.fromEntries(
      Array.from(response.headers.entries()).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    ),
    body: response.body,
  };
};
