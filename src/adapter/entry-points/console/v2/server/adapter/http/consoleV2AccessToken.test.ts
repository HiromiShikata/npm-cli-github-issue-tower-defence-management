import {
  consoleV2AccessTokenMatches,
  consoleV2AccessTokenPresented,
} from './consoleV2AccessToken';
import type { ConsoleV2HttpRequest } from './consoleV2HttpRequest';

const requestOf = (
  url: string,
  headers: Record<string, string | undefined> = {},
): ConsoleV2HttpRequest => ({
  method: 'GET',
  url: new URL(url),
  headers,
});

describe('consoleV2AccessTokenPresented', () => {
  it('returns the first non-empty token in query, header, and cookie order', () => {
    const cases = [
      {
        url: 'http://example.test/v2/api?k=query-token',
        headers: {},
        expected: 'query-token',
      },
      {
        url: 'http://example.test/v2/api?k=',
        headers: { 'x-pv-token': 'header-token' },
        expected: 'header-token',
      },
      {
        url: 'http://example.test/v2/api',
        headers: { 'x-pv-token': '', cookie: 'pv_token=cookie-token' },
        expected: 'cookie-token',
      },
      {
        url: 'http://example.test/v2/api',
        headers: { cookie: 'other=x; pv_token=cookie-token; another=y' },
        expected: 'cookie-token',
      },
      {
        url: 'http://example.test/v2/api',
        headers: { cookie: ' pv_token = cookie-token ' },
        expected: 'cookie-token',
      },
      {
        url: 'http://example.test/v2/api',
        headers: { cookie: 'pv_token=; other=x' },
        expected: null,
      },
      { url: 'http://example.test/v2/api', headers: {}, expected: null },
    ];

    for (const testCase of cases) {
      expect(
        consoleV2AccessTokenPresented(
          requestOf(testCase.url, testCase.headers),
        ),
      ).toBe(testCase.expected);
    }
  });
});

describe('consoleV2AccessTokenMatches', () => {
  it('accepts only equal non-empty tokens and refuses length mismatches', () => {
    const cases = [
      {
        expectedToken: 'configured-token',
        presentedToken: 'configured-token',
        expected: true,
      },
      {
        expectedToken: 'configured-token',
        presentedToken: 'wrong-token',
        expected: false,
      },
      {
        expectedToken: 'configured-token',
        presentedToken: null,
        expected: false,
      },
      {
        expectedToken: '',
        presentedToken: 'configured-token',
        expected: false,
      },
      { expectedToken: '', presentedToken: '', expected: false },
      {
        expectedToken: 'configured-token',
        presentedToken: 'configured',
        expected: false,
      },
    ];

    for (const testCase of cases) {
      expect(
        consoleV2AccessTokenMatches(
          testCase.expectedToken,
          testCase.presentedToken,
        ),
      ).toBe(testCase.expected);
    }
  });
});
