const LEGACY_GITHUB_ASSETS_PATH =
  /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/assets\/[0-9]+\/[A-Za-z0-9_-]+$/;

const resolveAllowedHost = (
  hostname: string,
  pathname: string,
): string | null => {
  switch (hostname) {
    case 'github.com':
      return pathname.startsWith('/user-attachments/') ||
        LEGACY_GITHUB_ASSETS_PATH.test(pathname)
        ? 'github.com'
        : null;
    case 'user-images.githubusercontent.com':
      return 'user-images.githubusercontent.com';
    case 'private-user-images.githubusercontent.com':
      return 'private-user-images.githubusercontent.com';
    case 'raw.githubusercontent.com':
      return 'raw.githubusercontent.com';
    case 'avatars.githubusercontent.com':
      return 'avatars.githubusercontent.com';
    case 'objects.githubusercontent.com':
      return 'objects.githubusercontent.com';
    case 'release-assets.githubusercontent.com':
      return 'release-assets.githubusercontent.com';
    case 'camo.githubusercontent.com':
      return 'camo.githubusercontent.com';
    case 'media.githubusercontent.com':
      return 'media.githubusercontent.com';
    default:
      return null;
  }
};

export const resolveAllowedUpstreamUrl = (url: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = resolveAllowedHost(parsed.hostname, parsed.pathname);
  if (host === null) return null;
  return `https://${host}/${parsed.pathname.slice(1)}${parsed.search}`;
};
