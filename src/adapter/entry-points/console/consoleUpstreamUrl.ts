const LEGACY_GITHUB_ASSETS_PATH =
  /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/assets\/[0-9]+\/[A-Za-z0-9_-]+$/;

export const resolveAllowedUpstreamUrl = (url: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const rest = parsed.pathname.slice(1) + parsed.search;
  switch (parsed.hostname) {
    case 'github.com':
      return parsed.pathname.startsWith('/user-attachments/') ||
        LEGACY_GITHUB_ASSETS_PATH.test(parsed.pathname)
        ? 'https://github.com/' + rest
        : null;
    case 'user-images.githubusercontent.com':
      return 'https://user-images.githubusercontent.com/' + rest;
    case 'private-user-images.githubusercontent.com':
      return 'https://private-user-images.githubusercontent.com/' + rest;
    case 'raw.githubusercontent.com':
      return 'https://raw.githubusercontent.com/' + rest;
    case 'avatars.githubusercontent.com':
      return 'https://avatars.githubusercontent.com/' + rest;
    case 'objects.githubusercontent.com':
      return 'https://objects.githubusercontent.com/' + rest;
    case 'release-assets.githubusercontent.com':
      return 'https://release-assets.githubusercontent.com/' + rest;
    case 'camo.githubusercontent.com':
      return 'https://camo.githubusercontent.com/' + rest;
    case 'media.githubusercontent.com':
      return 'https://media.githubusercontent.com/' + rest;
    default:
      return null;
  }
};
