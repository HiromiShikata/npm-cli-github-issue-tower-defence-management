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
  'avatars0.githubusercontent.com',
  'avatars1.githubusercontent.com',
  'avatars2.githubusercontent.com',
  'avatars3.githubusercontent.com',
  'repository-images.githubusercontent.com',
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
    'https://avatars4.githubusercontent.com/x.png',
    'https://a.b.githubusercontent.com/x.png',
    'https://githubusercontent.com/x.png',
    'https://evil-githubusercontent.com/x.png',
    'https://raw.githubusercontent.com:8443/o/r/main/a.png',
    'https://github.com:8443/user-attachments/assets/x',
    'not a URL',
  ])('rejects a disallowed URL: %s', (url) => {
    expect(resolveAllowedUpstreamUrl(url)).toBeNull();
  });

  it.each([
    [
      'https://github.com/user-attachments/assets/0a07a387-df2a-4fb7-8adb-c1b98bce6526',
      'https://github.com/user-attachments/assets/0a07a387-df2a-4fb7-8adb-c1b98bce6526',
    ],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a%20b.png',
      'https://raw.githubusercontent.com/owner/repo/main/a%20b.png',
    ],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a b.png',
      'https://raw.githubusercontent.com/owner/repo/main/a%20b.png',
    ],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a%2Fb.png',
      'https://raw.githubusercontent.com/owner/repo/main/a%2Fb.png',
    ],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a@b+c.png',
      'https://raw.githubusercontent.com/owner/repo/main/a@b+c.png',
    ],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a$&+,;:=@b.png',
      'https://raw.githubusercontent.com/owner/repo/main/a$&+,;:=@b.png',
    ],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a%40b.png',
      'https://raw.githubusercontent.com/owner/repo/main/a@b.png',
    ],
    [
      'https://private-user-images.githubusercontent.com/1/2.png?jwt=a.b-c_d',
      'https://private-user-images.githubusercontent.com/1/2.png?jwt=a.b-c_d',
    ],
    [
      'https://user-images.githubusercontent.com/1/2.png?x=1&y=a%2Fb',
      'https://user-images.githubusercontent.com/1/2.png?x=1&y=a%2Fb',
    ],
    [
      'https://raw.githubusercontent.com/o/r/main/a.png?x=a%2Fb%20c',
      'https://raw.githubusercontent.com/o/r/main/a.png?x=a%2Fb%20c',
    ],
    ['https://raw.githubusercontent.com/o/r/main/a.png?x=%zz', null],
    ['https://raw.githubusercontent.com/o/r/main/a.png?x=%2', null],
    ['https://raw.githubusercontent.com/o/r/main/a.png?x=%', null],
    ['https://raw.githubusercontent.com/o/r/main/%E0%A4%A.png', null],
    ['https://raw.githubusercontent.com/o/r/main/a%2.png', null],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a.png',
      'https://raw.githubusercontent.com/owner/repo/main/a.png',
    ],
    [
      'https://raw.githubusercontent.com/owner/repo/main/a.png?',
      'https://raw.githubusercontent.com/owner/repo/main/a.png',
    ],
  ])('normalizes the allowed URL path: %s', (url, expected) => {
    expect(resolveAllowedUpstreamUrl(url)).toBe(expected);
  });
});
