import { resolveAllowedUpstreamUrl } from './consoleUpstreamUrl';

const legacyGitHubAssetsUrl =
  'https://github.com/octo-org/octo-repo/assets/123456/0a07a387-df2a-4fb7-8adb-c1b98bce6526';

const allowedHosts = [
  'user-images.githubusercontent.com',
  'private-user-images.githubusercontent.com',
  'raw.githubusercontent.com',
  'avatars.githubusercontent.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'camo.githubusercontent.com',
  'media.githubusercontent.com',
];

describe('resolveAllowedUpstreamUrl', () => {
  it.each([
    [
      'https://user:secret@github.com:443/user-attachments/assets/x?download=1#fragment',
      'https://github.com/user-attachments/assets/x?download=1',
    ],
    [legacyGitHubAssetsUrl, legacyGitHubAssetsUrl],
    ...allowedHosts.map((host) => [
      `https://${host}/path/to/image.png?size=small#fragment`,
      `https://${host}/path/to/image.png?size=small`,
    ]),
  ])('resolves an allowed URL: %s', (url, expected) => {
    expect(resolveAllowedUpstreamUrl(url)).toBe(expected);
  });

  it.each([
    'https://github.com/other/path',
    'https://github.com/owner/repo/assets/abc/x',
    'http://github.com/user-attachments/assets/x',
    'https://evil.githubusercontent.com/x.png',
    'https://a.b.githubusercontent.com/x.png',
    'https://githubusercontent.com/x.png',
    'https://evil-githubusercontent.com/x.png',
    'not a URL',
  ])('rejects a disallowed URL: %s', (url) => {
    expect(resolveAllowedUpstreamUrl(url)).toBeNull();
  });
});
