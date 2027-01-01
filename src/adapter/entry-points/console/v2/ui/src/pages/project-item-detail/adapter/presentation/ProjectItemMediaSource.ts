const GITHUB_CONTENT_HOST_PATTERN =
  /^[a-z0-9][a-z0-9.-]*\.githubusercontent\.com$/;
const LEGACY_GITHUB_ASSET_PATH =
  /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/assets\/[0-9]+\/[A-Za-z0-9_-]+$/;
const LOCAL_ATTACHMENT_PATTERN = /^server-attachment:([0-9a-f-]+)$/i;
export const BARE_GITHUB_ATTACHMENT_URL_PATTERN =
  /^https:\/\/github\.com\/user-attachments\/assets\/[A-Za-z0-9_-]+$/;

const parseHttpsUrl = (value: string): URL | null => {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.port === '' ? url : null;
  } catch {
    return null;
  }
};

export const isProxyableGitHubUrl = (value: string): boolean => {
  const url = parseHttpsUrl(value);
  if (url === null) return false;
  if (url.hostname === 'github.com') {
    return (
      url.pathname.startsWith('/user-attachments/') ||
      LEGACY_GITHUB_ASSET_PATH.test(url.pathname)
    );
  }
  return GITHUB_CONTENT_HOST_PATTERN.test(url.hostname);
};

export const consoleImageProxyUrl = (src: string, itemUrl: string): string =>
  `/v2/api/img?url=${encodeURIComponent(src)}&itemUrl=${encodeURIComponent(itemUrl)}`;

export const consoleAttachmentMediaUrl = (
  src: string,
  itemUrl: string,
): string =>
  `/v2/api/media?url=${encodeURIComponent(src)}&itemUrl=${encodeURIComponent(itemUrl)}`;

export const localAttachmentUrlOf = (target: string): string | null => {
  const match = LOCAL_ATTACHMENT_PATTERN.exec(target.trim());
  return match === null
    ? null
    : `/v2/api/attachment-local?id=${encodeURIComponent(match[1])}`;
};

export const imageSourceOf = (
  target: string,
  itemUrl: string | null,
): string | null => {
  if (/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+=*$/i.test(target.trim()))
    return target.trim();
  const local = localAttachmentUrlOf(target);
  if (local !== null) return local;
  const trimmed = target.trim();
  if (trimmed.startsWith('/')) return trimmed;
  if (itemUrl === null || !isProxyableGitHubUrl(trimmed)) return null;
  return consoleImageProxyUrl(trimmed, itemUrl);
};
