import { isGitHubIssueUrl } from './isGitHubIssueUrl';

describe('isGitHubIssueUrl', () => {
  it.each([
    {
      url: 'https://github.com/HiromiShikata/umino-corporait-operation/issues/36179',
      expected: true,
    },
    { url: 'https://github.com/user/repo/issues/1', expected: true },
    {
      url: 'https://github.com/HiromiShikata/umino-corporait-operation/issues/new?projects=github%2Fx',
      expected: false,
    },
    { url: 'https://github.com/user/repo/pull/12', expected: false },
    { url: 'https://github.com/user/repo/issues/', expected: false },
    { url: 'https://github.com/user/repo/issues/12/comments', expected: false },
    {
      url: 'https://github.com/user/repo/issues/12#issuecomment-1',
      expected: false,
    },
    { url: 'https://example.com/user/repo/issues/12', expected: false },
    { url: 'http://github.com/user/repo/issues/12', expected: false },
    { url: 'not a url', expected: false },
    { url: '', expected: false },
  ])('returns $expected for "$url"', ({ url, expected }) => {
    expect(isGitHubIssueUrl(url)).toBe(expected);
  });
});
