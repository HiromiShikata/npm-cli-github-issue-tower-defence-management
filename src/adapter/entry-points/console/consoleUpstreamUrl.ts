const LEGACY_GITHUB_ASSETS_PATH =
  /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/assets\/[0-9]+\/[A-Za-z0-9_-]+$/;
const RAW_PATH_CHARACTERS: Record<string, string> = {
  '%24': '$',
  '%26': '&',
  '%2B': '+',
  '%2C': ',',
  '%3A': ':',
  '%3B': ';',
  '%3D': '=',
  '%40': '@',
};

export const resolveAllowedUpstreamUrl = (url: string): string | null => {
  const encodePath = (pathname: string): string | null => {
    try {
      return pathname
        .slice(1)
        .split('/')
        .map((segment) =>
          encodeURIComponent(decodeURIComponent(segment)).replace(
            /%(24|26|2B|2C|3A|3B|3D|40)/g,
            (escape) => RAW_PATH_CHARACTERS[escape],
          ),
        )
        .join('/');
    } catch {
      return null;
    }
  };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.port !== '') return null;
  const path = encodePath(parsed.pathname);
  if (path === null) return null;
  if (/%(?![0-9A-Fa-f]{2})/.test(parsed.search)) return null;
  const query = parsed.search.length > 1 ? '?' + parsed.search.slice(1) : '';
  switch (parsed.hostname) {
    case 'github.com':
      return parsed.pathname.startsWith('/user-attachments/') ||
        LEGACY_GITHUB_ASSETS_PATH.test(parsed.pathname)
        ? 'https://github.com/' + path + query
        : null;
    case 'user-images.githubusercontent.com':
      return 'https://user-images.githubusercontent.com/' + path + query;
    case 'private-user-images.githubusercontent.com':
      return (
        'https://private-user-images.githubusercontent.com/' + path + query
      );
    case 'raw.githubusercontent.com':
      return 'https://raw.githubusercontent.com/' + path + query;
    case 'avatars.githubusercontent.com':
      return 'https://avatars.githubusercontent.com/' + path + query;
    case 'avatars0.githubusercontent.com':
      return 'https://avatars0.githubusercontent.com/' + path + query;
    case 'avatars1.githubusercontent.com':
      return 'https://avatars1.githubusercontent.com/' + path + query;
    case 'avatars2.githubusercontent.com':
      return 'https://avatars2.githubusercontent.com/' + path + query;
    case 'avatars3.githubusercontent.com':
      return 'https://avatars3.githubusercontent.com/' + path + query;
    case 'objects.githubusercontent.com':
      return 'https://objects.githubusercontent.com/' + path + query;
    case 'release-assets.githubusercontent.com':
      return 'https://release-assets.githubusercontent.com/' + path + query;
    case 'camo.githubusercontent.com':
      return 'https://camo.githubusercontent.com/' + path + query;
    case 'media.githubusercontent.com':
      return 'https://media.githubusercontent.com/' + path + query;
    case 'repository-images.githubusercontent.com':
      return 'https://repository-images.githubusercontent.com/' + path + query;
    default:
      return null;
  }
};
