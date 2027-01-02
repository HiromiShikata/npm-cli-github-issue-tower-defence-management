import { expect as jestExpect } from '@jest/globals';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as tls from 'node:tls';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as zlib from 'zlib';

jest.mock('zlib', () => ({
  ...jest.requireActual<typeof import('zlib')>('zlib'),
}));
jest.mock('./dashboardComposeService', () => {
  const actual = jest.requireActual<typeof import('./dashboardComposeService')>(
    './dashboardComposeService',
  );
  return {
    ...actual,
    readProjectRowWithFreshness: jest.fn(actual.readProjectRowWithFreshness),
  };
});

const gunzipAsync = promisify(zlib.gunzip);

const listeningPort = (address: string | net.AddressInfo | null): number => {
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on a TCP port');
  }
  return address.port;
};

const listeningAddress = (address: string | net.AddressInfo | null): string => {
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on a TCP port');
  }
  return address.address;
};

const toUnknown = <T>(value: T): unknown => value;
const parseJsonBody = (text: string): unknown => toUnknown(JSON.parse(text));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isNumberRecord = (value: unknown): value is Record<string, number> =>
  isRecord(value) &&
  Object.values(value).every((entry) => typeof entry === 'number');

const isActionableCountsResponse = (
  value: unknown,
): value is {
  actionableCounts: {
    awaitingOwnerCounts: Record<string, number>;
    todoByHumanCounts: Record<string, number>;
  };
} => {
  if (!isRecord(value) || !isRecord(value.actionableCounts)) return false;
  return (
    isNumberRecord(value.actionableCounts.awaitingOwnerCounts) &&
    isNumberRecord(value.actionableCounts.todoByHumanCounts)
  );
};

import { mock } from 'jest-mock-extended';
import { parseAllDocuments } from 'yaml';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { formatProjectRowLine } from '../../../domain/usecases/dashboard/ComposeDashboardUseCase';
import { toDashboardDisplayLabel } from '../../../domain/usecases/dashboard/DashboardProjectCode';
import { toTmuxSessionName } from '../../../domain/usecases/intmux/InTmuxByHumanSessionReconcileUseCase';
import { ownerCallFileRelativePath } from '../../../domain/usecases/intmux/OwnerCallFile';
import { GraphqlRateLimitError } from '../../repositories/issue/GraphqlProjectItemRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { ownerCallFileAppend } from '../handlers/ownerCallFileStore';
import { readConsoleActionRecords } from './consoleActionResultStore';
import { CONSOLE_VERSION_HEADER } from './consoleBundleVersion';
import { readDoneProjectItemIds } from './consoleDoneStore';
import { readProjectRowWithFreshness } from './dashboardComposeService';
import {
  createActionMarkerLine,
  DUPLICATE_SWEEP_KEY_PREFIX,
  type DuplicateSweeper,
} from './consoleDuplicateSweep';
import type { ImageFetcher } from './consoleImageProxy';
import { readProjectTimer } from './consoleProjectTimerStore';
import { IssueTitleStateCache, PullRequestStatusCache } from './consoleReadApi';
import {
  buildLegoChownDockerArgs,
  buildLegoDockerArgs,
  CERTIFICATE_RENEWAL_INTERVAL_MS,
  LETS_ENCRYPT_STAGING_DIRECTORY_URL,
} from './dockerLegoCertificate';
import type { PreviousConsoleAccessToken } from './previousConsoleAccessToken';
import {
  CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
  sha256Hex,
} from './consoleAccessTokenReplacementRecord';
import { injectConsoleBundleVersionMeta } from './ui/src/features/console/lib/consoleBundleVersionMeta';
import type { WebServerOptions } from './webServer';
import { rejectRevokedConsoleV2Requests } from './consoleHttpHost';
import {
  buildTokenCookie,
  authorizeConsoleRequest,
  CONSOLE_TOKEN_COOKIE,
  CONSOLE_TOKEN_COOKIE_PLAIN_HTTP,
  CONSOLE_CURRENT_ACCESS_TOKEN_HEADER,
  CONSOLE_TOKEN_HEADER,
  handleConsoleTimerSettingsRead,
  handleConsoleTimerSettingsSave,
  createWebServer,
  DEFAULT_WEB_PORT,
  extractCookieToken,
  extractProvidedToken,
  createConsoleRejectionLogLimiter,
  describePresentedConsoleToken,
  drainWebServer,
  formatRejectedConsoleAccessTokenLog,
  formatPreviousConsoleAccessTokenLog,
  handleWebRequest,
  hasDotSegment,
  isConsoleAppRoute,
  isOwnerCallFileRequestPath,
  isTokenValid,
  logConsoleWarmUpFailure,
  requiresToken,
  resolveDashboardFilePath,
  resolveFlatInTmuxFilePath,
  startWebServer,
  stopWebServer,
} from './webServer';
import type { ConsoleProjectBinding } from './consoleOperationApi';

const reserveHttpsPort = (): Promise<number> =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('HTTPS port probe did not return an address'));
        return;
      }
      probe.close(() => resolve(address.port));
    });
    probe.on('error', reject);
  });

describe('console timer settings endpoints', () => {
  it('returns unavailable when the data directory is not configured', () => {
    expect(handleConsoleTimerSettingsRead(null)).toEqual({
      statusCode: 200,
      body: null,
    });
    expect(
      handleConsoleTimerSettingsSave(null, () => true, {
        timerMode: false,
        projectMinutes: {},
      }),
    ).toEqual({
      statusCode: 502,
      body: { error: 'consoleDataOutputDir is not configured' },
    });
  });

  it('rejects an unconfigured project in a save request', () => {
    expect(
      handleConsoleTimerSettingsSave('/tmp', (pjcode) => pjcode === 'acme', {
        timerMode: true,
        projectMinutes: { other: 1 },
      }),
    ).toEqual({
      statusCode: 400,
      body: { error: 'pjcode is not configured: other' },
    });
  });
});

describe('console issue cache warm-up failure log', () => {
  it.each([
    ['an Error', new Error('GitHub unreachable'), 'GitHub unreachable'],
    ['a non-Error value', 'rate limited', 'rate limited'],
  ])('logs the message of %s', (_name, error, expectedMessage) => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      logConsoleWarmUpFailure(error);
      expect(consoleError).toHaveBeenCalledWith(
        'Console issue cache warm-up failed:',
        expectedMessage,
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('webServer pure helpers', () => {
  describe('DEFAULT_WEB_PORT', () => {
    it('is 9980', () => {
      expect(DEFAULT_WEB_PORT).toBe(9980);
    });
  });

  describe('hasDotSegment', () => {
    it('returns true for a top-level dot segment', () => {
      expect(hasDotSegment('/.git')).toBe(true);
      expect(hasDotSegment('/.env')).toBe(true);
    });

    it('returns true for a nested dot segment', () => {
      expect(hasDotSegment('/foo/.bar')).toBe(true);
      expect(hasDotSegment('/a/b/.hidden/c')).toBe(true);
    });

    it('returns false for paths without dot segments', () => {
      expect(hasDotSegment('/')).toBe(false);
      expect(hasDotSegment('/index.html')).toBe(false);
      expect(hasDotSegment('/assets/app.js')).toBe(false);
      expect(hasDotSegment('/api/itembody')).toBe(false);
    });
  });

  describe('requiresToken', () => {
    it('requires a token for .json paths', () => {
      expect(requiresToken('/data/situation.json')).toBe(true);
    });

    it('requires a token for /api/* paths', () => {
      expect(requiresToken('/api/review')).toBe(true);
      expect(requiresToken('/api')).toBe(true);
    });

    it('does not require a token for bootstrap assets', () => {
      expect(requiresToken('/')).toBe(false);
      expect(requiresToken('/index.html')).toBe(false);
      expect(requiresToken('/assets/app.js')).toBe(false);
    });

    it('does not require a token for the web app manifest or its icon files', () => {
      expect(requiresToken('/manifest.webmanifest')).toBe(false);
      expect(requiresToken('/icon-192.png')).toBe(false);
    });
  });

  describe('isConsoleAppRoute', () => {
    it('matches a per-project root route', () => {
      expect(isConsoleAppRoute('/projects/acme')).toBe(true);
      expect(isConsoleAppRoute('/projects/acme/')).toBe(true);
    });

    it('matches a per-project tab route for every list tab', () => {
      expect(isConsoleAppRoute('/projects/acme/workflow-blocker')).toBe(true);
      expect(isConsoleAppRoute('/projects/acme/prs')).toBe(true);
      expect(isConsoleAppRoute('/projects/initech/todo-by-human')).toBe(true);
      expect(isConsoleAppRoute('/projects/umbrella/failed-preparation')).toBe(
        true,
      );
      expect(isConsoleAppRoute('/projects/umbrella/todo-by-human')).toBe(true);
    });

    it('does not match data, api, or unknown tab routes', () => {
      expect(isConsoleAppRoute('/projects/acme/prs/list.json')).toBe(false);
      expect(isConsoleAppRoute('/projects/acme/unknown')).toBe(false);
      expect(isConsoleAppRoute('/projects')).toBe(false);
      expect(isConsoleAppRoute('/api/review')).toBe(false);
      expect(isConsoleAppRoute('/')).toBe(false);
    });

    it('does not match a dot-prefixed pjcode', () => {
      expect(isConsoleAppRoute('/projects/.git')).toBe(false);
    });
  });

  describe('isTokenValid', () => {
    it('accepts a matching token', () => {
      expect(isTokenValid('expected', 'expected')).toBe(true);
    });

    it('rejects a missing or mismatched token', () => {
      expect(isTokenValid('expected', null)).toBe(false);
      expect(isTokenValid('expected', 'other')).toBe(false);
      expect(isTokenValid('expected', '')).toBe(false);
    });

    it.each([
      { name: 'equal tokens', provided: 'expected', expected: true },
      {
        name: 'same length different tokens',
        provided: 'expectef',
        expected: false,
      },
      {
        name: 'different length tokens',
        provided: 'expected-longer',
        expected: false,
      },
      { name: 'prefix token', provided: 'expec', expected: false },
      { name: 'missing token', provided: undefined, expected: false },
    ])('returns $expected for $name', ({ provided, expected }) => {
      expect(isTokenValid('expected', provided ?? null)).toBe(expected);
    });
  });

  describe('authorizeConsoleRequest', () => {
    const now = new Date('2026-12-25T01:02:03.456Z');
    const currentToken = 'current-console-token';
    const previousToken = 'previous-console-token';
    const expiredPreviousAccessToken: PreviousConsoleAccessToken = {
      token: previousToken,
      expiresAt: new Date('2026-12-24T01:02:03.456Z'),
    };
    const validPreviousAccessToken: PreviousConsoleAccessToken = {
      token: previousToken,
      expiresAt: new Date('2026-12-26T01:02:03.456Z'),
    };

    it.each([
      {
        name: 'authorizes a current cookie over an expired query token',
        secure: true,
        previousAccessToken: expiredPreviousAccessToken,
        queryToken: previousToken,
        headerToken: undefined,
        cookieToken: currentToken,
        expected: { outcome: 'current' },
      },
      {
        name: 'authorizes a current cookie over an expired header token',
        secure: true,
        previousAccessToken: expiredPreviousAccessToken,
        queryToken: null,
        headerToken: previousToken,
        cookieToken: currentToken,
        expected: { outcome: 'current' },
      },
      {
        name: 'rejects an expired previous token presented alone',
        secure: true,
        previousAccessToken: expiredPreviousAccessToken,
        queryToken: previousToken,
        headerToken: undefined,
        cookieToken: null,
        expected: { outcome: 'rejected' },
      },
      {
        name: 'authorizes a current query token over valid previous tokens',
        secure: true,
        previousAccessToken: validPreviousAccessToken,
        queryToken: currentToken,
        headerToken: previousToken,
        cookieToken: previousToken,
        expected: { outcome: 'current' },
      },
      {
        name: 'authorizes a valid previous cookie after a garbage query token',
        secure: true,
        previousAccessToken: validPreviousAccessToken,
        queryToken: 'garbage-token',
        headerToken: undefined,
        cookieToken: previousToken,
        expected: { outcome: 'previous', via: 'cookie', handoff: true },
      },
      {
        name: 'rejects when all presented tokens are invalid',
        secure: true,
        previousAccessToken: validPreviousAccessToken,
        queryToken: 'garbage-query-token',
        headerToken: 'garbage-header-token',
        cookieToken: 'garbage-cookie-token',
        expected: { outcome: 'rejected' },
      },
      {
        name: 'rejects a valid previous cookie when secure is false',
        secure: false,
        previousAccessToken: validPreviousAccessToken,
        queryToken: null,
        headerToken: undefined,
        cookieToken: previousToken,
        expected: { outcome: 'rejected' },
      },
      {
        name: 'previous via query when two valid previous tokens are presented',
        secure: true,
        previousAccessToken: validPreviousAccessToken,
        queryToken: previousToken,
        headerToken: previousToken,
        cookieToken: null,
        expected: { outcome: 'previous', via: 'query', handoff: true },
      },
    ])(
      '$name',
      ({
        secure,
        previousAccessToken,
        queryToken,
        headerToken,
        cookieToken,
        expected,
      }) => {
        expect(
          authorizeConsoleRequest({
            accessToken: currentToken,
            previousAccessToken,
            secure,
            now,
            queryToken,
            headerToken,
            cookieToken,
          }),
        ).toEqual(expected);
      },
    );

    it.each([
      {
        name: 'at the seven-day boundary',
        ageMs: CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
        expected: { outcome: 'previous', via: 'query', handoff: false },
      },
      {
        name: 'one millisecond after the seven-day boundary',
        ageMs: CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS + 1,
        expected: { outcome: 'rejected' },
      },
    ])(
      'applies replacement-record grace over HTTPS $name',
      ({ ageMs, expected }) => {
        expect(
          authorizeConsoleRequest({
            accessToken: currentToken,
            previousAccessToken: null,
            secure: true,
            now,
            queryToken: previousToken,
            headerToken: undefined,
            cookieToken: null,
            consoleAccessTokenReplacementRecord: {
              currentTokenSha256: sha256Hex(currentToken),
              replacedTokens: [
                {
                  tokenSha256: sha256Hex(previousToken),
                  replacedAt: new Date(now.getTime() - ageMs),
                },
              ],
            },
          }),
        ).toEqual(expected);
      },
    );

    it('rejects a replacement-record token over plain HTTP', () => {
      expect(
        authorizeConsoleRequest({
          accessToken: currentToken,
          previousAccessToken: null,
          secure: false,
          now,
          queryToken: previousToken,
          headerToken: undefined,
          cookieToken: null,
          consoleAccessTokenReplacementRecord: {
            currentTokenSha256: sha256Hex(currentToken),
            replacedTokens: [
              {
                tokenSha256: sha256Hex(previousToken),
                replacedAt: new Date(now.getTime() - 1),
              },
            ],
          },
        }),
      ).toEqual({ outcome: 'rejected' });
    });

    it.each([{ source: 'header' as const }, { source: 'cookie' as const }])(
      'accepts a replacement-record token from $source over HTTPS and rejects it over plain HTTP',
      ({ source }) => {
        const replacementRecord = {
          currentTokenSha256: sha256Hex(currentToken),
          replacedTokens: [
            {
              tokenSha256: sha256Hex(previousToken),
              replacedAt: new Date(now.getTime() - 1),
            },
          ],
        };
        const tokenInput = {
          accessToken: currentToken,
          previousAccessToken: null,
          secure: true,
          now,
          queryToken: null,
          headerToken: source === 'header' ? previousToken : undefined,
          cookieToken: source === 'cookie' ? previousToken : null,
          consoleAccessTokenReplacementRecord: replacementRecord,
        };

        expect(authorizeConsoleRequest(tokenInput)).toEqual({
          outcome: 'previous',
          via: source,
          handoff: false,
        });
        expect(
          authorizeConsoleRequest({ ...tokenInput, secure: false }),
        ).toEqual({ outcome: 'rejected' });
      },
    );

    it.each([
      {
        name: 'a revoked current token alone',
        headerToken: currentToken,
        cookieToken: null,
        revokedConsoleAccessTokenSha256: [sha256Hex(currentToken)],
      },
      {
        name: 'a revoked replaced token',
        headerToken: previousToken,
        cookieToken: null,
        revokedConsoleAccessTokenSha256: [sha256Hex(previousToken)],
      },
    ])(
      'rejects $name',
      ({ headerToken, cookieToken, revokedConsoleAccessTokenSha256 }) => {
        expect(
          authorizeConsoleRequest({
            accessToken: currentToken,
            previousAccessToken: null,
            secure: true,
            now,
            queryToken: null,
            headerToken,
            cookieToken,
            consoleAccessTokenReplacementRecord: {
              currentTokenSha256: sha256Hex(currentToken),
              replacedTokens: [
                {
                  tokenSha256: sha256Hex(previousToken),
                  replacedAt: new Date(now.getTime() - 1),
                },
              ],
            },
            revokedConsoleAccessTokenSha256,
          }),
        ).toEqual({ outcome: 'rejected' });
      },
    );

    it.each([
      {
        name: 'current token',
        token: currentToken,
        previousAccessToken: null,
      },
      {
        name: 'configured previous token',
        token: previousToken,
        previousAccessToken: validPreviousAccessToken,
      },
      {
        name: 'replacement-record token',
        token: previousToken,
        previousAccessToken: null,
        consoleAccessTokenReplacementRecord: {
          currentTokenSha256: sha256Hex(currentToken),
          replacedTokens: [
            {
              tokenSha256: sha256Hex(previousToken),
              replacedAt: new Date(now.getTime() - 1),
            },
          ],
        },
      },
    ])(
      'rejects a revoked $name regardless of its normal authorization',
      ({ token, previousAccessToken, consoleAccessTokenReplacementRecord }) => {
        expect(
          authorizeConsoleRequest({
            accessToken: currentToken,
            previousAccessToken,
            secure: true,
            now,
            queryToken: token,
            headerToken: undefined,
            cookieToken: null,
            consoleAccessTokenReplacementRecord,
            revokedConsoleAccessTokenSha256: [sha256Hex(token)],
          }),
        ).toEqual({ outcome: 'rejected' });
      },
    );

    it('keeps the first-token description for an expired query token and current cookie', () => {
      const queryToken = 'expired-query-token';
      expect(
        describePresentedConsoleToken({
          queryToken,
          headerToken: undefined,
          cookieToken: currentToken,
        }),
      ).toEqual({
        via: 'query',
        tokenSha256Prefix: createHash('sha256')
          .update(queryToken, 'utf8')
          .digest('hex')
          .slice(0, 8),
      });
    });
  });

  describe('extractProvidedToken', () => {
    it('prefers the query token', () => {
      expect(
        extractProvidedToken('fromQuery', 'fromHeader', 'fromCookie'),
      ).toBe('fromQuery');
    });

    it('falls back to the header token before the cookie token', () => {
      expect(extractProvidedToken(null, 'fromHeader', 'fromCookie')).toBe(
        'fromHeader',
      );
    });

    it('falls back to the cookie token when query and header are absent', () => {
      expect(extractProvidedToken(null, undefined, 'fromCookie')).toBe(
        'fromCookie',
      );
    });

    it('returns null when none is present', () => {
      expect(extractProvidedToken(null, undefined, null)).toBeNull();
      expect(extractProvidedToken('', undefined, '')).toBeNull();
    });
  });

  describe('extractCookieToken', () => {
    it('reads the token cookie value from a cookie header', () => {
      expect(extractCookieToken(`${CONSOLE_TOKEN_COOKIE}=cookie-value`)).toBe(
        'cookie-value',
      );
    });

    it('reads the token cookie when other cookies are present', () => {
      expect(
        extractCookieToken(
          `other=1; ${CONSOLE_TOKEN_COOKIE}=cookie-value; a=b`,
        ),
      ).toBe('cookie-value');
    });

    it('decodes a percent-encoded cookie value', () => {
      expect(extractCookieToken(`${CONSOLE_TOKEN_COOKIE}=a%20b`)).toBe('a b');
    });

    it('returns null when the token cookie is absent, empty, or undefined', () => {
      expect(extractCookieToken('other=1')).toBeNull();
      expect(extractCookieToken(`${CONSOLE_TOKEN_COOKIE}=`)).toBeNull();
      expect(extractCookieToken(undefined)).toBeNull();
      expect(extractCookieToken('')).toBeNull();
    });
  });

  describe('token cookie naming per scheme', () => {
    it('uses distinct cookie names for plain HTTP and HTTPS', () => {
      expect(CONSOLE_TOKEN_COOKIE).toBe('pv_token');
      expect(CONSOLE_TOKEN_COOKIE_PLAIN_HTTP).not.toBe(CONSOLE_TOKEN_COOKIE);
    });

    it.each([
      {
        secure: false,
        name: CONSOLE_TOKEN_COOKIE_PLAIN_HTTP,
        hasSecure: false,
      },
      { secure: true, name: CONSOLE_TOKEN_COOKIE, hasSecure: true },
    ])(
      'builds the cookie with the scheme-specific name (secure=$secure)',
      ({ secure, name, hasSecure }) => {
        const cookie = buildTokenCookie('tok', secure);
        expect(cookie.startsWith(`${name}=tok;`)).toBe(true);
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Strict');
        expect(cookie).toContain('Path=/');
        expect(cookie).toContain('Max-Age=31536000');
        expect(cookie.includes('; Secure')).toBe(hasSecure);
      },
    );

    it.each([
      {
        label: 'http reads its own cookie',
        header: 'pv_token_http=own',
        secure: false,
        expected: 'own',
      },
      {
        label: 'http reads the legacy pv_token cookie',
        header: 'pv_token=legacy',
        secure: false,
        expected: 'legacy',
      },
      {
        label: 'http prefers its own cookie over the legacy cookie',
        header: 'pv_token=legacy; pv_token_http=own',
        secure: false,
        expected: 'own',
      },
      {
        label: 'https reads its own cookie',
        header: 'pv_token=own',
        secure: true,
        expected: 'own',
      },
      {
        label: 'https reads the plain http cookie',
        header: 'pv_token_http=other',
        secure: true,
        expected: 'other',
      },
      {
        label: 'https prefers its own cookie over the plain http cookie',
        header: 'pv_token_http=other; pv_token=own',
        secure: true,
        expected: 'own',
      },
      {
        label: 'neither cookie present',
        header: 'a=b',
        secure: true,
        expected: null,
      },
    ])('$label', ({ header, secure, expected }) => {
      expect(extractCookieToken(header, secure)).toBe(expected);
    });
  });
});

describe('previous console access token web server behavior', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-25T01:02:03.456Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  type TestServerResponse = Omit<http.ServerResponse, 'writeHead'> & {
    writeHead: {
      (
        this: void,
        statusCode: number,
        statusMessage?: string,
        headers?: http.OutgoingHttpHeaders,
      ): http.ServerResponse;
      (
        this: void,
        statusCode: number,
        headers?: http.OutgoingHttpHeaders,
      ): http.ServerResponse;
    };
  };
  const currentToken = 'current-console-token';
  const previousToken = 'previous-console-token';
  const previousAccessToken: PreviousConsoleAccessToken = {
    token: previousToken,
    expiresAt: new Date('2099-01-01T00:00:00.000Z'),
  };

  const requestFor = (url: string, headers: Record<string, string> = {}) => {
    const request = mock<http.IncomingMessage>();
    request.method = 'GET';
    request.url = url;
    request.headers = headers;
    Object.defineProperty(request, 'socket', {
      value: { remoteAddress: '203.0.113.10' },
    });
    return request;
  };

  const responseFor = (): TestServerResponse => {
    const response = mock<TestServerResponse>();
    return response;
  };

  const optionsFor = (
    overrides: Partial<{
      previousAccessToken: PreviousConsoleAccessToken | null;
      previousAccessTokens?: PreviousConsoleAccessToken[];
      consoleAccessTokenReplacementRecord?: {
        currentTokenSha256: string | null;
        replacedTokens: {
          tokenSha256: string;
          replacedAt: Date;
        }[];
      };
      dashboardDir: string | null;
      dashboardDataDir: string | null;
      dashboardProjectNames: string[];
    }> = {},
  ) => ({
    accessToken: currentToken,
    uiDistDir: os.tmpdir(),
    consoleDataOutputDir: null,
    inTmuxDataDir: null,
    dashboardDir: overrides.dashboardDir ?? null,
    dashboardDataDir: overrides.dashboardDataDir ?? null,
    dashboardProjectNames: overrides.dashboardProjectNames ?? [],
    previousAccessToken:
      overrides.previousAccessToken === undefined
        ? previousAccessToken
        : overrides.previousAccessToken,
    previousAccessTokens: overrides.previousAccessTokens,
    consoleAccessTokenReplacementRecord:
      overrides.consoleAccessTokenReplacementRecord,
  });

  it.each([
    {
      name: 'truncates a long user agent',
      pathname: '/api/review',
      via: 'header' as const,
      userAgent: 'u'.repeat(121),
      expectedUserAgent: 'u'.repeat(120),
    },
    {
      name: 'uses an empty value for an absent user agent',
      pathname: '/tdpm.txt',
      via: 'cookie' as const,
      userAgent: undefined,
      expectedUserAgent: '',
    },
  ])(
    '$name in the previous-token log',
    ({ pathname, via, userAgent, expectedUserAgent }) => {
      expect(
        formatPreviousConsoleAccessTokenLog({ pathname, via, userAgent }),
      ).toBe(
        `2026-12-25T01:02:03.456Z consoleAuth: issued current access token to previous token client path=${pathname} via=${via} userAgent=${expectedUserAgent} remoteAddress=`,
      );
    },
  );

  it('hands the current token to a previous-token HTTPS client', async () => {
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    fs.writeFileSync(path.join(staticDir, 'tdpm.txt'), 'dashboard');
    const request = requestFor('/tdpm.txt?k=' + previousToken, {
      'user-agent': 'test-agent',
    });
    const response = responseFor();
    try {
      await handleWebRequest(
        optionsFor({ dashboardDir: staticDir }),
        request,
        response,
        true,
      );

      expect(response.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({
          'Set-Cookie': buildTokenCookie(currentToken, true),
        }),
      );
      expect(response.setHeader).toHaveBeenCalledWith(
        'X-Tdpm-Console-Current-Access-Token',
        currentToken,
      );
    } finally {
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it.each([{ pathname: '/data/situation.json' }, { pathname: '/api/review' }])(
    'hands the current token to a previous-token $pathname request and logs',
    async ({ pathname }) => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => {});
      const response = responseFor();

      try {
        await handleWebRequest(
          optionsFor(),
          requestFor(`${pathname}?k=${previousToken}`),
          response,
          true,
        );

        expect(response.writeHead).not.toHaveBeenCalledWith(
          401,
          expect.anything(),
        );
        expect(response.setHeader).toHaveBeenCalledWith(
          'Set-Cookie',
          buildTokenCookie(currentToken, true),
        );
        expect(response.setHeader).toHaveBeenCalledWith(
          'X-Tdpm-Console-Current-Access-Token',
          currentToken,
        );
        expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
        const previousLog: unknown = consoleInfoSpy.mock.calls[0]?.[0];
        expect(previousLog).toEqual(
          expect.stringContaining(
            `2026-12-25T01:02:03.456Z consoleAuth: issued current access token to previous token client path=${pathname} via=query userAgent= remoteAddress=203.0.113.10`,
          ),
        );
        expect(previousLog).not.toContain(previousToken);
        expect(previousLog).not.toContain(currentToken);
      } finally {
        consoleInfoSpy.mockRestore();
      }
    },
  );

  it('rejects a previous token on plain HTTP at handler level', async () => {
    const request = requestFor('/tdpm.txt?k=' + previousToken);
    const response = responseFor();

    await handleWebRequest(optionsFor(), request, response, false);

    expect(response.writeHead).toHaveBeenCalledWith(
      401,
      expect.objectContaining({ 'Cache-Control': 'no-store' }),
    );
    expect(response.setHeader).not.toHaveBeenCalledWith(
      'X-Tdpm-Console-Current-Access-Token',
      expect.anything(),
    );
  });

  it.each([
    { token: 'previous-console-token-1' },
    { token: 'previous-console-token-2' },
  ])(
    'hands the current token to each configured previous token on HTTPS',
    async ({ token }) => {
      const response = responseFor();

      await handleWebRequest(
        optionsFor({
          previousAccessToken: null,
          previousAccessTokens: [
            {
              token: 'previous-console-token-1',
              expiresAt: new Date('2099-01-01T00:00:00.000Z'),
            },
            {
              token: 'previous-console-token-2',
              expiresAt: new Date('2099-01-01T00:00:00.000Z'),
            },
          ],
        }),
        requestFor(`/api/projects?k=${token}`),
        response,
        true,
      );

      expect(response.writeHead).not.toHaveBeenCalledWith(
        401,
        expect.anything(),
      );
      expect(response.setHeader).toHaveBeenCalledWith(
        'Set-Cookie',
        buildTokenCookie(currentToken, true),
      );
    },
  );

  it.each([
    {
      name: 'an expired previous token',
      token: 'expired-previous-token',
      secure: true,
      expiresAt: new Date('2026-11-28T23:59:59.999Z'),
    },
    {
      name: 'an unknown token',
      token: 'unknown-token',
      secure: true,
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
    },
    {
      name: 'a previous token over plain HTTP',
      token: previousToken,
      secure: false,
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
    },
  ])(
    'rejects $name without handing off the current token',
    async ({ token, secure, expiresAt }) => {
      const response = responseFor();

      await handleWebRequest(
        optionsFor({
          previousAccessToken: null,
          previousAccessTokens: [
            { token: 'expired-previous-token', expiresAt },
            { token: previousToken, expiresAt },
          ],
        }),
        requestFor(`/api/projects?k=${token}`),
        response,
        secure,
      );

      expect(response.writeHead).toHaveBeenCalledWith(
        401,
        expect.objectContaining({ 'Cache-Control': 'no-store' }),
      );
      expect(response.setHeader).not.toHaveBeenCalledWith(
        'Set-Cookie',
        buildTokenCookie(currentToken, true),
      );
    },
  );

  it('does not hand off a cookie to a current-token HTTPS request', async () => {
    const response = responseFor();

    await handleWebRequest(
      optionsFor(),
      requestFor(`/api/projects?k=${currentToken}`),
      response,
      true,
    );

    expect(response.writeHead).not.toHaveBeenCalledWith(401, expect.anything());
    expect(response.setHeader).not.toHaveBeenCalledWith(
      'Set-Cookie',
      buildTokenCookie(currentToken, true),
    );
  });

  const consoleBundleVersionForHeaderTest = '9.9.9-header-test';
  const uiDistDirWithBundleVersion = (): string => {
    const uiDistDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-ui-dist-'),
    );
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      injectConsoleBundleVersionMeta(
        '<html><head></head><body></body></html>',
        consoleBundleVersionForHeaderTest,
      ),
    );
    return uiDistDir;
  };

  it.each(['/'] as const)(
    'adds the console version header to the shell response',
    async (pathname) => {
      const response = responseFor();

      await handleWebRequest(
        { ...optionsFor(), uiDistDir: uiDistDirWithBundleVersion() },
        requestFor(pathname),
        response,
        true,
      );

      expect(response.setHeader).toHaveBeenCalledWith(
        CONSOLE_VERSION_HEADER,
        consoleBundleVersionForHeaderTest,
      );
    },
  );

  it('adds the console version header to an api response', async () => {
    const response = responseFor();

    await handleWebRequest(
      { ...optionsFor(), uiDistDir: uiDistDirWithBundleVersion() },
      requestFor('/api/not-found?k=' + currentToken),
      response,
      true,
    );

    expect(response.setHeader).toHaveBeenCalledWith(
      CONSOLE_VERSION_HEADER,
      consoleBundleVersionForHeaderTest,
    );
  });

  it.each([
    {
      name: 'previous token',
      token: previousToken,
      expectedCookie: previousToken,
      options: optionsFor(),
    },
    {
      name: 'current token',
      token: currentToken,
      expectedCookie: currentToken,
      options: optionsFor(),
    },
    {
      name: 'unrecognized token',
      token: 'other-token',
      expectedCookie: null,
      options: optionsFor(),
    },
    {
      name: 'expired previous token',
      token: previousToken,
      expectedCookie: null,
      options: optionsFor({
        previousAccessToken: {
          token: previousToken,
          expiresAt: new Date('2000-01-01T00:00:00.000Z'),
        },
      }),
    },
  ])(
    'redirects / with the $name and stores the expected cookie',
    async ({ token, expectedCookie, options }) => {
      const request = requestFor(`/?k=${token}`);
      const response = responseFor();

      await handleWebRequest(options, request, response, true);

      if (expectedCookie === null) {
        expect(response.writeHead).toHaveBeenCalledWith(
          302,
          expect.objectContaining({
            Location: '/',
          }),
        );
        const anythingMatcher: unknown = expect.anything();
        const setCookieHeaderMatcher: unknown = expect.objectContaining({
          'Set-Cookie': anythingMatcher,
        });
        expect(response.writeHead).not.toHaveBeenCalledWith(
          302,
          setCookieHeaderMatcher,
        );
        expect(response.setHeader).not.toHaveBeenCalledWith(
          'Set-Cookie',
          expect.anything(),
        );
        return;
      }

      expect(response.writeHead).toHaveBeenCalledWith(
        302,
        expect.objectContaining({
          Location: '/',
          'Set-Cookie': buildTokenCookie(
            token === previousToken ? currentToken : expectedCookie,
            true,
          ),
        }),
      );
    },
  );

  it('logs exactly one token-free line for a previous-token request and none for a current-token request', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    fs.writeFileSync(path.join(staticDir, 'tdpm.txt'), 'dashboard');
    try {
      await handleWebRequest(
        optionsFor({ dashboardDir: staticDir }),
        requestFor('/tdpm.txt?k=' + previousToken, {
          'user-agent': 'test-agent',
        }),
        responseFor(),
        true,
      );
      expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
      const previousLog: unknown = consoleInfoSpy.mock.calls[0]?.[0];
      expect(previousLog).toBe(
        '2026-12-25T01:02:03.456Z consoleAuth: issued current access token to previous token client path=/tdpm.txt via=query userAgent=test-agent remoteAddress=203.0.113.10',
      );
      expect(previousLog).not.toContain(previousToken);
      expect(previousLog).not.toContain(currentToken);
      expect(previousLog).not.toContain('?');

      const currentResponse = responseFor();
      await handleWebRequest(
        optionsFor({ dashboardDir: staticDir }),
        requestFor('/tdpm.txt?k=' + currentToken),
        currentResponse,
        true,
      );
      expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
      const anythingMatcher: unknown = expect.anything();
      const noSetCookieMatcher: unknown = expect.not.objectContaining({
        'Set-Cookie': anythingMatcher,
      });
      expect(currentResponse.writeHead).toHaveBeenCalledWith(
        200,
        noSetCookieMatcher,
      );
    } finally {
      consoleInfoSpy.mockRestore();
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('serves the console root without a token redirect to a request carrying the current token cookie', async () => {
    const response = responseFor();
    await handleWebRequest(
      optionsFor(),
      requestFor('/', { cookie: `pv_token=${currentToken}` }),
      response,
      true,
    );

    expect(response.writeHead).toHaveBeenCalledWith(200, expect.anything());
    expect(response.writeHead).not.toHaveBeenCalledWith(302, expect.anything());
  });

  it.each(['/', '/index.html'])(
    'hands the current token and logs once when %s redirects a previous token',
    async (pathname) => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => {});
      const response = responseFor();
      try {
        await handleWebRequest(
          optionsFor(),
          requestFor(`${pathname}?k=${previousToken}`, {
            'user-agent': 'redirect-agent',
          }),
          response,
          true,
        );

        expect(response.writeHead).toHaveBeenCalledWith(
          302,
          expect.objectContaining({
            'Set-Cookie': buildTokenCookie(currentToken, true),
          }),
        );
        expect(response.setHeader).toHaveBeenCalledWith(
          'X-Tdpm-Console-Current-Access-Token',
          currentToken,
        );
        expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
        expect(consoleInfoSpy.mock.calls[0]?.[0]).toBe(
          `2026-12-25T01:02:03.456Z consoleAuth: issued current access token to previous token client path=${pathname} via=query userAgent=redirect-agent remoteAddress=203.0.113.10`,
        );
      } finally {
        consoleInfoSpy.mockRestore();
      }
    },
  );

  it.each<{
    name: string;
    pathname: string;
    headers: Record<string, string>;
  }>([
    {
      name: 'dashboard header',
      pathname: '/tdpm.txt',
      headers: { [CONSOLE_TOKEN_HEADER]: previousToken },
    },
    {
      name: 'dashboard cookie',
      pathname: '/tdpm.txt',
      headers: {
        cookie: `${CONSOLE_TOKEN_COOKIE}=${previousToken}`,
      },
    },
    {
      name: 'api header',
      pathname: '/api/timersettings',
      headers: { [CONSOLE_TOKEN_HEADER]: previousToken },
    },
    {
      name: 'api cookie',
      pathname: '/api/timersettings',
      headers: {
        cookie: `${CONSOLE_TOKEN_COOKIE}=${previousToken}`,
      },
    },
  ])(
    'hands the current token through the $name',
    async ({ pathname, headers }) => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => {});
      const staticDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'dashboard-static-'),
      );
      fs.writeFileSync(path.join(staticDir, 'tdpm.txt'), 'dashboard');
      const response = responseFor();
      try {
        await handleWebRequest(
          optionsFor({ dashboardDir: staticDir }),
          requestFor(pathname, headers),
          response,
          true,
        );

        expect(response.setHeader).toHaveBeenCalledWith(
          'Set-Cookie',
          buildTokenCookie(currentToken, true),
        );
        expect(response.setHeader).toHaveBeenCalledWith(
          'X-Tdpm-Console-Current-Access-Token',
          currentToken,
        );
        expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
        expect(consoleInfoSpy.mock.calls[0]?.[0]).toEqual(
          expect.stringMatching(
            /^2026-12-25T01:02:03.456Z consoleAuth: issued current access token to previous token client path=.* via=(header|cookie) userAgent= remoteAddress=203\.0\.113\.10$/,
          ),
        );
        expect(response.writeHead).toHaveBeenCalled();
        expect(response.writeHead).not.toHaveBeenCalledWith(
          401,
          expect.anything(),
        );
      } finally {
        consoleInfoSpy.mockRestore();
        fs.rmSync(staticDir, { recursive: true, force: true });
      }
    },
  );

  describe('replaced token accepted from the record', () => {
    const recordedReplacedAt = new Date('2026-12-24T01:02:03.456Z');
    const replacementRecord = () => ({
      currentTokenSha256: sha256Hex(currentToken),
      replacedTokens: [
        {
          tokenSha256: sha256Hex(previousToken),
          replacedAt: recordedReplacedAt,
        },
      ],
    });
    const anythingMatcher: unknown = expect.anything();
    const noSetCookieMatcher: unknown = expect.not.objectContaining({
      'Set-Cookie': anythingMatcher,
    });

    it.each([
      {
        name: 'without a configured previous token',
        previousAccessToken: null,
      },
      {
        name: 'after the configured previous token expiry',
        previousAccessToken: {
          token: previousToken,
          expiresAt: new Date('2000-01-01T00:00:00.000Z'),
        },
      },
    ])(
      'accepts a record-only token on the dashboard path $name without Set-Cookie, the current-token header, or a token-bearing log',
      async ({ previousAccessToken }) => {
        const consoleInfoSpy = jest
          .spyOn(console, 'info')
          .mockImplementation(() => {});
        const staticDir = fs.mkdtempSync(
          path.join(os.tmpdir(), 'dashboard-static-'),
        );
        fs.writeFileSync(path.join(staticDir, 'tdpm.txt'), 'dashboard');
        const response = responseFor();
        try {
          await handleWebRequest(
            {
              ...optionsFor({ dashboardDir: staticDir, previousAccessToken }),
              consoleAccessTokenReplacementRecord: replacementRecord(),
            },
            requestFor('/tdpm.txt?k=' + previousToken, {
              'user-agent': 'test-agent',
            }),
            response,
            true,
          );

          expect(response.writeHead).toHaveBeenCalledWith(
            200,
            noSetCookieMatcher,
          );
          expect(response.setHeader).not.toHaveBeenCalledWith(
            'Set-Cookie',
            anythingMatcher,
          );
          expect(response.setHeader).not.toHaveBeenCalledWith(
            CONSOLE_CURRENT_ACCESS_TOKEN_HEADER,
            anythingMatcher,
          );
          expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
          const acceptedLog: unknown = consoleInfoSpy.mock.calls[0]?.[0];
          expect(acceptedLog).toBe(
            '2026-12-25T01:02:03.456Z consoleAuth: accepted replaced access token from record path=/tdpm.txt via=query userAgent=test-agent remoteAddress=203.0.113.10',
          );
          expect(acceptedLog).not.toContain(previousToken);
          expect(acceptedLog).not.toContain(currentToken);
          expect(acceptedLog).not.toContain(sha256Hex(previousToken));
          expect(acceptedLog).not.toContain(
            sha256Hex(previousToken).slice(0, 8),
          );
          expect(acceptedLog).not.toContain(sha256Hex(currentToken));
        } finally {
          consoleInfoSpy.mockRestore();
          fs.rmSync(staticDir, { recursive: true, force: true });
        }
      },
    );

    it.each([
      { name: 'the API path', requestPath: '/api/timersettings' },
      { name: 'the attachment path', requestPath: '/api/attachment-kind' },
    ])(
      'accepts a record-only header token on $name without Set-Cookie or the current-token header',
      async ({ requestPath }) => {
        const consoleInfoSpy = jest
          .spyOn(console, 'info')
          .mockImplementation(() => {});
        const response = responseFor();
        try {
          await handleWebRequest(
            {
              ...optionsFor({ previousAccessToken: null }),
              consoleAccessTokenReplacementRecord: replacementRecord(),
            },
            requestFor(requestPath + '?k=' + previousToken, {
              'user-agent': 'test-agent',
            }),
            response,
            true,
          );

          expect(response.writeHead).not.toHaveBeenCalledWith(
            401,
            anythingMatcher,
          );
          expect(response.setHeader).not.toHaveBeenCalledWith(
            'Set-Cookie',
            anythingMatcher,
          );
          expect(response.setHeader).not.toHaveBeenCalledWith(
            CONSOLE_CURRENT_ACCESS_TOKEN_HEADER,
            anythingMatcher,
          );
          const logged = consoleInfoSpy.mock.calls
            .map((call) => String(call[0]))
            .filter((line) => line.includes('accepted replaced access token'));
          expect(logged).toHaveLength(1);
          expect(logged[0]).toContain(
            `consoleAuth: accepted replaced access token from record path=${requestPath} via=query`,
          );
          expect(logged[0]).not.toContain(sha256Hex(previousToken));
        } finally {
          consoleInfoSpy.mockRestore();
        }
      },
    );

    it('accepts a live replacement-record token beside a revoked current token over HTTPS without handoff', async () => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => {});
      const response = responseFor();
      try {
        await handleWebRequest(
          {
            ...optionsFor({ previousAccessToken: null }),
            consoleAccessTokenReplacementRecord: replacementRecord(),
            revokedConsoleAccessTokenSha256: [sha256Hex(currentToken)],
          },
          requestFor(`/api/timersettings?k=${currentToken}`, {
            [CONSOLE_TOKEN_HEADER]: previousToken,
          }),
          response,
          true,
        );

        expect(response.writeHead).not.toHaveBeenCalledWith(
          401,
          expect.anything(),
        );
        expect(response.setHeader).not.toHaveBeenCalledWith(
          'Set-Cookie',
          expect.anything(),
        );
        expect(response.setHeader).not.toHaveBeenCalledWith(
          CONSOLE_CURRENT_ACCESS_TOKEN_HEADER,
          expect.anything(),
        );
        expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
        expect(consoleInfoSpy.mock.calls[0]?.[0]).toEqual(
          expect.stringContaining(
            'consoleAuth: accepted replaced access token from record path=/api/timersettings via=header',
          ),
        );
      } finally {
        consoleInfoSpy.mockRestore();
      }
    });

    it('rejects the same revoked-current and replacement-record request over plain HTTP', async () => {
      const response = responseFor();

      await handleWebRequest(
        {
          ...optionsFor({ previousAccessToken: null }),
          consoleAccessTokenReplacementRecord: replacementRecord(),
          revokedConsoleAccessTokenSha256: [sha256Hex(currentToken)],
        },
        requestFor(`/api/timersettings?k=${currentToken}`, {
          [CONSOLE_TOKEN_HEADER]: previousToken,
        }),
        response,
        false,
      );

      expect(response.writeHead).toHaveBeenCalledWith(
        401,
        expect.objectContaining({ 'Cache-Control': 'no-store' }),
      );
    });

    it('does not hand off a cookie on the root redirect for a record-only token', async () => {
      const response = responseFor();
      await handleWebRequest(
        {
          ...optionsFor({ previousAccessToken: null }),
          consoleAccessTokenReplacementRecord: replacementRecord(),
        },
        requestFor('/?k=' + previousToken),
        response,
        true,
      );

      expect(response.writeHead).toHaveBeenCalledWith(
        302,
        expect.objectContaining({ Location: '/' }),
      );
      expect(response.writeHead).toHaveBeenCalledWith(302, noSetCookieMatcher);
    });

    it('hands the current token to a configured previous-token client on the API path', async () => {
      const response = responseFor();
      await handleWebRequest(
        optionsFor({ previousAccessToken: previousAccessToken }),
        requestFor('/api/timersettings', {
          [CONSOLE_TOKEN_HEADER]: previousToken,
        }),
        response,
        true,
      );

      expect(response.setHeader).toHaveBeenCalledWith(
        'Set-Cookie',
        expect.stringContaining(currentToken),
      );
      expect(response.setHeader).toHaveBeenCalledWith(
        CONSOLE_CURRENT_ACCESS_TOKEN_HEADER,
        currentToken,
      );
    });

    it.each<{
      name: string;
      requestPath: string;
      headers: Record<string, string>;
    }>([
      {
        name: 'replacement record in the query and configured previous token in the header',
        requestPath: '/api/timersettings?k=record-only-order-token',
        headers: { [CONSOLE_TOKEN_HEADER]: 'configured-order-previous-token' },
      },
      {
        name: 'replacement record in the header and configured previous token in the cookie',
        requestPath: '/api/timersettings',
        headers: {
          [CONSOLE_TOKEN_HEADER]: 'record-only-order-token',
          cookie: `${CONSOLE_TOKEN_COOKIE}=configured-order-previous-token`,
        },
      },
    ])(
      'hands off when a configured previous token follows a record-only token in $name',
      async ({ requestPath, headers }) => {
        const response = responseFor();

        await handleWebRequest(
          {
            ...optionsFor({
              previousAccessToken: {
                token: 'configured-order-previous-token',
                expiresAt: new Date('2099-01-01T00:00:00.000Z'),
              },
            }),
            consoleAccessTokenReplacementRecord: {
              currentTokenSha256: sha256Hex(currentToken),
              replacedTokens: [
                {
                  tokenSha256: sha256Hex('record-only-order-token'),
                  replacedAt: new Date('2026-12-24T01:02:03.456Z'),
                },
              ],
            },
          },
          requestFor(requestPath, headers),
          response,
          true,
        );

        expect(response.writeHead).not.toHaveBeenCalledWith(
          401,
          expect.anything(),
        );
        expect(response.setHeader).toHaveBeenCalledWith(
          'Set-Cookie',
          buildTokenCookie(currentToken, true),
        );
        expect(response.setHeader).toHaveBeenCalledWith(
          CONSOLE_CURRENT_ACCESS_TOKEN_HEADER,
          currentToken,
        );
      },
    );
  });

  it('rejects an expired previous token', async () => {
    const response = responseFor();

    await handleWebRequest(
      optionsFor({
        previousAccessToken: {
          token: previousToken,
          expiresAt: new Date('2000-01-01T00:00:00.000Z'),
        },
      }),
      requestFor('/api/timersettings', {
        [CONSOLE_TOKEN_HEADER]: previousToken,
      }),
      response,
      true,
    );

    expect(response.writeHead).toHaveBeenCalledWith(
      401,
      expect.objectContaining({ 'Cache-Control': 'no-store' }),
    );
  });

  it('keeps current-token behavior when no previous token is configured', async () => {
    const currentResponse = responseFor();
    await handleWebRequest(
      optionsFor({ previousAccessToken: null }),
      requestFor('/?k=' + currentToken),
      currentResponse,
      true,
    );
    expect(currentResponse.writeHead).toHaveBeenCalledWith(
      302,
      expect.objectContaining({
        'Set-Cookie': buildTokenCookie(currentToken, true),
      }),
    );

    const acceptedResponse = responseFor();
    await handleWebRequest(
      optionsFor({ previousAccessToken: null }),
      requestFor('/api/timersettings', {
        [CONSOLE_TOKEN_HEADER]: currentToken,
      }),
      acceptedResponse,
      true,
    );
    expect(acceptedResponse.writeHead).not.toHaveBeenCalledWith(
      401,
      expect.anything(),
    );
    expect(acceptedResponse.setHeader).not.toHaveBeenCalledWith(
      'X-Tdpm-Console-Current-Access-Token',
      expect.anything(),
    );

    const rejectedResponse = responseFor();
    await handleWebRequest(
      optionsFor({ previousAccessToken: null }),
      requestFor('/api/timersettings', {
        [CONSOLE_TOKEN_HEADER]: previousToken,
      }),
      rejectedResponse,
      true,
    );
    expect(rejectedResponse.writeHead).toHaveBeenCalledWith(
      401,
      expect.objectContaining({ 'Cache-Control': 'no-store' }),
    );
    expect(rejectedResponse.setHeader).not.toHaveBeenCalledWith(
      'X-Tdpm-Console-Current-Access-Token',
      expect.anything(),
    );
  });

  it.each([
    '/api/attachment-kind?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fabc-123',
    '/api/attachment-media?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fabc-123',
  ])(
    'hands the current token on previous-token attachment requests: %s',
    async (url) => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => {});
      const response = responseFor();
      try {
        await handleWebRequest(
          optionsFor(),
          requestFor(url, { [CONSOLE_TOKEN_HEADER]: previousToken }),
          response,
          true,
        );

        expect(response.setHeader).toHaveBeenCalledWith(
          'Set-Cookie',
          buildTokenCookie(currentToken, true),
        );
        expect(response.setHeader).toHaveBeenCalledWith(
          'X-Tdpm-Console-Current-Access-Token',
          currentToken,
        );
        expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
        expect(consoleInfoSpy.mock.calls[0]?.[0]).toBe(
          `2026-12-25T01:02:03.456Z consoleAuth: issued current access token to previous token client path=${new URL(url, 'http://localhost').pathname} via=header userAgent= remoteAddress=203.0.113.10`,
        );
      } finally {
        consoleInfoSpy.mockRestore();
      }
    },
  );

  it('marks a dashboard-row recomputation failure instead of publishing zero counts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-row-error-'));
    const response = responseFor();
    jest.mocked(readProjectRowWithFreshness).mockImplementationOnce(() => {
      throw new Error('row recomputation failed');
    });
    try {
      await handleWebRequest(
        optionsFor({
          dashboardDataDir: root,
          dashboardProjectNames: ['acme'],
        }),
        requestFor('/api/projects', { [CONSOLE_TOKEN_HEADER]: currentToken }),
        response,
        false,
      );
      expect(response.end).toHaveBeenCalledWith(
        expect.stringContaining('"errors":{"acme":'),
      );
      expect(response.end).not.toHaveBeenCalledWith(
        expect.stringContaining('"todoByHumanCounts":{"acme":0}'),
      );
    } finally {
      jest.mocked(readProjectRowWithFreshness).mockReset();
      jest
        .mocked(readProjectRowWithFreshness)
        .mockImplementation((dashboardDataDir, projectName) => {
          const actual = jest.requireActual<
            typeof import('./dashboardComposeService')
          >('./dashboardComposeService');
          return actual.readProjectRowWithFreshness(
            dashboardDataDir,
            projectName,
          );
        });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('rejected console access token logging', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-25T01:02:03.456Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  type TestServerResponse = Omit<http.ServerResponse, 'writeHead'> & {
    writeHead: {
      (
        this: void,
        statusCode: number,
        statusMessage?: string,
        headers?: http.OutgoingHttpHeaders,
      ): http.ServerResponse;
      (
        this: void,
        statusCode: number,
        headers?: http.OutgoingHttpHeaders,
      ): http.ServerResponse;
    };
  };

  const currentToken = 'rejected-test-current-token';
  const requestFor = (
    url: string,
    headers: Record<string, string> = {},
    remoteAddress = '198.51.100.41',
  ) => {
    const request = mock<http.IncomingMessage>();
    request.method = 'GET';
    request.url = url;
    request.headers = headers;
    Object.defineProperty(request, 'socket', {
      value: { remoteAddress },
    });
    return request;
  };

  const responseFor = (): TestServerResponse => mock<TestServerResponse>();

  const optionsFor = (): WebServerOptions => ({
    accessToken: currentToken,
    uiDistDir: os.tmpdir(),
    consoleDataOutputDir: null,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [],
    previousAccessToken: null,
  });

  it.each<{
    pathname: string;
    via: 'header' | 'query' | 'cookie' | 'none';
    token: string | null;
    headers: Record<string, string>;
    remoteAddress: string;
  }>([
    {
      pathname: '/api/review',
      via: 'header' as const,
      token: 'rejected-header-token',
      headers: { [CONSOLE_TOKEN_HEADER]: 'rejected-header-token' },
      remoteAddress: '198.51.100.42',
    },
    {
      pathname: '/tdpm.txt',
      via: 'query' as const,
      token: 'rejected-query-token',
      headers: {},
      remoteAddress: '198.51.100.43',
    },
    {
      pathname: '/api/attachment-kind',
      via: 'cookie' as const,
      token: 'rejected-cookie-token',
      headers: {
        cookie: `${CONSOLE_TOKEN_COOKIE}=rejected-cookie-token`,
      },
      remoteAddress: '198.51.100.44',
    },
    {
      pathname: '/api/attachment-media',
      via: 'none' as const,
      token: null,
      headers: {},
      remoteAddress: '198.51.100.45',
    },
  ])(
    'logs a rejected $via token without exposing credentials on $pathname',
    async ({ pathname, via, token, headers, remoteAddress }) => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => {});
      const response = responseFor();
      const query = via === 'query' ? `?k=${token}&secret=query-value` : '';

      try {
        await handleWebRequest(
          optionsFor(),
          requestFor(`${pathname}${query}`, headers, remoteAddress),
          response,
          true,
        );

        expect(response.writeHead).toHaveBeenCalledWith(
          401,
          expect.objectContaining({ 'Cache-Control': 'no-store' }),
        );
        const serializedLog = consoleInfoSpy.mock.calls
          .map((argumentsForCall) => argumentsForCall.map(String).join(' '))
          .join('\n');
        const tokenSha256Prefix =
          token === null
            ? null
            : createHash('sha256')
                .update(token, 'utf8')
                .digest('hex')
                .slice(0, 8);
        expect(serializedLog).toContain(
          formatRejectedConsoleAccessTokenLog({
            pathname,
            via,
            tokenSha256Prefix,
            userAgent: undefined,
            remoteAddress,
          }),
        );
        expect(serializedLog).not.toContain(token ?? 'never-presented-token');
        expect(serializedLog).not.toContain('secret=query-value');
        expect(serializedLog).not.toContain('?k=');
      } finally {
        consoleInfoSpy.mockRestore();
      }
    },
  );

  it('describes query, header, cookie, and absent presented tokens', () => {
    const queryToken = 'query-token';
    const headerToken = 'header-token';
    const cookieToken = 'cookie-token';
    const prefixFor = (token: string): string =>
      createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 8);

    expect(
      describePresentedConsoleToken({
        queryToken,
        headerToken: [headerToken],
        cookieToken,
      }),
    ).toEqual({ via: 'query', tokenSha256Prefix: prefixFor(queryToken) });
    expect(
      describePresentedConsoleToken({
        queryToken: '',
        headerToken,
        cookieToken,
      }),
    ).toEqual({ via: 'header', tokenSha256Prefix: prefixFor(headerToken) });
    expect(
      describePresentedConsoleToken({
        queryToken: null,
        headerToken: '',
        cookieToken,
      }),
    ).toEqual({ via: 'cookie', tokenSha256Prefix: prefixFor(cookieToken) });
    expect(
      describePresentedConsoleToken({
        queryToken: null,
        headerToken: undefined,
        cookieToken: '',
      }),
    ).toEqual({ via: 'none', tokenSha256Prefix: null });
  });

  it('formats a bounded rejected-token log line', () => {
    expect(
      formatRejectedConsoleAccessTokenLog({
        pathname: '/api/review',
        via: 'header',
        tokenSha256Prefix: '0123abcd',
        userAgent: 'u'.repeat(121),
        remoteAddress: '198.51.100.46',
      }),
    ).toBe(
      `2026-12-25T01:02:03.456Z consoleAuth: rejected access token path=/api/review via=header tokenSha256Prefix=0123abcd userAgent=${'u'.repeat(120)} remoteAddress=198.51.100.46`,
    );
  });

  const createBoundedRejectionLogLimiter = (input: {
    intervalMs: number;
    now: () => number;
    maxEntries: number;
  }) => createConsoleRejectionLogLimiter(input);

  it('rate-limits identical rejection keys for one interval', () => {
    let now = 1000;
    const limiter = createBoundedRejectionLogLimiter({
      intervalMs: 60000,
      now: () => now,
      maxEntries: 10,
    });

    expect(limiter('same-token:/api/review:198.51.100.47')).toBe(true);
    now = 60999;
    expect(limiter('same-token:/api/review:198.51.100.47')).toBe(false);
    now = 61000;
    expect(limiter('same-token:/api/review:198.51.100.47')).toBe(true);
    expect(limiter('different-token:/api/review:198.51.100.47')).toBe(true);
    expect(limiter('same-token:/tdpm.txt:198.51.100.47')).toBe(true);
    expect(limiter('same-token:/api/review:198.51.100.48')).toBe(true);
  });

  it('bounds live rejection keys and recovers after the oldest entries expire', () => {
    let now = 1000;
    const limiter = createBoundedRejectionLogLimiter({
      intervalMs: 60000,
      now: () => now,
      maxEntries: 2,
    });

    expect(limiter('first')).toBe(true);
    expect(limiter('second')).toBe(true);
    expect(limiter('third')).toBe(false);
    expect(limiter('first')).toBe(false);

    now = 61000;
    expect(limiter('first')).toBe(true);
    expect(limiter('second')).toBe(true);
    expect(limiter('third')).toBe(false);
    expect(limiter('first')).toBe(false);
  });

  it.each([
    {
      name: 'current access token',
      token: 'rejected-test-current-token',
      options: {
        previousAccessToken: null,
      },
      remoteAddress: '198.51.100.52',
    },
    {
      name: 'previous access token',
      token: 'rejected-test-previous-token',
      options: {
        previousAccessToken: {
          token: 'rejected-test-previous-token',
          expiresAt: new Date('2099-01-01T00:00:00.000Z'),
        },
      },
      remoteAddress: '198.51.100.53',
    },
  ])(
    'redacts a credential-like path segment for the $name',
    async ({ token, options, remoteAddress }) => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => {});
      const response = responseFor();

      try {
        await handleWebRequest(
          {
            ...optionsFor(),
            ...options,
          },
          requestFor(`/api/${token}`, {}, remoteAddress),
          response,
          true,
        );

        expect(response.writeHead).toHaveBeenCalledWith(
          401,
          expect.objectContaining({ 'Cache-Control': 'no-store' }),
        );
        const serializedLog = consoleInfoSpy.mock.calls
          .map((argumentsForCall) => argumentsForCall.map(String).join(' '))
          .join('\n');
        expect(serializedLog).toContain(
          `2026-12-25T01:02:03.456Z consoleAuth: rejected access token path=/api/:redacted via=none tokenSha256Prefix=none userAgent= remoteAddress=${remoteAddress}`,
        );
        expect(serializedLog).not.toContain(token);
      } finally {
        consoleInfoSpy.mockRestore();
      }
    },
  );

  it('redacts a 24-character opaque path segment while preserving rejection details', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    const response = responseFor();
    const opaqueSegment = 'A1b2C3d4E5f6G7h8I9j0K1l2';
    const rejectedToken = 'opaque-log-token';
    const remoteAddress = '198.51.100.54';

    try {
      await handleWebRequest(
        optionsFor(),
        requestFor(
          `/api/${opaqueSegment}?k=${rejectedToken}`,
          { 'user-agent': 'opaque-test-agent' },
          remoteAddress,
        ),
        response,
        true,
      );

      expect(response.writeHead).toHaveBeenCalledWith(
        401,
        expect.objectContaining({ 'Cache-Control': 'no-store' }),
      );
      const serializedLog = consoleInfoSpy.mock.calls
        .map((argumentsForCall) => argumentsForCall.map(String).join(' '))
        .join('\n');
      const tokenSha256Prefix = createHash('sha256')
        .update(rejectedToken, 'utf8')
        .digest('hex')
        .slice(0, 8);
      expect(serializedLog).toContain(
        formatRejectedConsoleAccessTokenLog({
          pathname: '/api/:redacted',
          via: 'query',
          tokenSha256Prefix,
          userAgent: 'opaque-test-agent',
          remoteAddress,
        }),
      );
      expect(serializedLog).not.toContain(opaqueSegment);
      expect(serializedLog).toContain(`tokenSha256Prefix=${tokenSha256Prefix}`);
      expect(serializedLog).toContain(`remoteAddress=${remoteAddress}`);
    } finally {
      consoleInfoSpy.mockRestore();
    }
  });

  it('limits rotating rejected tokens from one remote address to 1000 log lines', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(2_000_000);
    const remoteAddress = '198.51.100.55';

    try {
      for (let requestIndex = 0; requestIndex < 1001; requestIndex += 1) {
        const token = `rotating-token-${String(requestIndex).padStart(10, '0')}`;
        await handleWebRequest(
          optionsFor(),
          requestFor(`/api/r${requestIndex}?k=${token}`, {}, remoteAddress),
          responseFor(),
          true,
        );
      }

      expect(consoleInfoSpy.mock.calls.length).toBeLessThanOrEqual(1000);
    } finally {
      nowSpy.mockRestore();
      consoleInfoSpy.mockRestore();
    }
  });

  it('logs an identical rejected request once within a minute and again after it', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    const nowSpy = jest.spyOn(Date, 'now');
    const token = 'rate-limited-rejected-token';
    const url = `/api/review?k=${token}`;
    try {
      nowSpy.mockReturnValue(1_000_000);
      await handleWebRequest(
        optionsFor(),
        requestFor(url, {}, '198.51.100.49'),
        responseFor(),
        true,
      );
      nowSpy.mockReturnValue(1_059_999);
      await handleWebRequest(
        optionsFor(),
        requestFor(url, {}, '198.51.100.49'),
        responseFor(),
        true,
      );
      expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
      nowSpy.mockReturnValue(1_060_000);
      await handleWebRequest(
        optionsFor(),
        requestFor(url, {}, '198.51.100.49'),
        responseFor(),
        true,
      );
      expect(consoleInfoSpy).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
      consoleInfoSpy.mockRestore();
    }
  });

  it('does not log rejected access for accepted current or previous tokens', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    try {
      await handleWebRequest(
        optionsFor(),
        requestFor(`/?k=${currentToken}`, {}, '198.51.100.50'),
        responseFor(),
        true,
      );
      await handleWebRequest(
        {
          ...optionsFor(),
          previousAccessToken: {
            token: 'accepted-previous-token',
            expiresAt: new Date('2099-01-01T00:00:00.000Z'),
          },
        },
        requestFor(
          '/api/review?k=accepted-previous-token',
          {},
          '198.51.100.51',
        ),
        responseFor(),
        true,
      );
      expect(
        consoleInfoSpy.mock.calls
          .map((argumentsForCall) => argumentsForCall.map(String).join(' '))
          .join('\n'),
      ).not.toContain('consoleAuth: rejected');
    } finally {
      consoleInfoSpy.mockRestore();
    }
  });
});

describe('webServer integration', () => {
  const testToken = 'integration-test-token-value';

  it('binds HTTP to listenHost and the environment fallback', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-host-'));
    const previous = process.env.TDPM_CONSOLE_LISTEN_HOST;
    try {
      const explicit = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        port: 0,
        listenHost: '127.0.0.1',
      });
      expect(listeningAddress(explicit.address())).toBe('127.0.0.1');
      await closeServer(explicit);

      process.env.TDPM_CONSOLE_LISTEN_HOST = '127.0.0.1';
      const fromEnv = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        port: 0,
      });
      try {
        expect(listeningAddress(fromEnv.address())).toBe('127.0.0.1');
      } finally {
        await closeServer(fromEnv);
      }
    } finally {
      if (previous === undefined) delete process.env.TDPM_CONSOLE_LISTEN_HOST;
      else process.env.TDPM_CONSOLE_LISTEN_HOST = previous;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps the stored dashboard row in /api/projects when fresh recomputation fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-projects-'));
    const dashboardDataDir = path.join(tmpDir, 'dashboard');
    const cacheDir = path.join(tmpDir, 'cache');
    fs.mkdirSync(path.join(dashboardDataDir, 'projects'), { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(dashboardDataDir, 'projects', 'acme.json'),
      JSON.stringify({
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'HiromiShikata',
        allIssuesCacheDir: cacheDir,
        todo: 1,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        humanPendingRed: 0,
        humanPendingYellow: 0,
        consoleTodoByHumanCount: 3,
        consoleAwaitingOwnerCount: 2,
      }),
    );
    fs.writeFileSync(
      path.join(cacheDir, 'latest.json'),
      JSON.stringify({
        lastFetchedAt: '2026-06-26T12:05:00.000Z',
        project: { story: { stories: [] } },
        issues: [
          {
            nameWithOwner: 'acme-labs/portal',
            isClosed: false,
            assignees: ['HiromiShikata'],
          },
        ],
      }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir,
      dashboardProjectNames: ['acme'],
      port: 0,
    });
    try {
      const response = await requestServer(
        server,
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      const responseBody = parseJsonBody(response.body);
      if (!isActionableCountsResponse(responseBody)) {
        throw new Error('expected actionable counts in the projects response');
      }
      expect(responseBody.actionableCounts).toEqual({
        awaitingOwnerCounts: { acme: 2 },
        todoByHumanCounts: { acme: 3 },
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const requestServer = (
    server: http.Server,
    requestPath: string,
    headers: http.OutgoingHttpHeaders = {},
    method = 'GET',
    body?: unknown,
  ): Promise<{
    statusCode: number;
    body: string;
    cacheControl: string | undefined;
    contentType: string | undefined;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    const payload = body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: '127.0.0.1',
          port,
          path: requestPath,
          method,
          headers:
            payload === null
              ? headers
              : {
                  ...headers,
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                },
        },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
              cacheControl: response.headers['cache-control'],
              contentType: response.headers['content-type'],
            });
          });
        },
      );
      request.on('error', reject);
      if (payload !== null) {
        request.write(payload);
      }
      request.end();
    });
  };

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  it('starts on an ephemeral port and closes gracefully', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    const address = server.address();
    expect(address).not.toBeNull();
    expect(typeof address).not.toBe('string');
    await closeServer(server);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('stopWebServer resolves even when a connection has an incomplete in-progress request', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    const serverReceivedPartialRequestBytes = new Promise<void>((resolve) => {
      server.once('connection', (serverSideSocket: net.Socket) => {
        serverSideSocket.once('data', () => resolve());
      });
    });
    const socket = net.connect(port, '127.0.0.1');
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('error', reject);
      });
      socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n');
      await serverReceivedPartialRequestBytes;

      const result = await Promise.race([
        stopWebServer(server).then(() => 'stopped'),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve('timed out'), 2000),
        ),
      ]);

      expect(result).toBe('stopped');
    } finally {
      socket.destroy();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves the placeholder index without a token when ui-dist is absent', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'missing-ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const root = await requestServer(server, '/');
      expect(root.statusCode).toBe(200);
      expect(root.body).toContain('TDPM Console');
      expect(root.cacheControl).toBe('no-store');
      expect(root.contentType).toContain('text/html');

      const indexHtml = await requestServer(server, '/index.html');
      expect(indexHtml.statusCode).toBe(200);
      expect(indexHtml.cacheControl).toBe('no-store');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 404 for a missing non-index file when ui-dist is absent', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'missing-ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const missing = await requestServer(server, '/assets/app.js');
      expect(missing.statusCode).toBe(404);
      expect(missing.cacheControl).toBe('no-store');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves built bootstrap assets without a token', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(path.join(uiDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      '<!DOCTYPE html><title>built</title>',
    );
    fs.writeFileSync(
      path.join(uiDistDir, 'assets', 'app.js'),
      'console.log("app");',
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const index = await requestServer(server, '/');
      expect(index.statusCode).toBe(200);
      expect(index.body).toContain('built');

      const appJs = await requestServer(server, '/assets/app.js');
      expect(appJs.statusCode).toBe(200);
      expect(appJs.body).toContain('app');
      expect(appJs.contentType).toContain('text/javascript');
      expect(appJs.cacheControl).toBe('no-store');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves the SPA index for per-project app routes without a token', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      '<!DOCTYPE html><title>spa</title><div id="root"></div>',
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const projectRoot = await requestServer(server, '/projects/acme');
      expect(projectRoot.statusCode).toBe(200);
      expect(projectRoot.body).toContain('spa');
      expect(projectRoot.contentType).toContain('text/html');
      expect(projectRoot.cacheControl).toBe('no-store');

      const projectTab = await requestServer(server, '/projects/globex/prs');
      expect(projectTab.statusCode).toBe(200);
      expect(projectTab.body).toContain('spa');

      const unknownTab = await requestServer(
        server,
        '/projects/globex/unknown',
      );
      expect(unknownTab.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves the placeholder index for per-project routes when ui-dist is absent', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'missing-ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const projectRoot = await requestServer(server, '/projects/acme/prs');
      expect(projectRoot.statusCode).toBe(200);
      expect(projectRoot.body).toContain('TDPM Console');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects dot-prefixed paths with 404', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, '.env'), 'SECRET=should-not-serve');
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const dotEnv = await requestServer(server, '/.env');
      expect(dotEnv.statusCode).toBe(404);
      expect(dotEnv.body).not.toContain('SECRET');

      const dotGit = await requestServer(server, '/.git/config');
      expect(dotGit.statusCode).toBe(404);

      const nestedDot = await requestServer(server, '/foo/.bar');
      expect(nestedDot.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects .json and /api/* without a token and passes the gate with a valid token', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const jsonNoToken = await requestServer(server, '/data/situation.json');
      expect(jsonNoToken.statusCode).toBe(401);
      expect(jsonNoToken.cacheControl).toBe('no-store');

      const apiNoToken = await requestServer(server, '/api/review');
      expect(apiNoToken.statusCode).toBe(401);

      const jsonWithQueryToken = await requestServer(
        server,
        `/data/situation.json?k=${testToken}`,
      );
      expect(jsonWithQueryToken.statusCode).toBe(404);

      const apiWithQueryToken = await requestServer(
        server,
        `/api/review?k=${testToken}`,
      );
      expect(apiWithQueryToken.statusCode).toBe(404);

      const apiWithHeaderToken = await requestServer(server, '/api/review', {
        [CONSOLE_TOKEN_HEADER]: testToken,
      });
      expect(apiWithHeaderToken.statusCode).toBe(404);

      const apiWithWrongToken = await requestServer(
        server,
        '/api/review?k=wrong-token',
      );
      expect(apiWithWrongToken.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('protects and serves timer settings through authenticated GET and POST endpoints', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: tmpDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['acme'],
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    const settings = {
      timerMode: true,
      projectMinutes: { acme: 1 },
    };
    try {
      const unauthorized = await requestServer(server, '/api/timersettings');
      expect(unauthorized.statusCode).toBe(401);

      const readBeforeSave = await requestServer(
        server,
        `/api/timersettings?k=${testToken}`,
      );
      expect(readBeforeSave.statusCode).toBe(200);
      expect(JSON.parse(readBeforeSave.body)).toBeNull();

      const saved = await requestServer(
        server,
        `/api/timersettings?k=${testToken}`,
        {},
        'POST',
        settings,
      );
      expect(saved.statusCode).toBe(200);
      expect(JSON.parse(saved.body)).toEqual(settings);

      const readAfterSave = await requestServer(server, '/api/timersettings', {
        [CONSOLE_TOKEN_HEADER]: testToken,
      });
      expect(readAfterSave.statusCode).toBe(200);
      expect(JSON.parse(readAfterSave.body)).toEqual(settings);

      const wrongToken = await requestServer(
        server,
        '/api/timersettings?k=wrong-token',
      );
      expect(wrongToken.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves favicon.svg without a token and returns image/svg+xml', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'favicon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#0f172a"/></svg>',
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await requestServer(server, '/favicon.svg');
      expect(response.statusCode).toBe(200);
      expect(response.contentType).toBe('image/svg+xml');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves manifest.webmanifest without a token and returns application/manifest+json; charset=utf-8', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'manifest.webmanifest'),
      '{"name":"x"}',
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await requestServer(server, '/manifest.webmanifest');
      expect(response.statusCode).toBe(200);
      expect(response.contentType).toBe(
        'application/manifest+json; charset=utf-8',
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves an icon-192.png file without a token and returns image/png', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'icon-192.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await requestServer(server, '/icon-192.png');
      expect(response.statusCode).toBe(200);
      expect(response.contentType).toBe('image/png');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer new routes integration', () => {
  const testToken = 'integration-test-token-value';

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const request = (
    server: http.Server,
    method: string,
    requestPath: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{
    statusCode: number;
    body: string;
    contentType: string | undefined;
    cacheControl: string | undefined;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    const payload = body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        {
          host: '127.0.0.1',
          port,
          path: requestPath,
          method,
          headers:
            payload === null
              ? headers
              : {
                  ...headers,
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                },
        },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
              contentType: response.headers['content-type'],
              cacheControl: response.headers['cache-control'],
            });
          });
        },
      );
      httpRequest.on('error', reject);
      if (payload !== null) {
        httpRequest.write(payload);
      }
      httpRequest.end();
    });
  };

  it('returns 400 for a url that is not a GitHub issue or pull request url, without resolving the repository or reporting an error', async () => {
    const urlReadPaths = [
      '/api/itembody',
      '/api/comments',
      '/api/crossreferences',
      '/api/prfiles',
      '/api/prcommits',
      '/api/relatedprs',
      '/api/issuetitle',
      '/api/pullrequeststatus',
    ];
    const invalidUrls = ['x', '', 'https://example.com/o/r/issues/1'];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const consoleErrorReporter = jest.fn(async () => {});
    const resolveIssueRepository = jest.fn(() => {
      throw new Error('the repository must not be resolved for an invalid url');
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveIssueRepository,
      consoleErrorReporter,
      port: 0,
    });
    try {
      for (const readPath of urlReadPaths) {
        for (const invalidUrl of invalidUrls) {
          const response = await request(
            server,
            'GET',
            `${readPath}?k=${testToken}&url=${encodeURIComponent(invalidUrl)}`,
          );
          expect({
            readPath,
            invalidUrl,
            statusCode: response.statusCode,
          }).toEqual({
            readPath,
            invalidUrl,
            statusCode: 400,
          });
          expect(JSON.parse(response.body)).toEqual({
            error:
              'url query parameter must be a GitHub issue or pull request URL',
          });
        }
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      expect(resolveIssueRepository).not.toHaveBeenCalled();
      expect(consoleErrorReporter).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns a plain 400 response without reporting unparseable request targets', async () => {
    const malformedTargets = [
      '//[bad',
      String.raw`/\^[]8;;https://interact.sh"/onmouseover="alert(1)\^Gexample\^[]8;;\^G`,
    ];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      consoleErrorReporter,
      port: 0,
    });
    try {
      for (const requestTarget of malformedTargets) {
        const response = await request(server, 'GET', requestTarget);
        expect(response.statusCode).toBe(400);
        expect(response.contentType).toBe('text/plain; charset=utf-8');
        expect(response.cacheControl).toBe('no-store');
        expect(response.body).not.toContain('<html');
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        expect(consoleErrorReporter).not.toHaveBeenCalled();
      }
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps the existing projects route response', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        pjcodes: [],
        projectUrls: null,
        fleetTaskCreateUrl: null,
        nameWithOwnerByPjcode: null,
        disabledPjcodes: [],
        workflowStoryEntries: null,
        workflowAgentOptions: null,
        actionableCounts: null,
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const buildProject = (): Project => ({
    ...mock<Project>(),
    id: 'PVT_1',
    status: {
      name: 'Status',
      fieldId: 'statusField',
      statuses: [
        {
          id: 'status_aw',
          name: 'Awaiting workspace',
          color: 'GRAY',
          description: '',
        },
      ],
    },
  });

  it('serves a data list file through the token gate without done filtering', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const listDir = path.join(dataDir, 'acme', 'prs');
    fs.mkdirSync(listDir, { recursive: true });
    fs.writeFileSync(
      path.join(listDir, 'list.json'),
      JSON.stringify({
        pjcode: 'acme',
        items: [
          { projectItemId: 'PVTI_keep' },
          { projectItemId: 'PVTI_also_keep' },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(listDir, '.done.json'),
      JSON.stringify({ projectItemIds: ['PVTI_also_keep'] }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const unauthorized = await request(
        server,
        'GET',
        '/projects/acme/prs/list.json',
      );
      expect(unauthorized.statusCode).toBe(401);

      const authorized = await request(
        server,
        'GET',
        `/projects/acme/prs/list.json?k=${testToken}`,
      );
      expect(authorized.statusCode).toBe(200);
      const parsed: unknown = JSON.parse(authorized.body);
      expect(parsed).toEqual({
        pjcode: 'acme',
        items: [
          { projectItemId: 'PVTI_keep' },
          { projectItemId: 'PVTI_also_keep' },
        ],
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves a read api response when an issue repository is injected', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueOrPullRequestBody.mockResolvedValue('body text');
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      issueTitleStateCache: new IssueTitleStateCache(),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/itembody?k=${testToken}&url=https://github.com/o/r/issues/1`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ body: 'body text' });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reads through the issue repository resolved from the requested url', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const defaultIssueRepository = mock<IssueRepository>();
    defaultIssueRepository.getIssueOrPullRequestBody.mockResolvedValue(
      'default token body',
    );
    const ownerIssueRepository = mock<IssueRepository>();
    ownerIssueRepository.getIssueOrPullRequestBody.mockResolvedValue(
      'owner token body',
    );
    const resolvedUrls: string[] = [];
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: defaultIssueRepository,
      resolveIssueRepository: (issueOrPullRequestUrl: string) => {
        resolvedUrls.push(issueOrPullRequestUrl);
        return ownerIssueRepository;
      },
      issueTitleStateCache: new IssueTitleStateCache(),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/itembody?k=${testToken}&url=https://github.com/acme-labs/acme-portal-mock/issues/178`,
      );
      expect(JSON.parse(response.body)).toEqual({ body: 'owner token body' });
      expect(resolvedUrls).toEqual([
        'https://github.com/acme-labs/acme-portal-mock/issues/178',
      ]);
      expect(
        defaultIssueRepository.getIssueOrPullRequestBody,
      ).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 429 with the rate limit error message instead of 500 when the repository throws a GitHub rate limit error', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const rateLimitMessage =
      'Failed to fetch body for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
    issueRepository.getIssueOrPullRequestBody.mockRejectedValue(
      new GitHubRateLimitError(rateLimitMessage),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      issueTitleStateCache: new IssueTitleStateCache(),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/itembody?k=${testToken}&url=https://github.com/o/r/issues/1`,
      );
      expect(response.statusCode).toBe(429);
      expect(JSON.parse(response.body)).toEqual({ error: rateLimitMessage });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves the pull request status read api when a status cache is injected', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.getOpenPullRequestCiStatus.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: 'feature-branch',
      createdAt: '2024-01-01T00:00:00Z',
      isDraft: false,
      isConflicted: true,
      mergeable: 'CONFLICTING',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: true,
      missingRequiredCheckNames: ['build'],
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      issueTitleStateCache: new IssueTitleStateCache(),
      pullRequestStatusCache: new PullRequestStatusCache(),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/pullrequeststatus?k=${testToken}&url=https://github.com/o/r/pull/1`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        found: true,
        status: {
          isConflicted: true,
          mergeableStatus: 'CONFLICTING',
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isBranchOutOfDate: true,
          missingRequiredCheckNames: ['build'],
        },
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('posts a comment through the comment operation api', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.createCommentByUrl.mockResolvedValue({
      id: 1,
      author: 'HiromiShikata',
      body: 'Thanks, this resolves the parity gap.',
      createdAt: new Date('2026-06-18T03:21:00.000Z'),
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      isRepositoryConfigured: () => true,
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/comment?k=${testToken}`,
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          body: 'Thanks, this resolves the parity gap.',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'Thanks, this resolves the parity gap.',
      );
      expect(
        issueRepository.getIssueOrPullRequestComments,
      ).not.toHaveBeenCalled();
      expect(JSON.parse(response.body)).toEqual({
        ok: true,
        comment: {
          id: 1,
          author: 'HiromiShikata',
          body: 'Thanks, this resolves the parity gap.',
          createdAt: '2026-06-18T03:21:00.000Z',
        },
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs an operation api and records the done exclusion', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      itemId: 'PVTI_loaded',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          itemId: 'PVTI_op',
          url: 'https://github.com/o/r/pull/1',
          isPr: true,
        },
      ],
      project: buildProject(),
      cacheUsed: false,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Test PR',
      state: 'open',
      merged: false,
      isDraft: false,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      headRefName: 'feature',
      baseRefName: 'main',
      author: 'other-user',
      files: [],
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/review?k=${testToken}`,
        {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_op',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(issueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(readDoneProjectItemIds(dataDir, 'acme', 'prs')).toContain(
        'PVTI_op',
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('merges the pull request and returns 200 when approvePullRequest returns HTTP 422', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      itemId: 'PVTI_loaded',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          itemId: 'PVTI_op',
          url: 'https://github.com/o/r/pull/1',
          isPr: true,
        },
      ],
      project: buildProject(),
      cacheUsed: false,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue(null);
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    issueRepository.approvePullRequest.mockRejectedValue(
      new Error(
        'Failed to approve PR https://github.com/o/r/pull/1: HTTP 422 Review Can not approve your own pull request',
      ),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/review?k=${testToken}`,
        {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_op',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 502 with the underlying error message when an operation rejects', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      itemId: 'PVTI_loaded',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          itemId: 'PVTI_op',
          url: 'https://github.com/o/r/pull/1',
          isPr: true,
        },
      ],
      project: buildProject(),
      cacheUsed: false,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Test PR',
      state: 'open',
      merged: false,
      isDraft: false,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      headRefName: 'feature',
      baseRefName: 'main',
      author: 'other-user',
      files: [],
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    issueRepository.mergePullRequest.mockRejectedValue(
      new Error('Failed to merge PR https://github.com/o/r/pull/1: HTTP 405'),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/review?k=${testToken}`,
        {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_op',
        },
      );
      expect(response.statusCode).toBe(502);
      expect(JSON.parse(response.body)).toEqual({
        error: 'Failed to merge PR https://github.com/o/r/pull/1: HTTP 405',
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('calls consoleErrorReporter with error and request path when an operation rejects', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      itemId: 'PVTI_loaded',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          itemId: 'PVTI_op',
          url: 'https://github.com/o/r/pull/1',
          isPr: true,
        },
      ],
      project: buildProject(),
      cacheUsed: false,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Test PR',
      state: 'open',
      merged: false,
      isDraft: false,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      headRefName: 'feature',
      baseRefName: 'main',
      author: 'other-user',
      files: [],
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    const operationError = new Error(
      'Failed to merge PR https://github.com/o/r/pull/1: HTTP 405',
    );
    issueRepository.mergePullRequest.mockRejectedValue(operationError);
    const reportedErrors: {
      error: unknown;
      requestPath: string;
      requestBody: Record<string, unknown> | undefined;
    }[] = [];
    const consoleErrorReporter = jest.fn(
      async (
        error: unknown,
        requestPath: string,
        requestBody?: Record<string, unknown>,
      ) => {
        reportedErrors.push({ error, requestPath, requestBody });
      },
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      consoleErrorReporter,
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/review?k=${testToken}`,
        {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_op',
        },
      );
      expect(response.statusCode).toBe(502);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(consoleErrorReporter).toHaveBeenCalledTimes(1);
      expect(reportedErrors[0].error).toBe(operationError);
      expect(reportedErrors[0].requestPath).toBe('/api/review');
      expect(reportedErrors[0].requestBody).toMatchObject({
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_op',
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 502 with the error message and calls consoleErrorReporter when /api/createworkflowissue fails with a plain Error', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const operationError = new Error('Failed to create issue in o/r: HTTP 500');
    issueRepository.createNewIssue.mockRejectedValue(operationError);
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      isRepositoryConfigured: () => true,
      consoleErrorReporter,
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/createworkflowissue?k=${testToken}`,
        { nameWithOwner: 'o/r', title: 'New workflow issue' },
      );
      expect(response.statusCode).toBe(502);
      expect(JSON.parse(response.body)).toEqual({
        error: operationError.message,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(consoleErrorReporter).toHaveBeenCalledTimes(1);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('logs slow console operations with their path, elapsed time, and status', async () => {
    const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.createNewIssue.mockImplementation(async () => {
      dateNowSpy.mockReturnValue(7001);
      return 42;
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      isRepositoryConfigured: () => true,
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/createworkflowissue?k=${testToken}`,
        { nameWithOwner: 'o/r', title: 'New workflow issue' },
      );
      expect(response.statusCode).toBe(200);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\S+Z console operation slow: path=\/api\/createworkflowissue elapsedMs=6001 status=200$/,
        ),
      );
    } finally {
      consoleWarnSpy.mockRestore();
      dateNowSpy.mockRestore();
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('queues workflow issue creation without reporting a GraphQL rate limit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const operationError = new GraphqlRateLimitError(
      'GraphQL quota exhausted while creating the issue',
    );
    issueRepository.createNewIssue.mockRejectedValue(operationError);
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: tmpDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      isRepositoryConfigured: () => true,
      consoleErrorReporter,
      port: 0,
    });
    try {
      const body = { nameWithOwner: 'o/r', title: 'New workflow issue' };
      const response = await request(
        server,
        'POST',
        `/api/createworkflowissue?k=${testToken}`,
        body,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true, queued: true });
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(tmpDir, 'pressed-operation-queue.json'),
            'utf8',
          ),
        ),
      ).toEqual([
        expect.objectContaining({
          args: [
            expect.objectContaining({
              requestPath: '/api/createworkflowissue',
              body,
            }),
          ],
        }),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(consoleErrorReporter).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('queues workflow issue creation without reporting a GitHub rate limit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const rateLimitResetAt = '2026-01-01T01:00:00.000Z';
    const rateLimitError = new GitHubRateLimitError(
      'Failed to create issue in o/r: HTTP 403 GitHub rate limit exceeded',
      rateLimitResetAt,
    );
    issueRepository.createNewIssue.mockRejectedValue(rateLimitError);
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: tmpDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      isRepositoryConfigured: () => true,
      consoleErrorReporter,
      port: 0,
    });
    try {
      const body = { nameWithOwner: 'o/r', title: 'New workflow issue' };
      const response = await request(
        server,
        'POST',
        `/api/createworkflowissue?k=${testToken}`,
        body,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true, queued: true });
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(tmpDir, 'pressed-operation-queue.json'),
            'utf8',
          ),
        ),
      ).toEqual([
        expect.objectContaining({
          rateLimitResetAt,
          args: [
            expect.objectContaining({
              requestPath: '/api/createworkflowissue',
              body,
            }),
          ],
        }),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(consoleErrorReporter).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 502 with the error message and calls consoleErrorReporter when a dispatched operation rejects with a plain Error', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      itemId: 'PVTI_loaded',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          itemId: 'PVTI_op',
          url: 'https://github.com/o/r/pull/1',
          isPr: true,
        },
      ],
      project: buildProject(),
      cacheUsed: false,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Test PR',
      state: 'open',
      merged: false,
      isDraft: false,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      headRefName: 'feature',
      baseRefName: 'main',
      author: 'other-user',
      files: [],
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    const operationError = new Error(
      'Failed to merge PR https://github.com/o/r/pull/1: HTTP 405',
    );
    issueRepository.mergePullRequest.mockRejectedValue(operationError);
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      consoleErrorReporter,
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/review?k=${testToken}`,
        {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_op',
        },
      );
      expect(response.statusCode).toBe(502);
      expect(JSON.parse(response.body)).toEqual({
        error: operationError.message,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(consoleErrorReporter).toHaveBeenCalledTimes(1);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('queues a review without reporting a GraphQL rate limit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      itemId: 'PVTI_loaded',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          itemId: 'PVTI_op',
          url: 'https://github.com/o/r/pull/1',
          isPr: true,
        },
      ],
      project: buildProject(),
      cacheUsed: false,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Test PR',
      state: 'open',
      merged: false,
      isDraft: false,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      headRefName: 'feature',
      baseRefName: 'main',
      author: 'other-user',
      files: [],
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    const operationError = new GraphqlRateLimitError(
      'GraphQL quota exhausted while merging the pull request',
    );
    issueRepository.mergePullRequest.mockRejectedValue(operationError);
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: tmpDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      consoleErrorReporter,
      port: 0,
    });
    try {
      const body = {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_op',
      };
      const response = await request(
        server,
        'POST',
        `/api/review?k=${testToken}`,
        body,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true, queued: true });
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(tmpDir, 'pressed-operation-queue.json'),
            'utf8',
          ),
        ),
      ).toEqual([
        expect.objectContaining({
          args: [expect.objectContaining({ requestPath: '/api/review', body })],
        }),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(consoleErrorReporter).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('queues a review without reporting a GitHub rate limit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      itemId: 'PVTI_loaded',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          itemId: 'PVTI_op',
          url: 'https://github.com/o/r/pull/1',
          isPr: true,
        },
      ],
      project: buildProject(),
      cacheUsed: false,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Test PR',
      state: 'open',
      merged: false,
      isDraft: false,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      headRefName: 'feature',
      baseRefName: 'main',
      author: 'other-user',
      files: [],
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    const rateLimitResetAt = '2026-01-01T01:00:00.000Z';
    const rateLimitError = new GitHubRateLimitError(
      'Failed to merge PR https://github.com/o/r/pull/1: HTTP 403 GitHub rate limit exceeded',
      rateLimitResetAt,
    );
    issueRepository.mergePullRequest.mockRejectedValue(rateLimitError);
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: tmpDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      consoleErrorReporter,
      port: 0,
    });
    try {
      const body = {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_op',
      };
      const response = await request(
        server,
        'POST',
        `/api/review?k=${testToken}`,
        body,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true, queued: true });
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(tmpDir, 'pressed-operation-queue.json'),
            'utf8',
          ),
        ),
      ).toEqual([
        expect.objectContaining({
          rateLimitResetAt,
          args: [expect.objectContaining({ requestPath: '/api/review', body })],
        }),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(consoleErrorReporter).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects an operation api with a malformed json body', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('server is not listening on a TCP port');
      }
      const malformed = await new Promise<{ statusCode: number }>(
        (resolve, reject) => {
          const payload = '{ not json';
          const httpRequest = http.request(
            {
              host: '127.0.0.1',
              port: address.port,
              path: `/api/review?k=${testToken}`,
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              },
            },
            (response) => {
              response.on('data', () => undefined);
              response.on('end', () =>
                resolve({ statusCode: response.statusCode ?? 0 }),
              );
            },
          );
          httpRequest.on('error', reject);
          httpRequest.write(payload);
          httpRequest.end();
        },
      );
      expect(malformed.statusCode).toBe(400);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 404 for a read api when no repository is injected', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/itembody?k=${testToken}&url=https://github.com/o/r/issues/1`,
      );
      expect(response.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('routes POST /api/addstory to handleStoryAdd and calls updateStoryList', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const updateStoryList = jest.fn().mockResolvedValue([]);
    const projectWithStory: Project = {
      ...mock<Project>(),
      id: 'PVT_1',
      url: 'https://github.com/orgs/acme-labs/projects/1',
      status: {
        name: 'Status',
        fieldId: 'statusField',
        statuses: [
          {
            id: 'status_aw',
            name: 'Awaiting workspace',
            color: 'GRAY',
            description: '',
          },
        ],
      },
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_blue',
            name: 'Existing story',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    };
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: projectWithStory } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProjectRepository: () => ({
        updateStoryList,
        getProject: jest.fn().mockResolvedValue(projectWithStory),
      }),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/addstory?k=${testToken}`,
        { pjcode: 'acme', storyName: 'My new story' },
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true, stories: [] });
      expect(updateStoryList).toHaveBeenCalledWith(projectWithStory, [
        {
          id: 'opt_blue',
          name: 'Existing story',
          color: 'BLUE',
          description: '',
        },
        { id: null, name: 'My new story', color: 'RED', description: '' },
      ]);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('routes POST /api/reorderstory to handleReorderStory and calls resolveProjectRepository.updateStoryList', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const updateStoryList = jest.fn().mockResolvedValue([]);
    const projectWithTwoStories: Project = {
      ...mock<Project>(),
      id: 'PVT_1',
      url: 'https://github.com/orgs/acme-labs/projects/1',
      status: {
        name: 'Status',
        fieldId: 'statusField',
        statuses: [
          {
            id: 'status_aw',
            name: 'Awaiting workspace',
            color: 'GRAY',
            description: '',
          },
        ],
      },
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_first',
            name: 'First story',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'opt_second',
            name: 'Second story',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    };
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: projectWithTwoStories } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProjectRepository: () => ({
        updateStoryList,
        getProject: jest.fn().mockResolvedValue(projectWithTwoStories),
      }),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/reorderstory?k=${testToken}`,
        { pjcode: 'acme', storyOptionId: 'opt_first', direction: 'down' },
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        ok: true,
        stories: [
          {
            id: 'opt_second',
            name: 'Second story',
            color: 'GREEN',
            description: '',
          },
          {
            id: 'opt_first',
            name: 'First story',
            color: 'BLUE',
            description: '',
          },
        ],
      });
      expect(updateStoryList).toHaveBeenCalledWith(projectWithTwoStories, [
        {
          id: 'opt_second',
          name: 'Second story',
          color: 'GREEN',
          description: '',
        },
        {
          id: 'opt_first',
          name: 'First story',
          color: 'BLUE',
          description: '',
        },
      ]);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 503 without writing when reorderstory arrives during server drain', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    let writeCount = 0;
    const updateStoryList = async (): Promise<never[]> => {
      writeCount += 1;
      return Promise.resolve([]);
    };
    const projectWithStory: Project = {
      ...mock<Project>(),
      id: 'PVT_1',
      url: 'https://github.com/orgs/acme-labs/projects/1',
      status: {
        name: 'Status',
        fieldId: 'statusField',
        statuses: [],
      },
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_first',
            name: 'First story',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    };
    const options: Parameters<typeof startWebServer>[0] = {
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: projectWithStory } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProjectRepository: () => ({
        updateStoryList,
        getProject: jest.fn().mockResolvedValue(projectWithStory),
      }),
      port: 0,
    };
    const server = await startWebServer(options);
    try {
      await drainWebServer(server, { timeoutMs: 1000 });
      const payload = JSON.stringify({
        pjcode: 'acme',
        storyOptionId: 'opt_first',
        direction: 'down',
      });
      const request = new http.IncomingMessage(new net.Socket());
      request.method = 'POST';
      request.url = `/api/reorderstory?k=${testToken}`;
      request.headers = {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      };
      Object.defineProperty(request, 'socket', {
        value: { remoteAddress: '203.0.113.10' },
      });
      request.push(payload);
      request.push(null);
      const response = mock<http.ServerResponse>();
      await handleWebRequest(options, request, response, false);
      expect(response.writeHead.mock.calls[0]?.[0]).toBe(503);
      expect(writeCount).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      route: '/api/storycolor',
      body: { storyOptionId: 'opt_first', newColor: 'GREEN' },
    },
    {
      route: '/api/addstory',
      body: { storyName: 'Added story', color: 'BLUE' },
    },
    {
      route: '/api/renamestory',
      body: { storyOptionId: 'opt_first', newName: 'Renamed story' },
    },
    {
      route: '/api/deletestory',
      body: { storyOptionId: 'opt_second' },
    },
    {
      route: '/api/storydescription',
      body: { storyOptionId: 'opt_first', description: 'Description' },
    },
  ])(
    'accepts $route while a reorderstory write is held and runs its write after the reorder write',
    async ({ route, body }) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
      const reorderActionId = `reorder-held-${route.replace('/api/', '')}`;
      const operationActionId = `accepted-during-hold-${route.replace('/api/', '')}`;
      let startReorderWrite: () => void = () => undefined;
      const reorderWriteHasStarted = new Promise<void>((resolve) => {
        startReorderWrite = resolve;
      });
      let releaseReorderWrite: () => void = () => undefined;
      const reorderWriteReleased = new Promise<void>((resolve) => {
        releaseReorderWrite = resolve;
      });
      let finishOperationWrite: () => void = () => undefined;
      const operationWriteFinished = new Promise<void>((resolve) => {
        finishOperationWrite = resolve;
      });
      const writeEvents: string[] = [];
      let writeCount = 0;
      let completedWrites = 0;
      const updateStoryList = jest.fn(async (): Promise<never[]> => {
        const writeIndex = writeCount;
        writeCount += 1;
        writeEvents.push(`start:${writeIndex}`);
        if (writeIndex === 0) {
          startReorderWrite();
          await reorderWriteReleased;
        }
        writeEvents.push(`end:${writeIndex}`);
        completedWrites += 1;
        if (writeIndex === 1) finishOperationWrite();
        return [];
      });
      const projectWithTwoStories: Project = {
        ...mock<Project>(),
        id: 'PVT_1',
        url: 'https://github.com/orgs/acme-labs/projects/1',
        status: {
          name: 'Status',
          fieldId: 'statusField',
          statuses: [],
        },
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [
            {
              id: 'opt_first',
              name: 'First story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_second',
              name: 'Second story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        issueRepository: mock<IssueRepository>(),
        resolveProject: async (pjcode) =>
          pjcode === 'acme' ? { pjcode, project: projectWithTwoStories } : null,
        isPjcodeConfigured: (pjcode) => pjcode === 'acme',
        resolveProjectRepository: () => ({
          updateStoryList,
          getProject: jest.fn().mockResolvedValue(projectWithTwoStories),
        }),
        port: 0,
      });
      try {
        const reorderResponse = await request(
          server,
          'POST',
          `/api/reorderstory?k=${testToken}`,
          {
            pjcode: 'acme',
            storyOptionId: 'opt_first',
            direction: 'down',
            actionId: reorderActionId,
            acceptsInProgress: true,
          },
        );
        expect(reorderResponse.statusCode).toBe(200);
        expect(JSON.parse(reorderResponse.body)).toEqual({
          ok: true,
          state: 'in_progress',
          actionId: reorderActionId,
        });
        await reorderWriteHasStarted;
        const operationResponse = await request(
          server,
          'POST',
          `${route}?k=${testToken}`,
          {
            pjcode: 'acme',
            ...body,
            actionId: operationActionId,
            acceptsInProgress: true,
          },
        );
        expect(operationResponse.statusCode).toBe(200);
        expect(JSON.parse(operationResponse.body)).toEqual({
          ok: true,
          state: 'in_progress',
          actionId: operationActionId,
        });
        expect(completedWrites).toBe(0);
        expect(writeEvents).toEqual(['start:0']);
        releaseReorderWrite();
        await operationWriteFinished;
        expect(writeEvents).toEqual(['start:0', 'end:0', 'start:1', 'end:1']);
      } finally {
        releaseReorderWrite();
        await closeServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('returns 502 with the GitHub error message when reorderstory receives a GraphQL response without data', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const gitHubMessage = 'API rate limit already exceeded for user ID 1.';
    const updateStoryList = jest
      .fn()
      .mockRejectedValue(
        new Error(
          `GitHub GraphQL API returned no data for updateStoryList: ${gitHubMessage}`,
        ),
      );
    const projectWithTwoStories: Project = {
      ...mock<Project>(),
      id: 'PVT_1',
      url: 'https://github.com/orgs/acme-labs/projects/1',
      status: {
        name: 'Status',
        fieldId: 'statusField',
        statuses: [],
      },
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_first',
            name: 'First story',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'opt_second',
            name: 'Second story',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    };
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: projectWithTwoStories } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProjectRepository: () => ({
        updateStoryList,
        getProject: jest.fn().mockResolvedValue(projectWithTwoStories),
      }),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/reorderstory?k=${testToken}`,
        { pjcode: 'acme', storyOptionId: 'opt_first', direction: 'down' },
      );
      expect(response.statusCode).toBe(502);
      expect(JSON.parse(response.body)).toEqual({
        error: `GitHub GraphQL API returned no data for updateStoryList: ${gitHubMessage}`,
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('RED rejects a comment when its repository is not configured', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: buildProject() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      isRepositoryConfigured: () => false,
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/comment?k=${testToken}`,
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          body: 'comment',
        },
      );
      expect(response.statusCode).toBe(403);
      const parsedBody = parseJsonBody(response.body);
      {
        const expect = Object.assign(
          (value: unknown) => ({
            toEqual: (expected: unknown): void => {
              jestExpect(value).toEqual(expected);
            },
          }),
          {
            any: (constructor: unknown): unknown =>
              toUnknown(jestExpect.any(constructor)),
          },
        );
        expect(parsedBody).toEqual({ error: expect.any(String) });
      }
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('resolveFlatInTmuxFilePath', () => {
  const baseDir = path.join(os.tmpdir(), 'in-tmux-data');

  it('resolves a flat .json file under the in-tmux data dir', () => {
    const resolved = resolveFlatInTmuxFilePath(
      baseDir,
      '/in-tmux-by-human/index.v4.json',
    );
    expect(resolved).toBe(path.join(path.resolve(baseDir), 'index.v4.json'));
  });

  it('returns null for paths outside the flat in-tmux prefix', () => {
    expect(resolveFlatInTmuxFilePath(baseDir, '/index.v4.json')).toBeNull();
    expect(
      resolveFlatInTmuxFilePath(baseDir, '/projects/acme/in-tmux-by-human/x'),
    ).toBeNull();
  });

  it('returns null for non-json or nested file names', () => {
    expect(
      resolveFlatInTmuxFilePath(baseDir, '/in-tmux-by-human/index.txt'),
    ).toBeNull();
    expect(
      resolveFlatInTmuxFilePath(baseDir, '/in-tmux-by-human/sub/index.json'),
    ).toBeNull();
    expect(resolveFlatInTmuxFilePath(baseDir, '/in-tmux-by-human/')).toBeNull();
  });

  it('returns null for path traversal attempts', () => {
    expect(
      resolveFlatInTmuxFilePath(baseDir, '/in-tmux-by-human/../secret.json'),
    ).toBeNull();
    expect(
      resolveFlatInTmuxFilePath(baseDir, '/in-tmux-by-human/..%2fsecret.json'),
    ).toBeNull();
  });

  it('resolves an owner call file that sits one directory deep', () => {
    expect(
      resolveFlatInTmuxFilePath(
        baseDir,
        '/in-tmux-by-human/call-to-user/umino/secretary.yaml',
      ),
    ).toBe(
      path.join(
        path.resolve(baseDir),
        'call-to-user',
        'umino',
        'secretary.yaml',
      ),
    );
  });

  it('returns null for a yaml file outside the owner call directory shape', () => {
    expect(
      resolveFlatInTmuxFilePath(baseDir, '/in-tmux-by-human/secretary.yaml'),
    ).toBeNull();
    expect(
      resolveFlatInTmuxFilePath(
        baseDir,
        '/in-tmux-by-human/other-directory/umino/secretary.yaml',
      ),
    ).toBeNull();
    expect(
      resolveFlatInTmuxFilePath(
        baseDir,
        '/in-tmux-by-human/call-to-user/umino/nested/secretary.yaml',
      ),
    ).toBeNull();
    expect(
      resolveFlatInTmuxFilePath(
        baseDir,
        '/in-tmux-by-human/call-to-user/umino/secretary.json',
      ),
    ).toBeNull();
  });
});

describe('resolveDashboardFilePath', () => {
  const baseDir = path.join(os.tmpdir(), 'dashboard-static');

  it('resolves /tdpm.txt under the dashboard dir', () => {
    expect(resolveDashboardFilePath(baseDir, '/tdpm.txt')).toBe(
      path.join(path.resolve(baseDir), 'tdpm.txt'),
    );
  });

  it('returns null for any other path', () => {
    expect(resolveDashboardFilePath(baseDir, '/tdpm.html')).toBeNull();
    expect(resolveDashboardFilePath(baseDir, '/other.txt')).toBeNull();
    expect(resolveDashboardFilePath(baseDir, '/')).toBeNull();
    expect(resolveDashboardFilePath(baseDir, '/sub/tdpm.txt')).toBeNull();
  });
});

describe('webServer flat in-tmux-by-human route integration', () => {
  const testToken = 'integration-test-token-value';

  const requestServer = (
    server: http.Server,
    requestPath: string,
    headers: http.OutgoingHttpHeaders = {},
  ): Promise<{
    statusCode: number;
    body: string;
    cacheControl: string | undefined;
    contentType: string | undefined;
    contentLength: string | undefined;
    transferEncoding: string | undefined;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        { host: '127.0.0.1', port, path: requestPath, headers },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
              cacheControl: response.headers['cache-control'],
              contentType: response.headers['content-type'],
              contentLength: response.headers['content-length'],
              transferEncoding: response.headers['transfer-encoding'],
            });
          });
        },
      );
      httpRequest.on('error', reject);
      httpRequest.end();
    });
  };

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const indexV4Raw =
    '{"version":4,"projects":[{"name":"acme","path":"/in-tmux-by-human/acme.v4.json?k=secret"}]}\n';
  const indexV3Raw = '{"version":3,"projects":["acme"]}\n';

  const startWithFixture = async (): Promise<{
    server: http.Server;
    tmpDir: string;
    inTmuxDataDir: string;
  }> => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const inTmuxDataDir = path.join(tmpDir, 'in-tmux-by-human');
    fs.mkdirSync(inTmuxDataDir, { recursive: true });
    fs.writeFileSync(path.join(inTmuxDataDir, 'index.v4.json'), indexV4Raw);
    fs.writeFileSync(path.join(inTmuxDataDir, 'index.v3.json'), indexV3Raw);
    fs.writeFileSync(path.join(tmpDir, 'secret.json'), '{"secret":true}');
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    return { server, tmpDir, inTmuxDataDir };
  };

  it('serves the flat index.v4.json byte-for-byte with a valid token', async () => {
    const { server, tmpDir } = await startWithFixture();
    try {
      const response = await requestServer(
        server,
        `/in-tmux-by-human/index.v4.json?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(indexV4Raw);
      expect(response.contentType).toContain('application/json');
      expect(response.cacheControl).toBe('no-store');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sends an explicit Content-Length and no chunked encoding for the flat index.v4.json', async () => {
    const { server, tmpDir } = await startWithFixture();
    try {
      const response = await requestServer(
        server,
        `/in-tmux-by-human/index.v4.json?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(response.contentLength).toBe(
        String(Buffer.byteLength(indexV4Raw)),
      );
      expect(response.transferEncoding).toBeUndefined();
      expect(response.body).toBe(indexV4Raw);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects the flat route without a token', async () => {
    const { server, tmpDir } = await startWithFixture();
    try {
      const response = await requestServer(
        server,
        '/in-tmux-by-human/index.v4.json',
      );
      expect(response.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves a v3 file for backward compatibility', async () => {
    const { server, tmpDir } = await startWithFixture();
    try {
      const response = await requestServer(
        server,
        `/in-tmux-by-human/index.v3.json?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(indexV3Raw);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects path traversal attempts with 404 and does not disclose files', async () => {
    const { server, tmpDir } = await startWithFixture();
    try {
      const traversal = await requestServer(
        server,
        `/in-tmux-by-human/../secret.json?k=${testToken}`,
      );
      expect(traversal.statusCode).toBe(404);
      expect(traversal.body).not.toContain('secret');

      const encodedTraversal = await requestServer(
        server,
        `/in-tmux-by-human/..%2fsecret.json?k=${testToken}`,
      );
      expect(encodedTraversal.statusCode).toBe(404);
      expect(encodedTraversal.body).not.toContain('secret');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 404 for a non-existent flat file', async () => {
    const { server, tmpDir } = await startWithFixture();
    try {
      const response = await requestServer(
        server,
        `/in-tmux-by-human/missing.v4.json?k=${testToken}`,
      );
      expect(response.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 404 for the flat route when inTmuxDataDir is null', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await requestServer(
        server,
        `/in-tmux-by-human/index.v4.json?k=${testToken}`,
      );
      expect(response.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer dashboard /tdpm.txt route integration', () => {
  const testToken = 'integration-test-token-value';
  const composedAtMs = Date.parse('2026-11-29T13:17:00Z');

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(composedAtMs);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const requestServer = (
    server: http.Server,
    requestPath: string,
    method = 'GET',
    headers?: Record<string, string>,
  ): Promise<{
    statusCode: number;
    body: string;
    cacheControl: string | undefined;
    contentType: string | undefined;
    contentLength: string | undefined;
    transferEncoding: string | undefined;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        { host: '127.0.0.1', port, path: requestPath, method, headers },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
              cacheControl: response.headers['cache-control'],
              contentType: response.headers['content-type'],
              contentLength: response.headers['content-length'],
              transferEncoding: response.headers['transfer-encoding'],
            });
          });
        },
      );
      httpRequest.on('error', reject);
      httpRequest.end();
    });
  };

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const writeDataFiles = (dataDir: string): void => {
    fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'projects', 'acme.json'),
      JSON.stringify({
        pjcode: 'acme',
        capturedAt: '2026-06-26T00:00:00.000Z',
        todo: 1,
        qc: 2,
        fail: 0,
        pr: 0,
        ws: 4,
        dep: 1,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'projects', 'initech.json'),
      JSON.stringify({
        pjcode: 'initech',
        capturedAt: '2026-06-26T00:00:00.000Z',
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 2,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'machine-status.json'),
      JSON.stringify({
        memPct: 55,
        cpuPct: 62,
        diskPct: 89,
        load: [16, 23, 40],
        cycleMinutes: 14,
        hostname: '202603.example.com',
        capturedAtMs: Date.parse('2026-11-29T13:17:00Z'),
        runqueue: {
          epochSeconds: Date.parse('2026-11-29T13:17:00Z') / 1000 - 1,
          minPerCpu: 0,
          avgPerCpu: 1,
        },
        ioPressureSome60: 1,
        capturedAt: '2026-06-26T00:00:00.000Z',
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'token-status.json'),
      JSON.stringify({
        tokens: [
          {
            name: 'alice',
            fiveHourUtilizationPercent: 10,
            fiveHourResetSeconds: 3600,
            sevenDayUtilizationPercent: 12,
            sevenDayResetSeconds: 432000,
            color: 'G',
            prep: 2,
            hum: 1,
          },
        ],
        capturedAt: '2026-06-26T00:00:00.000Z',
      }),
    );
  };

  const expectedComposed =
    '<tt>13:17&nbsp;&nbsp;&nbsp;M&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;rn&nbsp;ra&nbsp;io</tt><br>\n' +
    '<tt>🟡2603&nbsp;55&nbsp;89&nbsp;&nbsp;-&nbsp;&nbsp;16&nbsp;&nbsp;23&nbsp;&nbsp;40&nbsp;&nbsp;0&nbsp;&nbsp;1&nbsp;&nbsp;1</tt><br>\n' +
    '<tt>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;1&nbsp;&nbsp;2&nbsp;&nbsp;0&nbsp;&nbsp;&nbsp;0&nbsp;&nbsp;6&nbsp;&nbsp;1&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>&nbsp;&nbsp;pj&nbsp;td&nbsp;ao&nbsp;fl&nbsp;&nbsp;pp&nbsp;ws&nbsp;dp&nbsp;🔴&nbsp;🟡&nbsp;1h&nbsp;3h&nbsp;5h</tt><br>\n' +
    '<tt>🟢ac&nbsp;&nbsp;1&nbsp;&nbsp;2&nbsp;&nbsp;0&nbsp;&nbsp;&nbsp;0&nbsp;&nbsp;4&nbsp;&nbsp;1&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>🟢in&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;&nbsp;0&nbsp;&nbsp;2&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt></tt><br>\n' +
    '<tt>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;2&nbsp;1&nbsp;&nbsp;&nbsp;-&nbsp;&nbsp;&nbsp;-</tt><br>\n' +
    '<tt>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;7d&nbsp;&nbsp;&nbsp;reset&nbsp;&nbsp;pp&nbsp;h&nbsp;&nbsp;sa&nbsp;&nbsp;sx</tt><br>\n' +
    '<tt>🟢ce&nbsp;12&nbsp;5d00h00&nbsp;&nbsp;&nbsp;2&nbsp;1&nbsp;&nbsp;&nbsp;-&nbsp;&nbsp;&nbsp;-</tt><br>\n';

  const staticDashboardRaw =
    '<tt>STATIC&nbsp;DASHBOARD</tt><br>\n<tt>pj&nbsp;unr&nbsp;tdo</tt><br>\n';

  const writeStaticDashboard = (staticDir: string): void => {
    fs.writeFileSync(path.join(staticDir, 'tdpm.txt'), staticDashboardRaw);
  };

  const startServer = async (overrides: {
    dashboardDir: string | null;
    dashboardDataDir: string | null;
    previousAccessToken?: PreviousConsoleAccessToken | null;
  }): Promise<{ server: http.Server; tmpDir: string }> => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      previousAccessToken: overrides.previousAccessToken ?? null,
      dashboardDir: overrides.dashboardDir,
      dashboardDataDir: overrides.dashboardDataDir,
      dashboardProjectNames: ['acme', 'initech'],
      port: 0,
    });
    return { server, tmpDir };
  };

  it.each<{
    name: string;
    pathname: string;
    headers: Record<string, string>;
    expectedStatusCode: number;
  }>([
    {
      name: 'current cookie wins over an expired query token on the dashboard',
      pathname: '/tdpm.txt?k=expired-previous-token',
      headers: { cookie: `${CONSOLE_TOKEN_COOKIE}=${testToken}` },
      expectedStatusCode: 200,
    },
    {
      name: 'current cookie wins over expired query and header tokens on the dashboard',
      pathname: '/tdpm.txt?k=expired-previous-token',
      headers: {
        cookie: `${CONSOLE_TOKEN_COOKIE}=${testToken}`,
        [CONSOLE_TOKEN_HEADER]: 'expired-previous-token',
      },
      expectedStatusCode: 200,
    },
    {
      name: 'current cookie authorizes an unknown API path despite an expired header token',
      pathname: '/api/nope',
      headers: {
        cookie: `${CONSOLE_TOKEN_COOKIE}=${testToken}`,
        [CONSOLE_TOKEN_HEADER]: 'expired-previous-token',
      },
      expectedStatusCode: 404,
    },
    {
      name: 'an expired previous query token alone is unauthorized on the dashboard',
      pathname: '/tdpm.txt?k=expired-previous-token',
      headers: {},
      expectedStatusCode: 401,
    },
  ])('$name', async ({ pathname, headers, expectedStatusCode }) => {
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: null,
      previousAccessToken: {
        token: 'expired-previous-token',
        expiresAt: new Date('2026-12-24T01:02:03.456Z'),
      },
    });
    try {
      const response = await requestServer(server, pathname, 'GET', headers);
      expect(response.statusCode).toBe(expectedStatusCode);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('composes /tdpm.txt from the data files when dashboardDataDir is set and every file is present', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-data-'));
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeDataFiles(dataDir);
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: dataDir,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(expectedComposed);
      expect(response.contentType).toBe('text/html; charset=utf-8');
      expect(response.contentLength).toBe(
        String(Buffer.byteLength(expectedComposed)),
      );
      expect(response.transferEncoding).toBeUndefined();
      expect(response.cacheControl).toBe('no-store');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('composes /tdpm.txt live when some but not all configured projects have a data file', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-data-'));
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'projects', 'acme.json'),
      JSON.stringify({
        pjcode: 'acme',
        capturedAt: '2026-06-26T00:00:00.000Z',
        todo: 1,
        qc: 2,
        fail: 0,
        pr: 0,
        ws: 4,
        dep: 1,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'machine-status.json'),
      JSON.stringify({
        memPct: 55,
        cpuPct: 62,
        diskPct: 89,
        load: [16, 23, 40],
        cycleMinutes: 14,
        hostname: '202603.example.com',
        capturedAtMs: Date.parse('2026-11-29T13:17:00Z'),
        runqueue: {
          epochSeconds: Date.parse('2026-11-29T13:17:00Z') / 1000 - 1,
          minPerCpu: 0,
          avgPerCpu: 1,
        },
        ioPressureSome60: 1,
        capturedAt: '2026-06-26T00:00:00.000Z',
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'token-status.json'),
      JSON.stringify({
        tokens: [
          {
            name: 'alice',
            fiveHourUtilizationPercent: 10,
            fiveHourResetSeconds: 3600,
            sevenDayUtilizationPercent: 12,
            sevenDayResetSeconds: 432000,
            color: 'G',
            prep: 2,
            hum: 1,
          },
        ],
        capturedAt: '2026-06-26T00:00:00.000Z',
      }),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: dataDir,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toBe(staticDashboardRaw);
      const presentProjectRowLine =
        '<tt>' +
        formatProjectRowLine({
          code: toDashboardDisplayLabel('acme'),
          row: {
            todo: 1,
            qc: 2,
            fail: 0,
            pr: 0,
            ws: 4,
            dep: 1,
            blocker: 0,
            humanPendingRed: 0,
            humanPendingYellow: 0,
            consoleTodoByHumanCount: 0,
            consoleAwaitingOwnerCount: 0,
          },
          closeEventCounts: { h1: 0, h3: 0, h5: 0 },
        }).replace(/ /g, '&nbsp;') +
        '</tt><br>';
      const absentProjectRowLine =
        '<tt>' +
        formatProjectRowLine({
          code: toDashboardDisplayLabel('initech'),
          row: null,
          closeEventCounts: { h1: 0, h3: 0, h5: 0 },
        }).replace(/ /g, '&nbsp;') +
        '</tt><br>';
      expect(response.body).toContain(presentProjectRowLine);
      expect(response.body).toContain(absentProjectRowLine);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('composes /tdpm.txt live when every project file is present but machine-status.json is absent', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-data-'));
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'projects', 'acme.json'),
      JSON.stringify({
        pjcode: 'acme',
        capturedAt: '2026-06-26T00:00:00.000Z',
        todo: 1,
        qc: 2,
        fail: 0,
        pr: 0,
        ws: 4,
        dep: 1,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'projects', 'initech.json'),
      JSON.stringify({
        pjcode: 'initech',
        capturedAt: '2026-06-26T00:00:00.000Z',
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 2,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'token-status.json'),
      JSON.stringify({
        tokens: [
          {
            name: 'alice',
            fiveHourUtilizationPercent: 10,
            fiveHourResetSeconds: 3600,
            sevenDayUtilizationPercent: 12,
            sevenDayResetSeconds: 432000,
            color: 'G',
            prep: 2,
            hum: 1,
          },
        ],
        capturedAt: '2026-06-26T00:00:00.000Z',
      }),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: dataDir,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toBe(staticDashboardRaw);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('serves the static tdpm.txt unchanged when dashboardDataDir is unset', async () => {
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: null,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(staticDashboardRaw);
      expect(response.contentType).toBe('text/html; charset=utf-8');
      expect(response.contentLength).toBe(
        String(Buffer.byteLength(staticDashboardRaw)),
      );
      expect(response.cacheControl).toBe('no-store');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('falls back to the static tdpm.txt when dashboardDataDir is set but the data files are absent', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-data-'));
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: dataDir,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(staticDashboardRaw);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('falls back to the static tdpm.txt when only some data files are present', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-data-'));
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    fs.writeFileSync(
      path.join(dataDir, 'machine-status.json'),
      JSON.stringify({
        memPct: 55,
        cpuPct: 62,
        diskPct: 89,
        load: [16, 23, 40],
        cycleMinutes: 14,
        hostname: '202603.example.com',
        capturedAtMs: Date.parse('2026-11-29T13:17:00Z'),
        runqueue: {
          epochSeconds: Date.parse('2026-11-29T13:17:00Z') / 1000 - 1,
          minPerCpu: 0,
          avgPerCpu: 1,
        },
        ioPressureSome60: 1,
        capturedAt: '2026-06-26T00:00:00.000Z',
      }),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: dataDir,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(staticDashboardRaw);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('returns 404 for /tdpm.txt when the static file is absent and compose mode is inactive', async () => {
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: null,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('returns 404 for /tdpm.txt when both dashboardDir and dashboardDataDir are null', async () => {
    const { server, tmpDir } = await startServer({
      dashboardDir: null,
      dashboardDataDir: null,
    });
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`);
      expect(response.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a non-GET method on /tdpm.txt with 404', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-data-'));
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeDataFiles(dataDir);
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: dataDir,
    });
    try {
      const response = await requestServer(server, '/tdpm.txt', 'POST');
      expect(response.statusCode).toBe(404);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('returns 401 for GET /tdpm.txt without a token', async () => {
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: null,
    });
    try {
      const response = await requestServer(server, '/tdpm.txt');
      expect(response.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('returns 401 for GET /tdpm.txt with wrong token via query param', async () => {
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: null,
    });
    try {
      const response = await requestServer(server, '/tdpm.txt?k=wrong-token');
      expect(response.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('returns 200 for GET /tdpm.txt with valid token via x-pv-token header', async () => {
    const staticDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-static-'),
    );
    writeStaticDashboard(staticDir);
    const { server, tmpDir } = await startServer({
      dashboardDir: staticDir,
      dashboardDataDir: null,
    });
    try {
      const response = await requestServer(server, '/tdpm.txt', 'GET', {
        [CONSOLE_TOKEN_HEADER]: testToken,
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(staticDashboardRaw);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it.each<{
    name: string;
    requestPath: string;
    headers: Record<string, string>;
  }>([
    {
      name: 'query parameter',
      requestPath: `/tdpm.txt?k=${testToken}`,
      headers: {},
    },
    {
      name: 'header',
      requestPath: '/tdpm.txt',
      headers: { [CONSOLE_TOKEN_HEADER]: testToken },
    },
    {
      name: 'cookie',
      requestPath: '/tdpm.txt',
      headers: {
        Cookie: `${CONSOLE_TOKEN_COOKIE}=${testToken}`,
      },
    },
  ])(
    'returns 200 for GET /tdpm.txt with the current token via $name',
    async ({ requestPath, headers }) => {
      const staticDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'dashboard-static-'),
      );
      writeStaticDashboard(staticDir);
      const { server, tmpDir } = await startServer({
        dashboardDir: staticDir,
        dashboardDataDir: null,
      });
      try {
        const response = await requestServer(
          server,
          requestPath,
          'GET',
          headers,
        );
        expect(response.statusCode).toBe(200);
      } finally {
        await closeServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
        fs.rmSync(staticDir, { recursive: true, force: true });
      }
    },
  );
});

describe('webServer image proxy', () => {
  const testToken = 'image-proxy-token-value';
  const githubToken = 'gh-token-value';
  const allowedUrl = 'https://github.com/user-attachments/assets/abc-123';
  const itemUrl = 'https://github.com/owner-name/repo-name/issues/12';
  const itemUrlParam = `&itemUrl=${encodeURIComponent(itemUrl)}`;

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

  const stubFetcher: ImageFetcher = async () => ({
    status: 200,
    contentType: 'image/png',
    body: pngBytes,
  });

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const requestImage = (
    server: http.Server,
    requestPath: string,
    headers: http.OutgoingHttpHeaders = {},
  ): Promise<{
    statusCode: number;
    contentType: string | undefined;
    contentLength: string | undefined;
    cacheControl: string | undefined;
    etag: string | undefined;
    contentSecurityPolicy: string | string[] | undefined;
    contentTypeOptions: string | string[] | undefined;
    contentDisposition: string | string[] | undefined;
    body: Buffer;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    return new Promise((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port, path: requestPath, method: 'GET', headers },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              contentType: response.headers['content-type'],
              contentLength: response.headers['content-length'],
              cacheControl: response.headers['cache-control'],
              etag: response.headers.etag,
              contentSecurityPolicy:
                response.headers['content-security-policy'],
              contentTypeOptions: response.headers['x-content-type-options'],
              contentDisposition: response.headers['content-disposition'],
              body: Buffer.concat(chunks),
            });
          });
        },
      );
      request.on('error', reject);
      request.end();
    });
  };

  const startProxyServer = (
    fetcher: ImageFetcher | null = stubFetcher,
    token: string | null = githubToken,
  ): Promise<{ server: http.Server; tmpDir: string }> =>
    (async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        resolveGithubToken: token === null ? null : (): string => token,
        imageFetcher: fetcher,
        port: 0,
      });
      return { server, tmpDir };
    })();

  it('returns image bytes for an allow-listed url with a valid token', async () => {
    const { server, tmpDir } = await startProxyServer();
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent('https://raw.githubusercontent.com/acme/repo/main/a.png')}${itemUrlParam}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(response.contentType).toBe('image/png');
      expect(response.contentLength).toBe(String(pngBytes.length));
      expect(response.cacheControl).toBe('private, max-age=300');
      expect(response.contentSecurityPolicy).toBe(
        "default-src 'none'; sandbox",
      );
      expect(response.contentTypeOptions).toBe('nosniff');
      expect(response.contentDisposition).toBe('inline');
      expect(Array.from(response.body)).toEqual(Array.from(pngBytes));
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('marks an immutable asset url as cacheable for a year with a validator', async () => {
    const { server, tmpDir } = await startProxyServer();
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}${itemUrlParam}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(response.cacheControl).toBe(
        'private, max-age=31536000, immutable',
      );
      expect(response.etag).toMatch(/^"[0-9a-f]{40}"$/);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('caches successful bytes across item URLs, emits an ETag, and serves matching validators', async () => {
    let fetchCount = 0;
    const countingFetcher: ImageFetcher = async () => {
      fetchCount += 1;
      return { status: 200, contentType: 'image/png', body: pngBytes };
    };
    const { server, tmpDir } = await startProxyServer(countingFetcher);
    try {
      const first = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1&k=${testToken}`,
      );
      const second = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F2&k=${testToken}`,
      );
      const notModified = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F3&k=${testToken}`,
        { 'If-None-Match': first.etag ?? '' },
      );
      expect(fetchCount).toBe(1);
      expect(first.etag).toMatch(/^"[0-9a-f]+"$/);
      expect(second.etag).toBe(first.etag);
      expect(notModified.statusCode).toBe(304);
      expect(notModified.body).toHaveLength(0);
      expect(notModified.etag).toBe(first.etag);
      expect(notModified.contentSecurityPolicy).toBe(
        "default-src 'none'; sandbox",
      );
      expect(notModified.contentTypeOptions).toBe('nosniff');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['image/svg+xml', '<svg></svg>'],
    ['text/html; charset=utf-8', '<script>alert(1)</script>'],
  ])('rejects %s upstream responses with 415', async (contentType, body) => {
    const fetcher: ImageFetcher = async () => ({
      status: 200,
      contentType,
      body: Buffer.from(body),
    });
    const { server, tmpDir } = await startProxyServer(fetcher);
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}${itemUrlParam}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(415);
      expect(response.contentType).toBe('application/json; charset=utf-8');
      expect(response.contentType).not.toMatch(/^image\//);
      expect(response.body.toString('utf-8')).toContain(
        'unsupported image content type',
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not cache upstream failures', async () => {
    let fetchCount = 0;
    const failingFetcher: ImageFetcher = async () => {
      fetchCount += 1;
      return { status: 503, contentType: null, body: Buffer.alloc(0) };
    };
    const { server, tmpDir } = await startProxyServer(failingFetcher);
    try {
      const requestPath = `/api/img?url=${encodeURIComponent(allowedUrl)}${itemUrlParam}&k=${testToken}`;
      expect((await requestImage(server, requestPath)).statusCode).toBe(502);
      expect((await requestImage(server, requestPath)).statusCode).toBe(502);
      expect(fetchCount).toBe(2);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a non-allow-listed url with 400', async () => {
    const { server, tmpDir } = await startProxyServer();
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent('https://example.com/x.png')}${itemUrlParam}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(400);
      expect(response.body.toString('utf-8')).toContain(
        'not in allowed domain',
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a request without a token with 401', async () => {
    const { server, tmpDir } = await startProxyServer();
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}`,
      );
      expect(response.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a request with an invalid token with 401', async () => {
    const { server, tmpDir } = await startProxyServer();
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}&k=wrong-token`,
      );
      expect(response.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 502 when the github token is not configured', async () => {
    const { server, tmpDir } = await startProxyServer(stubFetcher, null);
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}${itemUrlParam}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(502);
      expect(response.body.toString('utf-8')).toContain(
        'github token is not configured',
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fetches the image with the token resolved for the repository owner of the item', async () => {
    const receivedHeaders: Record<string, string>[] = [];
    const recordingFetcher: ImageFetcher = async (_url, headers) => {
      receivedHeaders.push(headers);
      return { status: 200, contentType: 'image/png', body: pngBytes };
    };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      resolveGithubToken: (repositoryOwner: string): string =>
        repositoryOwner === 'acme' ? 'acme-token' : githubToken,
      imageFetcher: recordingFetcher,
      port: 0,
    });
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}&itemUrl=${encodeURIComponent('https://github.com/acme/repo/issues/7')}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(receivedHeaders).toHaveLength(1);
      expect(receivedHeaders[0]['Authorization']).toBe('token acme-token');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects an image request whose item url is missing with 400', async () => {
    const { server, tmpDir } = await startProxyServer();
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(400);
      expect(response.body.toString('utf-8')).toContain('itemUrl');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 502 when the upstream image fetch fails', async () => {
    const failingFetcher: ImageFetcher = async () => ({
      status: 404,
      contentType: null,
      body: Buffer.alloc(0),
    });
    const { server, tmpDir } = await startProxyServer(failingFetcher);
    try {
      const response = await requestImage(
        server,
        `/api/img?url=${encodeURIComponent(allowedUrl)}${itemUrlParam}&k=${testToken}`,
      );
      expect(response.statusCode).toBe(502);
      expect(response.body.toString('utf-8')).toContain('upstream 404');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer token cookie redirect', () => {
  const testToken = 'integration-test-token-value';

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const requestServer = (
    server: http.Server,
    requestPath: string,
    headers: http.OutgoingHttpHeaders = {},
  ): Promise<{
    statusCode: number;
    body: string;
    location: string | undefined;
    setCookie: string[] | undefined;
    referrerPolicy: string | string[] | undefined;
    cacheControl: string | undefined;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        { host: '127.0.0.1', port, path: requestPath, headers },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
              location: response.headers['location'],
              setCookie: response.headers['set-cookie'],
              referrerPolicy: response.headers['referrer-policy'],
              cacheControl: response.headers['cache-control'],
            });
          });
        },
      );
      httpRequest.on('error', reject);
      httpRequest.end();
    });
  };

  const startWithUiDist = async (): Promise<{
    server: http.Server;
    tmpDir: string;
  }> => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      '<!DOCTYPE html><title>spa</title><div id="root"></div>',
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    return { server, tmpDir };
  };

  const firstSetCookie = (setCookie: string[] | undefined): string => {
    expect(setCookie).toBeDefined();
    expect(setCookie).toHaveLength(1);
    return (setCookie ?? [''])[0];
  };

  it('redirects a per-project app route carrying ?k= to the keyless path and sets an HttpOnly SameSite=Strict cookie', async () => {
    const { server, tmpDir } = await startWithUiDist();
    try {
      const response = await requestServer(
        server,
        `/projects/acme?k=${testToken}`,
      );
      expect(response.statusCode).toBe(302);
      expect(response.location).toBe('/projects/acme');
      expect(response.body).not.toContain(testToken);
      const cookie = firstSetCookie(response.setCookie);
      expect(cookie).toContain(
        `${CONSOLE_TOKEN_COOKIE_PLAIN_HTTP}=${testToken}`,
      );
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Strict');
      expect(cookie).toContain('Path=/');
      expect(response.referrerPolicy).toBe('no-referrer');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sets a token cookie that survives a browser restart by carrying a long Max-Age', async () => {
    const { server, tmpDir } = await startWithUiDist();
    try {
      const response = await requestServer(
        server,
        `/projects/acme?k=${testToken}`,
      );
      const cookie = firstSetCookie(response.setCookie);
      const maxAgeAttribute = /(?:^|;\s*)Max-Age=(\d+)\s*(?:;|$)/i.exec(cookie);
      expect(maxAgeAttribute).not.toBeNull();
      expect(Number((maxAgeAttribute ?? ['', '0'])[1])).toBeGreaterThanOrEqual(
        30 * 24 * 60 * 60,
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('redirects a per-project tab route carrying ?k= and preserves other query parameters', async () => {
    const { server, tmpDir } = await startWithUiDist();
    try {
      const response = await requestServer(
        server,
        `/projects/globex/prs?k=${testToken}&foo=bar`,
      );
      expect(response.statusCode).toBe(302);
      expect(response.location).toBe('/projects/globex/prs?foo=bar');
      const cookie = firstSetCookie(response.setCookie);
      expect(cookie).toContain(
        `${CONSOLE_TOKEN_COOKIE_PLAIN_HTTP}=${testToken}`,
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('redirects the root and index.html routes carrying ?k= to a keyless path', async () => {
    const { server, tmpDir } = await startWithUiDist();
    try {
      const root = await requestServer(server, `/?k=${testToken}`);
      expect(root.statusCode).toBe(302);
      expect(root.location).toBe('/');
      expect(firstSetCookie(root.setCookie)).toContain(
        `${CONSOLE_TOKEN_COOKIE_PLAIN_HTTP}=${testToken}`,
      );

      const indexHtml = await requestServer(
        server,
        `/index.html?k=${testToken}`,
      );
      expect(indexHtml.statusCode).toBe(302);
      expect(indexHtml.location).toBe('/index.html');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves the app route without a token and never leaks a token in the URL', async () => {
    const { server, tmpDir } = await startWithUiDist();
    try {
      const response = await requestServer(server, '/projects/acme');
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('spa');
      expect(response.setCookie).toBeUndefined();
      expect(response.referrerPolicy).toBe('no-referrer');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sets Referrer-Policy: no-referrer on the console HTML responses', async () => {
    const { server, tmpDir } = await startWithUiDist();
    try {
      const root = await requestServer(server, '/');
      expect(root.statusCode).toBe(200);
      expect(root.referrerPolicy).toBe('no-referrer');

      const projectTab = await requestServer(server, '/projects/globex/prs');
      expect(projectTab.statusCode).toBe(200);
      expect(projectTab.referrerPolicy).toBe('no-referrer');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('authenticates a data list request through the cookie without a token in the URL', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const listDir = path.join(dataDir, 'acme', 'prs');
    fs.mkdirSync(listDir, { recursive: true });
    fs.writeFileSync(
      path.join(listDir, 'list.json'),
      JSON.stringify({ pjcode: 'acme', items: [] }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const withCookie = await requestServer(
        server,
        '/projects/acme/prs/list.json',
        { Cookie: `${CONSOLE_TOKEN_COOKIE}=${testToken}` },
      );
      expect(withCookie.statusCode).toBe(200);
      expect(JSON.parse(withCookie.body)).toEqual({
        pjcode: 'acme',
        items: [],
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a data or api request when no token and no cookie are present', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const noToken = await requestServer(server, '/data/situation.json');
      expect(noToken.statusCode).toBe(401);

      const wrongCookie = await requestServer(server, '/api/review', {
        Cookie: `${CONSOLE_TOKEN_COOKIE}=wrong-token`,
      });
      expect(wrongCookie.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer token cookie authentication', () => {
  const testToken = 'cookie-auth-token+with/special=chars';
  const dataRequestPath = '/projects/acme/prs/list.json';

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const requestServer = (
    server: http.Server,
    requestPath: string,
    headers: http.OutgoingHttpHeaders = {},
  ): Promise<{ statusCode: number; body: string }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        { host: '127.0.0.1', port, path: requestPath, headers },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
            });
          });
        },
      );
      httpRequest.on('error', reject);
      httpRequest.end();
    });
  };

  const startWithDataFixture = async (
    consoleErrorReporter?: (
      error: unknown,
      requestPath: string,
    ) => Promise<void>,
  ): Promise<{ server: http.Server; tmpDir: string }> => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const listDir = path.join(dataDir, 'acme', 'prs');
    fs.mkdirSync(listDir, { recursive: true });
    fs.writeFileSync(
      path.join(listDir, 'list.json'),
      JSON.stringify({ pjcode: 'acme', items: [] }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      consoleErrorReporter,
      port: 0,
    });
    return { server, tmpDir };
  };

  it('authenticates well-formed token cookies and rejects absent or wrong ones', async () => {
    const cases = [
      {
        name: 'percent-encoded token value',
        cookie: `${CONSOLE_TOKEN_COOKIE}=${encodeURIComponent(testToken)}`,
        expectedStatus: 200,
      },
      {
        name: 'raw token value without percent-encoding',
        cookie: `${CONSOLE_TOKEN_COOKIE}=${testToken}`,
        expectedStatus: 200,
      },
      {
        name: 'token cookie among other cookies',
        cookie: `other=1; ${CONSOLE_TOKEN_COOKIE}=${encodeURIComponent(testToken)}; a=b`,
        expectedStatus: 200,
      },
      {
        name: 'well-formed but wrong token value',
        cookie: `${CONSOLE_TOKEN_COOKIE}=${encodeURIComponent('wrong-token')}`,
        expectedStatus: 401,
      },
      {
        name: 'empty token cookie value',
        cookie: `${CONSOLE_TOKEN_COOKIE}=`,
        expectedStatus: 401,
      },
      {
        name: 'no token cookie',
        cookie: 'other=1',
        expectedStatus: 401,
      },
    ];
    const { server, tmpDir } = await startWithDataFixture();
    try {
      for (const testCase of cases) {
        const response = await requestServer(server, dataRequestPath, {
          Cookie: testCase.cookie,
        });
        expect({
          name: testCase.name,
          statusCode: response.statusCode,
        }).toEqual({
          name: testCase.name,
          statusCode: testCase.expectedStatus,
        });
        if (testCase.expectedStatus === 200) {
          expect(JSON.parse(response.body)).toEqual({
            pjcode: 'acme',
            items: [],
          });
        }
      }
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('answers a malformed percent-encoded token cookie with the same 401 as a missing cookie without throwing or reporting an error', async () => {
    const consoleErrorReporter = jest.fn(async () => {});
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const { server, tmpDir } = await startWithDataFixture(consoleErrorReporter);
    try {
      const missingCookie = await requestServer(server, dataRequestPath);
      expect(missingCookie.statusCode).toBe(401);

      const malformedCookies = [
        `${CONSOLE_TOKEN_COOKIE}=%E0%A4%A`,
        `${CONSOLE_TOKEN_COOKIE}=%`,
        `${CONSOLE_TOKEN_COOKIE}=%ZZ`,
      ];
      for (const cookie of malformedCookies) {
        const response = await requestServer(server, dataRequestPath, {
          Cookie: cookie,
        });
        expect({ cookie, statusCode: response.statusCode }).toEqual({
          cookie,
          statusCode: missingCookie.statusCode,
        });
        expect({ cookie, body: response.body }).toEqual({
          cookie,
          body: missingCookie.body,
        });
      }
      expect(consoleErrorReporter).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

const toPlainValue = (document: { toJS: () => unknown }): unknown =>
  document.toJS();

describe('webServer owner call file route', () => {
  const testToken = 'owner-call-token-value';
  const sessionName = toTmuxSessionName(
    'https://github.com/OWNER/REPO/issues/1',
  );
  const ownerCall = {
    sessionName,
    calledAt: '2026-08-14T04:22:28Z',
    body: '  the first line of the call body.\n\na later line of the call body.\n',
  };

  const requestServer = (
    server: http.Server,
    requestPath: string,
    method = 'GET',
  ): Promise<{
    statusCode: number;
    body: string;
    contentType: string | undefined;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        { host: '127.0.0.1', port: address.port, path: requestPath, method },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
              contentType: response.headers['content-type'],
            });
          });
        },
      );
      httpRequest.on('error', reject);
      httpRequest.end();
    });
  };

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const startWithOwnerCallFile = async (
    projectCode: string | null,
  ): Promise<{
    server: http.Server;
    tmpDir: string;
    inTmuxDataDir: string;
    requestPath: string;
  }> => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-call-server-'));
    const inTmuxDataDir = path.join(tmpDir, 'in-tmux-by-human');
    fs.mkdirSync(inTmuxDataDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'secret.yaml'), 'secret: true\n');
    ownerCallFileAppend({ dataDir: inTmuxDataDir, projectCode, ownerCall });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    return {
      server,
      tmpDir,
      inTmuxDataDir,
      requestPath: `/in-tmux-by-human/${ownerCallFileRelativePath(
        projectCode,
        sessionName,
      )}`,
    };
  };

  it('requires a token for the owner call file path', () => {
    expect(
      requiresToken(
        `/in-tmux-by-human/${ownerCallFileRelativePath('umino', sessionName)}`,
      ),
    ).toBe(true);
  });

  it('recognizes only the owner call file path as deletable', () => {
    expect(
      isOwnerCallFileRequestPath(
        `/in-tmux-by-human/${ownerCallFileRelativePath('umino', sessionName)}`,
      ),
    ).toBe(true);
    expect(isOwnerCallFileRequestPath('/in-tmux-by-human/index.v4.json')).toBe(
      false,
    );
    expect(
      isOwnerCallFileRequestPath('/in-tmux-by-human/call-to-user/umino.yaml'),
    ).toBe(false);
  });

  it('resolves the owner call file the append entry point writes, without a hardcoded path', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-call-path-'));
    try {
      ownerCallFileAppend({
        dataDir,
        projectCode: 'umino',
        ownerCall,
      });
      const relativePath = ownerCallFileRelativePath('umino', sessionName);

      const resolved = resolveFlatInTmuxFilePath(
        dataDir,
        `/in-tmux-by-human/${relativePath}`,
      );

      expect(resolved).not.toBeNull();
      expect(fs.readFileSync(String(resolved), 'utf-8')).toBe(
        fs.readFileSync(path.join(dataDir, relativePath), 'utf-8'),
      );
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('serves, then deletes, the file the append entry point wrote', async () => {
    const { server, tmpDir, requestPath } =
      await startWithOwnerCallFile('umino');
    try {
      const fetched = await requestServer(
        server,
        `${requestPath}?k=${testToken}`,
      );
      expect(fetched.statusCode).toBe(200);
      expect(fetched.contentType).toContain('text/yaml');
      const documents = parseAllDocuments(fetched.body);
      expect(documents).toHaveLength(1);
      expect(documents[0].toJS()).toEqual(ownerCall);

      const deleted = await requestServer(
        server,
        `${requestPath}?k=${testToken}`,
        'DELETE',
      );
      expect(deleted.statusCode).toBe(204);

      const refetched = await requestServer(
        server,
        `${requestPath}?k=${testToken}`,
      );
      expect(refetched.statusCode).toBe(404);

      const deletedAgain = await requestServer(
        server,
        `${requestPath}?k=${testToken}`,
        'DELETE',
      );
      expect(deletedAgain.statusCode).toBe(204);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves two appended documents oldest first', async () => {
    const { server, tmpDir, inTmuxDataDir, requestPath } =
      await startWithOwnerCallFile(null);
    try {
      ownerCallFileAppend({
        dataDir: inTmuxDataDir,
        projectCode: null,
        ownerCall: {
          sessionName,
          calledAt: '2026-08-14T05:00:00Z',
          body: 'the newer call\n',
        },
      });

      const fetched = await requestServer(
        server,
        `${requestPath}?k=${testToken}`,
      );
      expect(fetched.statusCode).toBe(200);
      expect(parseAllDocuments(fetched.body).map(toPlainValue)).toEqual([
        ownerCall,
        {
          sessionName,
          calledAt: '2026-08-14T05:00:00Z',
          body: 'the newer call\n',
        },
      ]);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a request that carries no access token', async () => {
    const { server, tmpDir, requestPath } =
      await startWithOwnerCallFile('umino');
    try {
      expect((await requestServer(server, requestPath)).statusCode).toBe(401);
      expect(
        (await requestServer(server, requestPath, 'DELETE')).statusCode,
      ).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a request whose path escapes the data directory and leaves the outside file untouched', async () => {
    const { server, tmpDir } = await startWithOwnerCallFile('umino');
    const escapingPath = '/in-tmux-by-human/call-to-user/../../secret.yaml';
    try {
      const fetched = await requestServer(
        server,
        `${escapingPath}?k=${testToken}`,
      );
      expect(fetched.statusCode).toBe(404);
      expect(fetched.body).not.toContain('secret: true');

      const deleted = await requestServer(
        server,
        `${escapingPath}?k=${testToken}`,
        'DELETE',
      );
      expect(deleted.statusCode).toBe(404);
      expect(fs.existsSync(path.join(tmpDir, 'secret.yaml'))).toBe(true);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses to delete a flat in-tmux json file through the owner call route', async () => {
    const { server, tmpDir, inTmuxDataDir } =
      await startWithOwnerCallFile('umino');
    fs.writeFileSync(
      path.join(inTmuxDataDir, 'index.v4.json'),
      '{"version":4,"projects":[]}\n',
    );
    try {
      const deleted = await requestServer(
        server,
        `/in-tmux-by-human/index.v4.json?k=${testToken}`,
        'DELETE',
      );
      expect(deleted.statusCode).toBe(404);
      expect(fs.existsSync(path.join(inTmuxDataDir, 'index.v4.json'))).toBe(
        true,
      );
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer GET /api/projects', () => {
  const testToken = 'integration-test-token-value';

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const request = (
    server: http.Server,
    method: string,
    requestPath: string,
    body?: unknown,
  ): Promise<{ statusCode: number; body: string }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const port = address.port;
    const payload = body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        {
          host: '127.0.0.1',
          port,
          path: requestPath,
          method,
          headers:
            payload === null
              ? {}
              : {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                },
        },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
            });
          });
        },
      );
      httpRequest.on('error', reject);
      if (payload !== null) {
        httpRequest.write(payload);
      }
      httpRequest.end();
    });
  };

  it('returns the dashboardProjectNames with a valid token', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['alpha', 'beta', 'gamma'],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        pjcodes: ['alpha', 'beta', 'gamma'],
        projectUrls: null,
        fleetTaskCreateUrl: null,
        nameWithOwnerByPjcode: null,
        disabledPjcodes: [],
        workflowStoryEntries: null,
        workflowAgentOptions: null,
        actionableCounts: null,
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns the fleetTaskCreateUrl when configured', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['alpha'],
      fleetTaskCreateUrl: 'https://github.com/myorg/myrepo/issues/new',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        pjcodes: ['alpha'],
        projectUrls: null,
        fleetTaskCreateUrl: 'https://github.com/myorg/myrepo/issues/new',
        nameWithOwnerByPjcode: null,
        disabledPjcodes: [],
        workflowStoryEntries: null,
        workflowAgentOptions: null,
        actionableCounts: null,
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns the projectUrls map when dashboardProjectUrls is configured', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['alpha', 'beta'],
      dashboardProjectUrls: {
        alpha: 'https://github.com/users/owner/projects/1',
        beta: 'https://github.com/orgs/org/projects/2',
      },
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        pjcodes: ['alpha', 'beta'],
        projectUrls: {
          alpha: 'https://github.com/users/owner/projects/1',
          beta: 'https://github.com/orgs/org/projects/2',
        },
        fleetTaskCreateUrl: null,
        nameWithOwnerByPjcode: null,
        disabledPjcodes: [],
        workflowStoryEntries: null,
        workflowAgentOptions: null,
        actionableCounts: null,
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns nameWithOwnerByPjcode populated from stories list.json when consoleDataOutputDir is set', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const storiesDir = path.join(dataDir, 'alpha', 'stories');
    fs.mkdirSync(storiesDir, { recursive: true });
    fs.writeFileSync(
      path.join(storiesDir, 'list.json'),
      JSON.stringify({
        pjcode: 'alpha',
        generatedAt: '2026-01-01T00:00:00Z',
        stories: [],
        storyOrder: [],
        storyColors: {},
        defaultNameWithOwner: 'HiromiShikata/test-operation-repo',
      }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['alpha', 'beta'],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        pjcodes: ['alpha', 'beta'],
        projectUrls: null,
        fleetTaskCreateUrl: null,
        nameWithOwnerByPjcode: {
          alpha: 'HiromiShikata/test-operation-repo',
        },
        disabledPjcodes: [],
        workflowStoryEntries: null,
        workflowAgentOptions: null,
        actionableCounts: null,
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('workflow-owning project story and agent options', () => {
    const buildWorkflowOwningProject = (): Project => ({
      ...mock<Project>(),
      id: 'PVT_workflow_owner',
      story: {
        name: 'Story',
        fieldId: 'workflowStoryField',
        databaseId: 2,
        stories: [
          {
            id: 'opt_fleet_task',
            name: 'Fleet task',
            color: 'GREEN',
            description: 'Fleet task story description',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
      agent: {
        name: 'Agent',
        fieldId: 'workflowAgentField',
        options: [
          {
            id: 'agent_opt_developer',
            name: 'developer',
            color: 'BLUE',
            description: '',
          },
        ],
      },
    });

    const writeDefaultNameWithOwner = (
      dataDir: string,
      pjcode: string,
      defaultNameWithOwner: string,
    ): void => {
      const storiesDir = path.join(dataDir, pjcode, 'stories');
      fs.mkdirSync(storiesDir, { recursive: true });
      fs.writeFileSync(
        path.join(storiesDir, 'list.json'),
        JSON.stringify({
          pjcode,
          generatedAt: '2026-01-01T00:00:00Z',
          stories: [],
          storyOrder: [],
          storyColors: {},
          defaultNameWithOwner,
        }),
      );
    };

    it('returns workflowStoryEntries and workflowAgentOptions resolved from the project owning the configured fleet repository', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
      const dataDir = path.join(tmpDir, 'data');
      writeDefaultNameWithOwner(dataDir, 'fleet', 'fleet-org/fleet-repo');
      const workflowOwningProject = buildWorkflowOwningProject();
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: dataDir,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: ['fleet', 'other'],
        fleetTaskCreateUrl:
          'https://github.com/fleet-org/fleet-repo/issues/new',
        resolveProject: async (pjcode) =>
          pjcode === 'fleet'
            ? { pjcode, project: workflowOwningProject }
            : null,
        isPjcodeConfigured: (pjcode) =>
          pjcode === 'fleet' || pjcode === 'other',
        port: 0,
      });
      try {
        const response = await request(
          server,
          'GET',
          `/api/projects?k=${testToken}`,
        );
        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toEqual({
          pjcodes: ['fleet', 'other'],
          projectUrls: null,
          fleetTaskCreateUrl:
            'https://github.com/fleet-org/fleet-repo/issues/new',
          nameWithOwnerByPjcode: { fleet: 'fleet-org/fleet-repo' },
          disabledPjcodes: [],
          workflowStoryEntries: [
            {
              storyName: 'Fleet task',
              storyOptionId: 'opt_fleet_task',
              color: 'GREEN',
              description: 'Fleet task story description',
              openItemCount: 0,
              storyViewUrl: null,
              items: [],
            },
          ],
          workflowAgentOptions: [
            { id: 'agent_opt_developer', name: 'developer', color: 'BLUE' },
          ],
          actionableCounts: null,
        });
      } finally {
        await closeServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('returns workflowStoryEntries and workflowAgentOptions as null when no configured pjcode owns the fleet repository', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
      const dataDir = path.join(tmpDir, 'data');
      writeDefaultNameWithOwner(dataDir, 'alpha', 'alpha-org/alpha-repo');
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: dataDir,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: ['alpha'],
        fleetTaskCreateUrl:
          'https://github.com/fleet-org/fleet-repo/issues/new',
        resolveProject: async () => null,
        isPjcodeConfigured: () => false,
        port: 0,
      });
      try {
        const response = await request(
          server,
          'GET',
          `/api/projects?k=${testToken}`,
        );
        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toMatchObject({
          workflowStoryEntries: null,
          workflowAgentOptions: null,
        });
      } finally {
        await closeServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('returns workflowStoryEntries and workflowAgentOptions as null when no fleet repository is configured', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
      const dataDir = path.join(tmpDir, 'data');
      writeDefaultNameWithOwner(dataDir, 'fleet', 'fleet-org/fleet-repo');
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: dataDir,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: ['fleet'],
        fleetTaskCreateUrl: null,
        resolveProject: async (pjcode) =>
          pjcode === 'fleet'
            ? { pjcode, project: buildWorkflowOwningProject() }
            : null,
        isPjcodeConfigured: (pjcode) => pjcode === 'fleet',
        port: 0,
      });
      try {
        const response = await request(
          server,
          'GET',
          `/api/projects?k=${testToken}`,
        );
        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toMatchObject({
          workflowStoryEntries: null,
          workflowAgentOptions: null,
        });
      } finally {
        await closeServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  it('falls back to the stored row counts when one project cache makes its row computation throw', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const projectsDir = path.join(dataDir, 'projects');
    const cacheDir = path.join(tmpDir, 'cache-alpha');
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectsDir, 'alpha.json'),
      JSON.stringify({
        pjcode: 'alpha',
        capturedAt: '2026-01-01T00:00:00Z',
        todo: 1,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 5,
        consoleAwaitingOwnerCount: 3,
        assigneeLogin: 'me',
        allIssuesCacheDir: cacheDir,
      }),
    );
    fs.writeFileSync(
      path.join(cacheDir, 'latest.json'),
      JSON.stringify({
        lastFetchedAt: '2026-06-01T00:00:00Z',
        issues: [{ nameWithOwner: 'o/r', isClosed: false, assignees: ['me'] }],
      }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: dataDir,
      dashboardProjectNames: ['alpha'],
      port: 0,
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({
        pjcodes: ['alpha'],
        actionableCounts: {
          todoByHumanCounts: { alpha: 5 },
          awaitingOwnerCounts: { alpha: 3 },
        },
      });
    } finally {
      consoleErrorSpy.mockRestore();
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns actionableCounts computed from a configured pjcode's own dashboard row file", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const projectsDir = path.join(dataDir, 'projects');
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectsDir, 'alpha.json'),
      JSON.stringify({
        pjcode: 'alpha',
        capturedAt: 'x',
        todo: 1,
        qc: 2,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 5,
        consoleAwaitingOwnerCount: 3,
      }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: dataDir,
      dashboardProjectNames: ['alpha'],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({
        actionableCounts: {
          todoByHumanCounts: { alpha: 5 },
          awaitingOwnerCounts: { alpha: 3 },
        },
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns zero actionableCounts for a configured pjcode with no dashboard row file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const dataDir = path.join(tmpDir, 'data');
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: dataDir,
      dashboardProjectNames: ['alpha'],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({
        actionableCounts: {
          todoByHumanCounts: { alpha: 0 },
          awaitingOwnerCounts: { alpha: 0 },
        },
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns actionableCounts as null when dashboardDataDir is not configured', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['alpha'],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({
        actionableCounts: null,
      });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const disabledPjcodesTestCases: {
    name: string;
    configured: boolean;
    pjcodes: string[];
    fileContents: Record<string, string>;
    expectedDisabledPjcodes: string[];
  }[] = [
    {
      name: 'consoleProjectConfigDirectory is not configured (table row 1)',
      configured: false,
      pjcodes: ['acme', 'beta'],
      fileContents: {},
      expectedDisabledPjcodes: [],
    },
    {
      name: 'consoleProjectConfigDirectory is configured with one disabled project (table rows 2 and 3)',
      configured: true,
      pjcodes: ['acme', 'beta', 'sandbox'],
      fileContents: {
        acme: 'disabled: false\n',
        beta: 'disabled: false\n',
        sandbox: 'disabled: true\n',
      },
      expectedDisabledPjcodes: ['sandbox'],
    },
    {
      name: 'consoleProjectConfigDirectory is configured with two disabled projects (table row 4)',
      configured: true,
      pjcodes: ['acme', 'beta', 'sandbox'],
      fileContents: {
        acme: 'disabled: true\n',
        beta: 'disabled: false\n',
        sandbox: 'disabled: true\n',
      },
      expectedDisabledPjcodes: ['acme', 'sandbox'],
    },
    {
      name: 'consoleProjectConfigDirectory is configured but no document exists on disk for either project (table row 5)',
      configured: true,
      pjcodes: ['acme', 'beta'],
      fileContents: {},
      expectedDisabledPjcodes: [],
    },
    {
      name: 'the disabled key is omitted from the document (completion criterion 2)',
      configured: true,
      pjcodes: ['acme'],
      fileContents: { acme: 'someOtherKey: value\n' },
      expectedDisabledPjcodes: [],
    },
  ];

  it.each(disabledPjcodesTestCases)(
    'returns disabledPjcodes=$expectedDisabledPjcodes when $name',
    async ({ configured, pjcodes, fileContents, expectedDisabledPjcodes }) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
      let configDir: string | null = null;
      if (configured) {
        configDir = path.join(tmpDir, 'project-config');
        fs.mkdirSync(configDir, { recursive: true });
        for (const [pjcode, content] of Object.entries(fileContents)) {
          fs.writeFileSync(
            path.join(configDir, `${pjcode}.config.yaml`),
            content,
          );
        }
      }
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: pjcodes,
        dashboardProjectConfigDirectory: configDir,
        port: 0,
      });
      try {
        const response = await request(
          server,
          'GET',
          `/api/projects?k=${testToken}`,
        );
        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toMatchObject({
          disabledPjcodes: expectedDisabledPjcodes,
        });
      } finally {
        await closeServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('treats a scheduling-configuration document that fails to parse as not disabled, with no error (completion criterion 6)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const configDir = path.join(tmpDir, 'project-config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'acme.config.yaml'), 'foo: [1, 2,\n');
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['acme'],
      dashboardProjectConfigDirectory: configDir,
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({ disabledPjcodes: [] });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 401 without a valid token', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['alpha'],
      port: 0,
    });
    try {
      const response = await request(server, 'GET', '/api/projects');
      expect(response.statusCode).toBe(401);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('GET /api/connectivity returns { ok: true } without a GitHub call', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['alpha'],
      port: 0,
    });
    try {
      const response = await request(
        server,
        'GET',
        `/api/connectivity?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true });
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('routes POST /api/timer to start a project timer and writes timer.json', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: tmpDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: mock<Project>() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/timer?k=${testToken}`,
        { pjcode: 'acme', durationSeconds: 1800 },
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true });
      const timerPath = path.join(tmpDir, 'acme', 'timer.json');
      expect(fs.existsSync(timerPath)).toBe(true);
      const written = readProjectTimer(tmpDir, 'acme');
      expect(written).not.toBeNull();
      expect(written?.durationSeconds).toBe(1800);
      expect(typeof written?.startedAt).toBe('string');
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('routes POST /api/timer with action=stop to delete the timer file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const timerDir = path.join(tmpDir, 'acme');
    fs.mkdirSync(timerDir, { recursive: true });
    fs.writeFileSync(
      path.join(timerDir, 'timer.json'),
      JSON.stringify({
        startedAt: '2026-08-30T10:00:00.000Z',
        durationSeconds: 1800,
      }),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: tmpDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: mock<Project>() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/timer?k=${testToken}`,
        { pjcode: 'acme', action: 'stop' },
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true });
      expect(fs.existsSync(path.join(timerDir, 'timer.json'))).toBe(false);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('logs console.warn with validation failure details when operation returns 4xx', async () => {
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: mock<Project>() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/createissue?k=${testToken}`,
        { pjcode: 'acme', storyName: 'my-story', nameWithOwner: 'org/repo' },
      );
      expect(response.statusCode).toBe(400);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      const warnMsg = String(consoleWarnSpy.mock.calls[0]?.[0]);
      expect(warnMsg).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z console operation validation failure: path=\/api\/createissue status=400 error=title is required$/,
      );
    } finally {
      consoleWarnSpy.mockRestore();
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('logs received and outcome receipt lines with the actionId, route and status for an action request', async () => {
    const consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => {});
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: mock<Project>() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/createissue?k=${testToken}`,
        {
          actionId: 'receipt-action-1',
          pjcode: 'acme',
          storyName: 'my-story',
          nameWithOwner: 'org/repo',
        },
      );
      expect(response.statusCode).toBe(400);
      const receiptLines = consoleLogSpy.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.startsWith('[console-action-receipt] '));
      expect(receiptLines).toHaveLength(2);
      expect(
        JSON.parse(receiptLines[0].slice('[console-action-receipt] '.length)),
      ).toMatchObject({
        actionId: 'receipt-action-1',
        route: '/api/createissue',
        outcome: 'received',
        statusCode: null,
      });
      expect(
        JSON.parse(receiptLines[1].slice('[console-action-receipt] '.length)),
      ).toMatchObject({
        actionId: 'receipt-action-1',
        route: '/api/createissue',
        outcome: 'responded',
        statusCode: 400,
      });
    } finally {
      consoleLogSpy.mockRestore();
      consoleWarnSpy.mockRestore();
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer client disconnect handling', () => {
  const testToken = 'client-disconnect-test-token';

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const assertEconnresetLogsAtInfoLevel = async (
    server: http.Server,
  ): Promise<void> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('unexpected server address');
    }
    const { port } = address;
    const consoleSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    try {
      const socket = net.createConnection(port, '127.0.0.1');
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', resolve);
        socket.on('error', reject);
      });
      const rawRequest = [
        `POST /api/createissue?k=${testToken} HTTP/1.1`,
        'Host: 127.0.0.1',
        'Content-Type: application/json',
        'Content-Length: 1000',
        '',
        '{"pjcode"',
      ].join('\r\n');
      socket.write(rawRequest);
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      socket.destroy();
      socket.on('error', () => {});
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      expect(consoleSpy).not.toHaveBeenCalledWith(
        'console request failed',
        expect.anything(),
      );
      expect(consoleInfoSpy).toHaveBeenCalledWith(
        'console request: client disconnected (ECONNRESET)',
        expect.anything(),
      );
    } finally {
      consoleSpy.mockRestore();
      consoleInfoSpy.mockRestore();
    }
  };

  it('does not log "console request failed" when the client disconnects while the request body is being read on a configured endpoint', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));

    const issueRepository = mock<IssueRepository>();
    issueRepository.createNewIssue.mockResolvedValue(42);
    issueRepository.addIssueToProject.mockResolvedValue('PVTI_added');
    issueRepository.get.mockResolvedValue(null);
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue('test-user');

    const projectWithStory: Project = {
      ...mock<Project>(),
      id: 'PVT_1',
      status: {
        name: 'Status',
        fieldId: 'statusField',
        statuses: [],
      },
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_test',
            name: 'Test Story',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    };

    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: projectWithStory } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      port: 0,
    });

    try {
      await assertEconnresetLogsAtInfoLevel(server);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not log "console request failed" when the client disconnects while the request body is being read', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));

    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
      port: 0,
    });

    try {
      await assertEconnresetLogsAtInfoLevel(server);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer aborted error without ECONNRESET code', () => {
  const testToken = 'aborted-no-econnreset-test-token';

  it('does not call consoleErrorReporter when request body read is aborted without ECONNRESET code', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const consoleErrorReporter = jest.fn(async () => {});
    const consoleSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    const server = createWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      consoleErrorReporter,
    });

    try {
      const mockSocket = new net.Socket();
      const mockReq = new http.IncomingMessage(mockSocket);
      mockReq.method = 'POST';
      mockReq.url = `/api/review?k=${testToken}`;

      const mockRes = new http.ServerResponse(mockReq);

      server.emit('request', mockReq, mockRes);

      await new Promise<void>((resolve) => setImmediate(resolve));

      const abortedError = new Error('aborted');
      mockReq.emit('error', abortedError);

      await new Promise<void>((resolve) => setTimeout(resolve, 100));

      expect(consoleErrorReporter).not.toHaveBeenCalled();
      expect(consoleInfoSpy).toHaveBeenCalledWith(
        'console request: client disconnected (aborted)',
        mockReq.url,
      );
    } finally {
      consoleSpy.mockRestore();
      consoleInfoSpy.mockRestore();
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer sendDataResponse gzip compression', () => {
  const testToken = 'gzip-test-token';

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

  const requestRaw = (
    server: http.Server,
    requestPath: string,
    headers: Record<string, string> = {},
  ): Promise<{
    statusCode: number;
    rawBuffer: Buffer;
    contentEncoding: string | undefined;
    contentType: string | undefined;
  }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const { port } = address;
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: requestPath, headers },
        (res) => {
          const chunks: Uint8Array[] = [];
          res.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              rawBuffer: Buffer.concat(chunks),
              contentEncoding: res.headers['content-encoding'],
              contentType: res.headers['content-type'],
            });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  };

  const smallBodyJson = JSON.stringify({
    pjcode: 'acme',
    items: [{ projectItemId: 'PVTI_1' }],
  });

  const setupServer = async (
    bodyJson: string,
  ): Promise<{ server: http.Server; tmpDir: string }> => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-gz-'));
    const dataDir = path.join(tmpDir, 'data');
    const listDir = path.join(dataDir, 'acme', 'prs');
    fs.mkdirSync(listDir, { recursive: true });
    fs.writeFileSync(path.join(listDir, 'list.json'), bodyJson);
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    return { server, tmpDir };
  };

  const dataPath = `/projects/acme/prs/list.json?k=${testToken}`;

  const compressionCases: Array<{
    acceptEncoding: string | undefined;
    expectGzip: boolean;
  }> = [
    { acceptEncoding: 'gzip', expectGzip: true },
    { acceptEncoding: 'gzip, deflate', expectGzip: true },
    { acceptEncoding: 'deflate', expectGzip: false },
    { acceptEncoding: undefined, expectGzip: false },
  ];

  it('compresses with gzip when requested and serves uncompressed otherwise', async () => {
    const { server, tmpDir } = await setupServer(smallBodyJson);
    try {
      for (const { acceptEncoding, expectGzip } of compressionCases) {
        const headers: Record<string, string> = {};
        if (acceptEncoding !== undefined) {
          headers['accept-encoding'] = acceptEncoding;
        }
        const response = await requestRaw(server, dataPath, headers);
        expect(response.statusCode).toBe(200);
        if (expectGzip) {
          expect(response.contentEncoding).toBe('gzip');
          const decompressed = await gunzipAsync(response.rawBuffer);
          expect(decompressed.toString('utf-8')).toBe(smallBodyJson);
        } else {
          expect(response.contentEncoding).toBeUndefined();
          expect(response.rawBuffer.toString('utf-8')).toBe(smallBodyJson);
        }
      }
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('compresses a large body and decompresses to original content', async () => {
    const largeItems = Array.from({ length: 3200 }, (_, i) => ({
      projectItemId: `PVTI_${String(i).padStart(10, '0')}`,
      padding: 'x'.repeat(100),
    }));
    const largeBodyJson = JSON.stringify({ pjcode: 'acme', items: largeItems });
    expect(largeBodyJson.length).toBeGreaterThan(400 * 1024);

    const { server, tmpDir } = await setupServer(largeBodyJson);
    try {
      const response = await requestRaw(server, dataPath, {
        'accept-encoding': 'gzip',
      });
      expect(response.statusCode).toBe(200);
      expect(response.contentEncoding).toBe('gzip');
      expect(response.rawBuffer.length).toBeLessThan(largeBodyJson.length);
      const decompressed = await gunzipAsync(response.rawBuffer);
      expect(decompressed.toString('utf-8')).toBe(largeBodyJson);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('falls back to uncompressed response when gzip compression fails', async () => {
    const consoleSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const zlibMock = jest.requireMock<typeof import('zlib')>('zlib');
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      zlibMock,
      'gzip',
    );
    Object.defineProperty(zlibMock, 'gzip', {
      value: (_buf: zlib.InputType, callback: zlib.CompressCallback): void => {
        callback(new Error('test gzip failure'), Buffer.alloc(0));
      },
      writable: true,
      configurable: true,
    });
    const { server, tmpDir } = await setupServer(smallBodyJson);
    try {
      const response = await requestRaw(server, dataPath, {
        'accept-encoding': 'gzip',
      });
      expect(response.statusCode).toBe(200);
      expect(response.contentEncoding).toBeUndefined();
      expect(response.rawBuffer.toString('utf-8')).toBe(smallBodyJson);
      expect(consoleSpy).toHaveBeenCalledWith(
        'gzip compression failed',
        expect.any(Error),
      );
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(zlibMock, 'gzip', originalDescriptor);
      }
      consoleSpy.mockRestore();
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer HTTPS certificate handling', () => {
  const testToken = 'https-test-token';
  let certificateDirectory: string;
  let privateKey: string;
  let certificate: string;

  beforeAll(() => {
    certificateDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'serve-web-tls-'),
    );
    const keyPath = path.join(certificateDirectory, 'key.pem');
    const certificatePath = path.join(certificateDirectory, 'cert.pem');
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certificatePath,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ]);
    privateKey = fs.readFileSync(keyPath, 'utf8');
    certificate = fs.readFileSync(certificatePath, 'utf8');
  });

  afterAll(() => {
    fs.rmSync(certificateDirectory, { recursive: true, force: true });
  });

  const writeCertificateFiles = (directory: string): void => {
    const certificateDirectory = path.join(directory, 'certificates');
    fs.mkdirSync(certificateDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(certificateDirectory, '127.0.0.1.crt'),
      certificate,
    );
    fs.writeFileSync(
      path.join(certificateDirectory, '127.0.0.1.key'),
      privateKey,
    );
  };

  const requestPlainServer = (
    server: http.Server,
    requestPath: string,
  ): Promise<number> =>
    new Promise((resolve, reject) => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('server is not listening on a TCP port'));
        return;
      }
      const request = http.request(
        { host: '127.0.0.1', port: address.port, path: requestPath },
        (response) => {
          const location = response.headers.location;
          const cookie = response.headers['set-cookie']?.[0];
          if (response.statusCode === 302 && location && cookie) {
            response.resume();
            response.on('end', () => {
              const redirectedRequest = http.request(
                {
                  host: '127.0.0.1',
                  port: address.port,
                  path: location,
                  headers: { Cookie: cookie.split(';', 1)[0] },
                },
                (redirectedResponse) => {
                  redirectedResponse.resume();
                  redirectedResponse.on('end', () =>
                    resolve(redirectedResponse.statusCode ?? 0),
                  );
                },
              );
              redirectedRequest.on('error', reject);
              redirectedRequest.end();
            });
            return;
          }
          response.resume();
          response.on('end', () => resolve(response.statusCode ?? 0));
        },
      );
      request.on('error', reject);
      request.end();
    });

  const waitForEffect = async (effect: () => boolean): Promise<void> => {
    while (!effect())
      await new Promise<void>((resolve) => setImmediate(resolve));
  };

  const waitForCompletedLegoCall = async (
    runLegoCommand: jest.Mock,
    callNumber: number,
  ): Promise<void> => {
    await waitForEffect(() => runLegoCommand.mock.calls.length >= callNumber);
    const result = runLegoCommand.mock.results[callNumber - 1];
    if (result?.type !== 'return') {
      throw new Error(`Lego call ${callNumber} did not return a promise`);
    }
    await Promise.resolve(result.value).catch(() => undefined);
    await Promise.resolve();
    await new Promise<void>((resolve) =>
      jest
        .requireActual<typeof import('timers')>('timers')
        .setImmediate(resolve),
    );
  };

  it('binds the HTTPS server to listenHost', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-host-'),
    );
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const httpsPort = await reserveHttpsPort();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      listenHost: '127.0.0.1',
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand: async () => ({ exitCode: 1, output: '' }),
    });
    try {
      const request = (host: string): Promise<void> =>
        new Promise((resolve, reject) => {
          const client = https.request(
            {
              host,
              port: httpsPort,
              path: `/?k=${testToken}`,
              ca: certificate,
              timeout: 1_000,
            },
            (response) => {
              response.resume();
              response.on('end', resolve);
            },
          );
          client.on('error', reject);
          client.end();
        });

      await expect(request('127.0.0.1')).resolves.toBeUndefined();
      await expect(request('127.0.0.2')).rejects.toBeDefined();
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps the plain HTTP response and cookie unchanged when HTTPS is not configured', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-http-'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await new Promise<http.IncomingMessage>(
        (resolve, reject) => {
          const request = http.request(
            {
              host: '127.0.0.1',
              port: listeningPort(server.address()),
              path: `/?k=${testToken}`,
            },
            resolve,
          );
          request.on('error', reject);
          request.end();
        },
      );
      expect(response.headers['strict-transport-security']).toBeUndefined();
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.headers['x-permitted-cross-domain-policies']).toBe(
        'none',
      );
      expect(response.headers['set-cookie']?.[0]).not.toContain('Secure');
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: 'after a successful lego run',
      legoResult: { exitCode: 0, output: '' },
    },
    {
      name: 'after a failed lego run',
      legoResult: { exitCode: 1, output: 'run failed' },
    },
  ])(
    'hands the acme data directory back to the console user $name',
    async ({ legoResult }) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-chown-'));
      const acmeDataDirectory = path.join(tmpDir, 'acme');
      const runLegoCommand = jest
        .fn()
        .mockResolvedValueOnce(legoResult)
        .mockResolvedValueOnce({ exitCode: 0, output: '' });
      const httpsPort = await reserveHttpsPort();
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        port: 0,
        httpsPort,
        acmeIpAddress: '127.0.0.1',
        acmeDataDirectory,
        runLegoCommand,
      });
      try {
        await waitForCompletedLegoCall(runLegoCommand, 2);
        expect(runLegoCommand).toHaveBeenCalledTimes(2);
        expect(runLegoCommand).toHaveBeenLastCalledWith(
          buildLegoChownDockerArgs({
            acmeDataDirectory,
            hostUserId: process.getuid?.() ?? 0,
            hostGroupId: process.getgid?.() ?? 0,
          }),
        );
      } finally {
        await stopWebServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it.each([
    {
      name: 'the ownership command exits non-zero',
      chownResult: { exitCode: 1, output: 'chown denied' },
      expectedLog: 'chown denied',
    },
    {
      name: 'the ownership command cannot be started',
      chownResult: new Error('docker not found'),
      expectedLog: 'docker not found',
    },
  ])(
    'logs and keeps running when $name',
    async ({ chownResult, expectedLog }) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-chown-'));
      const acmeDataDirectory = path.join(tmpDir, 'acme');
      writeCertificateFiles(acmeDataDirectory);
      const runLegoCommand = jest
        .fn()
        .mockResolvedValueOnce({ exitCode: 0, output: '' })
        .mockImplementationOnce(() => {
          if (chownResult instanceof Error) return Promise.reject(chownResult);
          return Promise.resolve(chownResult);
        });
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const httpsPort = await reserveHttpsPort();
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        port: 0,
        httpsPort,
        acmeIpAddress: '127.0.0.1',
        acmeDataDirectory,
        runLegoCommand,
      });
      try {
        await waitForCompletedLegoCall(runLegoCommand, 2);
        expect(runLegoCommand).toHaveBeenCalledTimes(2);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining(expectedLog),
        );
      } finally {
        consoleErrorSpy.mockRestore();
        await stopWebServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('serves HTTPS with security headers and a Secure token cookie', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-https-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const runLegoCommand = jest
      .fn()
      .mockResolvedValue({ exitCode: 0, output: '' });
    const httpsPort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('HTTPS port probe did not return an address'));
          return;
        }
        probe.close(() => resolve(address.port));
      });
      probe.on('error', reject);
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      await waitForCompletedLegoCall(runLegoCommand, 1);
      const response = await new Promise<http.IncomingMessage>(
        (resolve, reject) => {
          const request = https.request(
            {
              host: '127.0.0.1',
              port: httpsPort,
              path: `/?k=${testToken}`,
              ca: certificate,
            },
            resolve,
          );
          request.on('error', reject);
          request.end();
        },
      );
      expect(response.headers['strict-transport-security']).toBe(
        'max-age=31536000',
      );
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.headers['x-permitted-cross-domain-policies']).toBe(
        'none',
      );
      expect(response.headers['content-security-policy']).toContain(
        "frame-ancestors 'none'",
      );
      expect(response.headers['set-cookie']?.[0]).toContain('Secure');
      expect(runLegoCommand).toHaveBeenCalledWith(
        buildLegoDockerArgs({
          mode: 'renew',
          acmeDataDirectory,
          acmeServerUrl: LETS_ENCRYPT_STAGING_DIRECTORY_URL,
          acmeIpAddress: '127.0.0.1',
          hostUserId: process.getuid?.() ?? 0,
          hostGroupId: process.getgid?.() ?? 0,
        }),
      );
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('schedules renewal with the required interval and renew arguments', async () => {
    jest.useFakeTimers();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-renew-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const runLegoCommand = jest
      .fn()
      .mockResolvedValue({ exitCode: 1, output: 'renewal failed' });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const intervalSpy = jest.spyOn(global, 'setInterval');
    const httpsPort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('HTTPS port probe did not return an address'));
          return;
        }
        probe.close(() => resolve(address.port));
      });
      probe.on('error', reject);
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      await waitForCompletedLegoCall(runLegoCommand, 2);
      expect(intervalSpy).toHaveBeenCalledWith(
        expect.any(Function),
        CERTIFICATE_RENEWAL_INTERVAL_MS,
      );
      jest.advanceTimersByTime(CERTIFICATE_RENEWAL_INTERVAL_MS);
      await Promise.resolve();
      expect(runLegoCommand).toHaveBeenNthCalledWith(
        3,
        expect.arrayContaining(['--renew-days', '3']),
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith('renewal failed');
    } finally {
      await stopWebServer(server);
      consoleErrorSpy.mockRestore();
      intervalSpy.mockRestore();
      jest.useRealTimers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('creates the ACME data directory before running Lego', async () => {
    const tmpDir = path.join(
      os.tmpdir(),
      `console-missing-acme-${Date.now()}-${Math.random()}`,
    );
    const acmeDataDirectory = path.join(tmpDir, 'nested', 'acme');
    const directoryExistsAtCommand = jest.fn(() =>
      fs.existsSync(acmeDataDirectory),
    );
    const runLegoCommand = jest.fn().mockImplementation(() => {
      directoryExistsAtCommand();
      return Promise.resolve({ exitCode: 1, output: '' });
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort: 0,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      await waitForEffect(() => directoryExistsAtCommand.mock.calls.length > 0);
      expect(directoryExistsAtCommand).toHaveBeenCalledWith();
      expect(directoryExistsAtCommand).toHaveReturnedWith(true);
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reloads TLS credentials after successful renewal', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-reload-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const runLegoCommand = jest
      .fn()
      .mockResolvedValue({ exitCode: 0, output: '' });
    const intervalSpy = jest.spyOn(global, 'setInterval');
    const setSecureContextSpy = jest.spyOn(
      tls.Server.prototype,
      'setSecureContext',
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort: 0,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      await waitForCompletedLegoCall(runLegoCommand, 2);
      setSecureContextSpy.mockClear();
      const renewalCallback = intervalSpy.mock.calls[0][0];
      if (typeof renewalCallback !== 'function') {
        throw new Error('renewal callback was not registered');
      }
      renewalCallback();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(setSecureContextSpy).toHaveBeenCalledTimes(1);
      expect(setSecureContextSpy).toHaveBeenCalledWith({
        key: fs.readFileSync(
          path.join(acmeDataDirectory, 'certificates', '127.0.0.1.key'),
        ),
        cert: fs.readFileSync(
          path.join(acmeDataDirectory, 'certificates', '127.0.0.1.crt'),
        ),
        ciphers:
          'ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256',
        minVersion: 'TLSv1.2',
      });
      expect(runLegoCommand).toHaveBeenCalledTimes(4);
      expect(runLegoCommand).toHaveBeenNthCalledWith(
        3,
        expect.arrayContaining(['--renew-days', '3']),
      );
      expect(runLegoCommand).toHaveBeenNthCalledWith(
        4,
        buildLegoChownDockerArgs({
          acmeDataDirectory,
          hostUserId: process.getuid?.() ?? 0,
          hostGroupId: process.getgid?.() ?? 0,
        }),
      );
    } finally {
      await stopWebServer(server);
      setSecureContextSpy.mockRestore();
      intervalSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps HTTP answering after renewal failure', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-http-renew-'),
    );
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const runLegoCommand = jest
      .fn()
      .mockResolvedValue({ exitCode: 1, output: 'renewal failed' });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const intervalSpy = jest.spyOn(global, 'setInterval');
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort: 0,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      await waitForCompletedLegoCall(runLegoCommand, 2);
      const renewalCallback = intervalSpy.mock.calls[0][0];
      if (typeof renewalCallback !== 'function') {
        throw new Error('renewal callback was not registered');
      }
      renewalCallback();
      await Promise.resolve();
      await Promise.resolve();
      const responseStatusCode = await requestPlainServer(
        server,
        `/?k=${testToken}`,
      );
      expect(responseStatusCode).toBe(200);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('renewal failed'),
      );
    } finally {
      await stopWebServer(server);
      consoleErrorSpy.mockRestore();
      intervalSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('unrefs the renewal timer', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-unref-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const intervalSpy = jest.mocked(jest.spyOn(global, 'setInterval'));
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort: 0,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand: jest.fn().mockResolvedValue({ exitCode: 1, output: '' }),
    });
    try {
      const timerResult = intervalSpy.mock.results[0];
      if (timerResult.type !== 'return') {
        throw new Error('renewal timer was not returned');
      }
      const timer = timerResult.value;
      expect(timer.hasRef()).toBe(false);
    } finally {
      await stopWebServer(server);
      intervalSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('starts HTTPS with existing certificates when startup renewal fails', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-startup-failure-'),
    );
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const runLegoCommand = jest
      .fn()
      .mockResolvedValue({ exitCode: 1, output: 'startup failed' });
    const httpsPort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('HTTPS port probe did not return an address'));
          return;
        }
        probe.close(() => resolve(address.port));
      });
      probe.on('error', reject);
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      await waitForCompletedLegoCall(runLegoCommand, 2);
      expect(consoleErrorSpy).toHaveBeenCalledWith('startup failed');
      const httpsResponse = await new Promise<http.IncomingMessage>(
        (resolve, reject) => {
          const request = https.request(
            {
              host: '127.0.0.1',
              port: httpsPort,
              path: `/?k=${testToken}`,
              ca: certificate,
            },
            resolve,
          );
          request.on('error', reject);
          request.end();
        },
      );
      expect(httpsResponse.statusCode).toBe(302);
      expect(httpsResponse.headers['set-cookie']).toBeDefined();
      expect(httpsResponse.headers['set-cookie']?.[0]).toContain('Secure');
      httpsResponse.resume();
    } finally {
      await stopWebServer(server);
      consoleErrorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'obtaining', filesPresent: false, renewArguments: false },
    { name: 'renewing', filesPresent: true, renewArguments: true },
  ])(
    'selects $name arguments at startup based on certificate files',
    async ({ filesPresent, renewArguments }) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-mode-'));
      const acmeDataDirectory = path.join(tmpDir, 'acme');
      if (filesPresent) writeCertificateFiles(acmeDataDirectory);
      const runLegoCommand = jest
        .fn()
        .mockResolvedValue({ exitCode: 1, output: '' });
      const server = await startWebServer({
        accessToken: testToken,
        uiDistDir: path.join(tmpDir, 'ui-dist'),
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        port: 0,
        httpsPort: 0,
        acmeIpAddress: '127.0.0.1',
        acmeDataDirectory,
        runLegoCommand,
      });
      try {
        await waitForCompletedLegoCall(runLegoCommand, 1);
        if (renewArguments) {
          expect(runLegoCommand).toHaveBeenCalledWith(
            expect.arrayContaining(['--renew-days', '3']),
          );
        } else {
          expect(runLegoCommand).toHaveBeenCalledWith(
            expect.not.arrayContaining(['--renew-days']),
          );
        }
      } finally {
        await stopWebServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('starts HTTPS after the first successful renewal tick', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-first-issuance-'),
    );
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const runLegoCommand = jest
      .fn()
      .mockResolvedValueOnce({ exitCode: 1, output: 'startup failed' })
      .mockImplementationOnce(() => {
        writeCertificateFiles(acmeDataDirectory);
        return Promise.resolve({ exitCode: 0, output: '' });
      });
    const intervalSpy = jest.spyOn(global, 'setInterval');
    const httpsPort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('HTTPS port probe did not return an address'));
          return;
        }
        probe.close(() => resolve(address.port));
      });
      probe.on('error', reject);
    });
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      await waitForCompletedLegoCall(runLegoCommand, 2);
      const renewalCallback = intervalSpy.mock.calls[0][0];
      if (typeof renewalCallback !== 'function') {
        throw new Error('renewal callback was not registered');
      }
      renewalCallback();
      await Promise.resolve();
      await Promise.resolve();
      const httpsResponse = await new Promise<http.IncomingMessage>(
        (resolve, reject) => {
          const request = https.request(
            {
              host: '127.0.0.1',
              port: httpsPort,
              path: '/',
              ca: certificate,
            },
            resolve,
          );
          request.on('error', reject);
          request.end();
        },
      );
      expect(httpsResponse.statusCode).toBe(200);
      httpsResponse.resume();
    } finally {
      await stopWebServer(server);
      intervalSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps HTTP working when the HTTPS listener cannot listen', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-listen-failure-'),
    );
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory);
    const occupiedServer = net.createServer();
    await new Promise<void>((resolve, reject) => {
      occupiedServer.listen(0, '127.0.0.1', () => resolve());
      occupiedServer.on('error', reject);
    });
    const occupiedPort = listeningPort(occupiedServer.address());
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort: occupiedPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand: jest.fn().mockResolvedValue({ exitCode: 1, output: '' }),
    });
    try {
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(await requestPlainServer(server, `/?k=${testToken}`)).toBe(200);
    } finally {
      await stopWebServer(server);
      await new Promise<void>((resolve, reject) =>
        occupiedServer.close((error) => (error ? reject(error) : resolve())),
      );
      consoleErrorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps HTTP working when the ACME data directory cannot be created', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-mkdir-failure-'),
    );
    const parentFile = path.join(tmpDir, 'acme-parent');
    fs.writeFileSync(parentFile, 'not a directory');
    const acmeDataDirectory = path.join(parentFile, 'acme');
    const runLegoCommand = jest.fn();
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort: 0,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand,
    });
    try {
      expect(runLegoCommand).not.toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(await requestPlainServer(server, `/?k=${testToken}`)).toBe(200);
    } finally {
      await stopWebServer(server);
      consoleErrorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps HTTP working when certificate files cannot be read', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-read-failure-'),
    );
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    fs.mkdirSync(path.join(acmeDataDirectory, 'certificates'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(acmeDataDirectory, 'certificates', '127.0.0.1.crt'),
      certificate,
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort: 0,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory,
      runLegoCommand: jest.fn().mockResolvedValue({ exitCode: 0, output: '' }),
    });
    try {
      const responseStatusCode = await requestPlainServer(
        server,
        `/?k=${testToken}`,
      );
      expect(responseStatusCode).toBe(200);
      expect(consoleErrorSpy).toHaveBeenCalled();
    } finally {
      await stopWebServer(server);
      consoleErrorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('webServer security headers', () => {
  const securityHeaderToken = 'security-header-test-token';

  const expectedSecurityHeaders = {
    contentSecurityPolicyDirectives: [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data: blob: https://github.com https://*.githubusercontent.com",
      "media-src 'self' blob: https://github.com https://*.githubusercontent.com",
      "font-src 'self' data:",
      "connect-src 'self'",
      "worker-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ],
    xContentTypeOptions: 'nosniff',
    xFrameOptions: 'DENY',
    xPermittedCrossDomainPolicies: 'none',
    permissionsPolicy:
      'camera=(), geolocation=(), microphone=(), payment=(), usb=(), serial=(), accelerometer=(), gyroscope=(), magnetometer=()',
    crossOriginOpenerPolicy: 'same-origin',
    crossOriginEmbedderPolicy: 'credentialless',
    crossOriginResourcePolicy: 'same-origin',
    strictTransportSecurity: undefined,
  };

  const requestWithHeaders = (
    server: http.Server,
    requestPath: string,
  ): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    return new Promise((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port: address.port, path: requestPath },
        (response) => {
          response.on('end', () =>
            resolve({
              statusCode: response.statusCode ?? 0,
              headers: response.headers,
            }),
          );
          response.resume();
        },
      );
      request.on('error', reject);
      request.end();
    });
  };

  const observeSecurityHeaders = (
    name: string,
    response: { statusCode: number; headers: http.IncomingHttpHeaders },
  ) => {
    const contentSecurityPolicy = response.headers['content-security-policy'];
    return {
      name,
      statusCode: response.statusCode,
      contentType: response.headers['content-type'],
      contentSecurityPolicyDirectives:
        typeof contentSecurityPolicy === 'string'
          ? contentSecurityPolicy.split(';').map((d) => d.trim())
          : null,
      xContentTypeOptions: response.headers['x-content-type-options'],
      xFrameOptions: response.headers['x-frame-options'],
      xPermittedCrossDomainPolicies:
        response.headers['x-permitted-cross-domain-policies'],
      permissionsPolicy: response.headers['permissions-policy'],
      crossOriginOpenerPolicy: response.headers['cross-origin-opener-policy'],
      crossOriginEmbedderPolicy:
        response.headers['cross-origin-embedder-policy'],
      crossOriginResourcePolicy:
        response.headers['cross-origin-resource-policy'],
      strictTransportSecurity: response.headers['strict-transport-security'],
    };
  };

  const closeTestServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });

  it('sends the browser security headers on every response type of the HTTP console', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-security-headers-'),
    );
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    const dashboardDir = path.join(tmpDir, 'dashboard');
    fs.mkdirSync(path.join(uiDistDir, 'assets'), { recursive: true });
    fs.mkdirSync(dashboardDir, { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      '<!doctype html><title>TDPM Console</title>',
    );
    fs.writeFileSync(
      path.join(uiDistDir, 'assets', 'app.js'),
      'console.log("app");',
    );
    fs.writeFileSync(path.join(dashboardDir, 'tdpm.txt'), 'dashboard');
    const server = await startWebServer({
      accessToken: securityHeaderToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const cases: ReadonlyArray<{
        name: string;
        requestPath: string;
        expectedStatusCode: number;
        expectedContentType: string | undefined;
      }> = [
        {
          name: 'HTML document',
          requestPath: '/',
          expectedStatusCode: 200,
          expectedContentType: 'text/html; charset=utf-8',
        },
        {
          name: 'static asset',
          requestPath: '/assets/app.js',
          expectedStatusCode: 200,
          expectedContentType: 'text/javascript; charset=utf-8',
        },
        {
          name: 'dashboard fragment',
          requestPath: `/tdpm.txt?k=${securityHeaderToken}`,
          expectedStatusCode: 200,
          expectedContentType: 'text/html; charset=utf-8',
        },
        {
          name: 'JSON API response',
          requestPath: `/api/projects?k=${securityHeaderToken}`,
          expectedStatusCode: 200,
          expectedContentType: 'application/json; charset=utf-8',
        },
        {
          name: 'unauthorized error',
          requestPath: '/api/review',
          expectedStatusCode: 401,
          expectedContentType: 'text/plain; charset=utf-8',
        },
        {
          name: 'not found error',
          requestPath: '/assets/missing.js',
          expectedStatusCode: 404,
          expectedContentType: 'text/plain; charset=utf-8',
        },
        {
          name: 'token redirect',
          requestPath: `/?k=${securityHeaderToken}`,
          expectedStatusCode: 302,
          expectedContentType: undefined,
        },
      ];
      const observed = [];
      for (const testCase of cases) {
        const response = await requestWithHeaders(server, testCase.requestPath);
        observed.push(observeSecurityHeaders(testCase.name, response));
      }
      expect(observed).toEqual(
        cases.map((testCase) => ({
          name: testCase.name,
          statusCode: testCase.expectedStatusCode,
          contentType: testCase.expectedContentType,
          ...expectedSecurityHeaders,
        })),
      );
    } finally {
      await closeTestServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves the Mermaid frame with its own policy and keeps the console policy strict', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-mermaid-frame-'),
    );
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(path.join(uiDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      '<!doctype html><title>TDPM Console</title>',
    );
    fs.writeFileSync(
      path.join(uiDistDir, 'mermaid-frame.html'),
      '<!doctype html><title>Mermaid diagram</title>',
    );
    fs.writeFileSync(
      path.join(uiDistDir, 'assets', 'mermaid-frame.js'),
      'void 0;',
    );
    const server = await startWebServer({
      accessToken: securityHeaderToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const frameResponse = await requestWithHeaders(
        server,
        '/mermaid-frame.html',
      );
      expect(frameResponse.statusCode).toBe(200);
      expect(frameResponse.headers['content-type']).toBe(
        'text/html; charset=utf-8',
      );
      expect(frameResponse.headers['content-security-policy']).toBe(
        [
          "default-src 'none'",
          "script-src 'self'",
          "style-src 'self'",
          "style-src-attr 'unsafe-inline'",
          'img-src data:',
          "connect-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'self'",
        ].join('; '),
      );
      expect(frameResponse.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(frameResponse.headers['x-content-type-options']).toBe('nosniff');

      const frameScriptResponse = await requestWithHeaders(
        server,
        '/assets/mermaid-frame.js',
      );
      expect(frameScriptResponse.statusCode).toBe(200);
      expect(
        frameScriptResponse.headers['access-control-allow-origin'],
      ).toBeUndefined();
      expect(frameScriptResponse.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );

      const consoleResponse = await requestWithHeaders(server, '/');
      const consolePolicy = String(
        consoleResponse.headers['content-security-policy'],
      );
      expect(consolePolicy).toContain("style-src 'self';");
      expect(consolePolicy).not.toContain('unsafe-inline');
      expect(consoleResponse.headers['x-frame-options']).toBe('DENY');
    } finally {
      await closeTestServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sends the same shared security headers on the console page, the Mermaid frame page, and the frame script', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-frame-headers-'),
    );
    const uiDistDir = path.join(tmpDir, 'ui-dist');
    fs.mkdirSync(path.join(uiDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      '<!doctype html><title>TDPM Console</title>',
    );
    fs.writeFileSync(
      path.join(uiDistDir, 'mermaid-frame.html'),
      '<!doctype html><title>Mermaid diagram</title>',
    );
    fs.writeFileSync(
      path.join(uiDistDir, 'assets', 'mermaid-frame.js'),
      'void 0;',
    );
    const server = await startWebServer({
      accessToken: securityHeaderToken,
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const sharedHeaderNames = [
        'referrer-policy',
        'x-content-type-options',
        'permissions-policy',
        'cross-origin-opener-policy',
        'cross-origin-embedder-policy',
        'x-permitted-cross-domain-policies',
      ];
      const pick = (headers: http.IncomingHttpHeaders) =>
        Object.fromEntries(
          sharedHeaderNames.map((name) => [name, headers[name]]),
        );
      const consoleResponse = await requestWithHeaders(server, '/');
      const frameResponse = await requestWithHeaders(
        server,
        '/mermaid-frame.html',
      );
      const frameScriptResponse = await requestWithHeaders(
        server,
        '/assets/mermaid-frame.js',
      );
      expect(pick(consoleResponse.headers)['referrer-policy']).toBe(
        'no-referrer',
      );
      expect(pick(frameResponse.headers)).toEqual(
        pick(consoleResponse.headers),
      );
      expect(pick(frameScriptResponse.headers)).toEqual(
        pick(consoleResponse.headers),
      );
      expect(frameResponse.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(frameScriptResponse.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );
    } finally {
      await closeTestServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sends the browser security headers on the bootstrap placeholder page when no UI bundle is built', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-security-headers-'),
    );
    const server = await startWebServer({
      accessToken: securityHeaderToken,
      uiDistDir: path.join(tmpDir, 'ui-dist-not-built'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    try {
      const response = await requestWithHeaders(server, '/');
      expect(observeSecurityHeaders('bootstrap placeholder', response)).toEqual(
        {
          name: 'bootstrap placeholder',
          statusCode: 200,
          contentType: 'text/html; charset=utf-8',
          ...expectedSecurityHeaders,
        },
      );
    } finally {
      await closeTestServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

type ResolveDuplicateSweeper = (
  options: WebServerOptions,
) => DuplicateSweeper | null;

const exportedResolveDuplicateSweeperOf = (
  loadedWebServer: object,
): ResolveDuplicateSweeper => {
  const exported: Partial<{
    resolveDuplicateSweeper: ResolveDuplicateSweeper;
  }> = { ...loadedWebServer };
  const { resolveDuplicateSweeper } = exported;
  if (resolveDuplicateSweeper === undefined) {
    throw new TypeError('webServer does not export resolveDuplicateSweeper');
  }
  return resolveDuplicateSweeper;
};

describe('duplicate sweep production wiring across a process restart', () => {
  const restartToken = 'duplicate-sweep-restart-token';
  const actionId = 'restart-adopt-action';
  const originalIssueUrl = 'https://github.com/acme-labs/portal/issues/90';
  const storyOptionId = 'story-one';
  const agentOptionId = 'agent-dev';
  const minuteMs = 60_000;
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;

  const acmeProject = (): Project => ({
    ...mock<Project>(),
    id: 'PVT_acme',
    url: 'https://github.com/orgs/acme-labs/projects/1',
    status: {
      name: 'Status',
      fieldId: 'statusField',
      statuses: [
        { id: 'status_todo', name: 'Todo', color: 'BLUE', description: '' },
      ],
    },
    story: {
      name: 'Story',
      fieldId: 'storyField',
      databaseId: 1,
      stories: [
        {
          id: storyOptionId,
          name: 'Story one',
          color: 'BLUE',
          description: '',
        },
      ],
      workflowManagementStory: { id: 'workflow', name: 'Workflow' },
    },
    agent: {
      name: 'Agent',
      fieldId: 'agentField',
      options: [
        {
          id: agentOptionId,
          name: 'developer',
          color: 'GRAY',
          description: '',
        },
      ],
    },
  });

  const serverOptions = (): WebServerOptions & { port: number } => ({
    accessToken: restartToken,
    uiDistDir: path.join(dataDir, 'ui-dist'),
    consoleDataOutputDir: dataDir,
    consoleActionStoreDir: dataDir,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [],
    issueRepository,
    resolveProject: async (pjcode: string) =>
      pjcode === 'acme' ? { pjcode, project: acmeProject() } : null,
    isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
    isRepositoryConfigured: () => true,
    resolveProjectRepository: () => ({
      getProject: jest.fn().mockResolvedValue(acmeProject()),
      updateStoryList: jest.fn(),
    }),
    createdIssueListingDelaysMs: [],
    port: 0,
  });

  const postCreateIssue = (
    server: http.Server,
    body: Record<string, unknown>,
  ): Promise<number> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const payload = JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        {
          host: '127.0.0.1',
          port: address.port,
          path: `/api/createissue?k=${restartToken}`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (response) => {
          response.on('data', () => undefined);
          response.on('end', () => resolve(response.statusCode ?? 0));
        },
      );
      httpRequest.on('error', reject);
      httpRequest.end(payload);
    });
  };

  beforeEach(() => {
    dataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'duplicate-sweep-restart-'),
    );
    issueRepository = mock<IssueRepository>();
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue('alice');
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      url: originalIssueUrl,
      itemId: 'PVTI_adopted',
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('completes placement, Story and Agent once for the adopted issue after a restart, with no second create, and records the success', async () => {
    issueRepository.createNewIssue.mockRejectedValueOnce(
      new Error('response lost'),
    );
    issueRepository.listIssuesCreatedSince
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('network unreachable'))
      .mockResolvedValue([
        {
          url: originalIssueUrl,
          title: 'Adopted task',
          number: '90',
          body: `Task body\n\n${createActionMarkerLine(actionId)}`,
          state: 'open',
        },
      ]);

    let firstStatusCode = 0;
    await jest.isolateModulesAsync(async () => {
      const firstProcess = await import('./webServer');
      const resolveDuplicateSweeper =
        exportedResolveDuplicateSweeperOf(firstProcess);
      expect(resolveDuplicateSweeper(serverOptions())).not.toBeNull();
      const server = await firstProcess.startWebServer(serverOptions());
      try {
        firstStatusCode = await postCreateIssue(server, {
          pjcode: 'acme',
          title: 'Adopted task',
          storyName: 'Story one',
          nameWithOwner: 'acme-labs/portal',
          actionId,
          agentOptionId,
        });
      } finally {
        await firstProcess.stopWebServer(server);
      }
    });

    expect(firstStatusCode).toBe(500);
    expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(
      readConsoleActionRecords(dataDir, Date.now())[
        `${DUPLICATE_SWEEP_KEY_PREFIX}${actionId}`
      ]?.body.duplicateSweep,
    ).toMatchObject({ creationRequest: { pjcode: 'acme' } });

    jest.useFakeTimers({ now: Date.now() });
    await jest.isolateModulesAsync(async () => {
      const restartedProcess = await import('./webServer');
      const resolveDuplicateSweeper =
        exportedResolveDuplicateSweeperOf(restartedProcess);
      expect(resolveDuplicateSweeper(serverOptions())).not.toBeNull();
    });
    await jest.advanceTimersByTimeAsync(minuteMs);

    expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
    expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
      expect.anything(),
      originalIssueUrl,
    );
    expect(issueRepository.updateStory).toHaveBeenCalledTimes(1);
    expect(issueRepository.updateStory).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      storyOptionId,
    );
    expect(issueRepository.setIssueAgentField).toHaveBeenCalledTimes(1);
    expect(issueRepository.setIssueAgentField).toHaveBeenCalledWith(
      originalIssueUrl,
      expect.anything(),
      agentOptionId,
    );
    const record = readConsoleActionRecords(dataDir, Date.now())[actionId];
    expect(record?.statusCode).toBeGreaterThanOrEqual(200);
    expect(record?.statusCode).toBeLessThan(300);
    expect(record?.body).toMatchObject({ ok: true });
  });
});

describe('console status label sync wiring in the web server', () => {
  const testToken = 'status-label-sync-token';
  const syncIntervalMs = 120_000;
  const openServers: http.Server[] = [];
  let tmpDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;

  const projectBindingOf = (pjcode: string) => ({
    pjcode,
    project: {
      ...mock<Project>(),
      id: `PVT_${pjcode}`,
      url: `https://github.com/orgs/${pjcode}-owner/projects/1`,
    },
  });

  const startServer = async (input: {
    dashboardProjectNames: string[];
    resolveProject: (pjcode: string) => Promise<ConsoleProjectBinding | null>;
    isPjcodeConfigured: (pjcode: string) => boolean;
  }): Promise<http.Server> => {
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: input.dashboardProjectNames,
      issueRepository,
      resolveProject: input.resolveProject,
      resolveIssueRepository: () => issueRepository,
      isPjcodeConfigured: input.isPjcodeConfigured,
      isRepositoryConfigured: () => true,
      port: 0,
    });
    openServers.push(server);
    return server;
  };

  const resolvedPjcodesOf = (resolveProject: {
    mock: { calls: [string][] };
  }): string[] => resolveProject.mock.calls.map(([pjcode]) => pjcode);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-label-sync-wiring-'),
    );
    issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockImplementation(async (projectId) => ({
      issues: [],
      project: { ...mock<Project>(), id: projectId },
      cacheUsed: false,
    }));
    jest.useFakeTimers({ now: Date.now() });
  });

  afterEach(async () => {
    for (const server of openServers.splice(0)) {
      if (server.listening) {
        await stopWebServer(server);
      }
    }
    jest.useRealTimers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs the status label sync for each configured pjcode when the web server starts', async () => {
    const resolveProject = jest.fn(async (pjcode: string) =>
      projectBindingOf(pjcode),
    );
    await startServer({
      dashboardProjectNames: ['alpha', 'beta'],
      resolveProject,
      isPjcodeConfigured: () => true,
    });
    await jest.advanceTimersByTimeAsync(0);

    expect(resolvedPjcodesOf(resolveProject)).toEqual(['alpha', 'beta']);
    expect(issueRepository.getAllIssues).toHaveBeenCalledTimes(2);
  });

  it('runs the status label sync again for each configured pjcode after the sync interval', async () => {
    const resolveProject = jest.fn(async (pjcode: string) =>
      projectBindingOf(pjcode),
    );
    await startServer({
      dashboardProjectNames: ['alpha', 'beta'],
      resolveProject,
      isPjcodeConfigured: () => true,
    });
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(syncIntervalMs);

    expect(resolvedPjcodesOf(resolveProject)).toEqual([
      'alpha',
      'beta',
      'alpha',
      'beta',
    ]);
  });

  it('syncs only the pjcodes that are configured', async () => {
    const rows = [
      { unconfiguredPjcode: 'alpha', expectedSyncedPjcodes: ['beta'] },
      { unconfiguredPjcode: 'beta', expectedSyncedPjcodes: ['alpha'] },
    ];
    for (const row of rows) {
      const resolveProject = jest.fn(async (pjcode: string) =>
        projectBindingOf(pjcode),
      );
      const server = await startServer({
        dashboardProjectNames: ['alpha', 'beta'],
        resolveProject,
        isPjcodeConfigured: (pjcode) => pjcode !== row.unconfiguredPjcode,
      });
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(syncIntervalMs);

      expect(resolvedPjcodesOf(resolveProject)).toEqual([
        ...row.expectedSyncedPjcodes,
        ...row.expectedSyncedPjcodes,
      ]);
      await stopWebServer(server);
    }
  });

  it('stops the status label sync when the web server stops', async () => {
    const resolveProject = jest.fn(async (pjcode: string) =>
      projectBindingOf(pjcode),
    );
    const server = await startServer({
      dashboardProjectNames: ['alpha', 'beta'],
      resolveProject,
      isPjcodeConfigured: () => true,
    });
    await jest.advanceTimersByTimeAsync(0);
    const callsBeforeStop = resolveProject.mock.calls.length;
    await stopWebServer(server);
    await jest.advanceTimersByTimeAsync(syncIntervalMs);

    expect(server.listening).toBe(false);
    expect(resolveProject.mock.calls.length).toBe(callsBeforeStop);
  });

  it('keeps the server starting and the other project syncing when resolveProject throws', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
    try {
      const resolveProject = jest.fn(async (pjcode: string) => {
        if (pjcode === 'alpha') {
          throw new Error('alpha resolve failed');
        }
        return projectBindingOf(pjcode);
      });
      const server = await startServer({
        dashboardProjectNames: ['alpha', 'beta'],
        resolveProject,
        isPjcodeConfigured: () => true,
      });
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(syncIntervalMs);

      expect(server.listening).toBe(true);
      expect(resolvedPjcodesOf(resolveProject)).toEqual([
        'alpha',
        'beta',
        'alpha',
        'beta',
      ]);
      expect(issueRepository.getAllIssues).toHaveBeenCalledTimes(2);
      expect(issueRepository.getAllIssues).toHaveBeenCalledWith('PVT_beta', {
        refresh: true,
      });
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Console status label sync failed'),
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});

describe('authorizeConsoleRequest acceptance callback', () => {
  const now = new Date('2026-12-31T01:00:00.000Z');
  const currentToken = 'callback-current-token';
  const previousToken = 'callback-previous-token';
  const replacementRecord = {
    currentTokenSha256: sha256Hex(currentToken),
    replacedTokens: [
      {
        tokenSha256: sha256Hex(previousToken),
        replacedAt: new Date(now.getTime() - 60 * 60 * 1000),
      },
    ],
  };

  it.each([
    {
      name: 'a replaced token accepted from the record',
      input: {
        accessToken: currentToken,
        previousAccessToken: null,
        headerToken: previousToken,
        cookieToken: null,
        consoleAccessTokenReplacementRecord: replacementRecord,
      },
      expectedCalls: [sha256Hex(previousToken)],
    },
    {
      name: 'a configured previous token that is past its expiry and only in the record',
      input: {
        accessToken: currentToken,
        previousAccessToken: {
          token: previousToken,
          expiresAt: new Date(now.getTime() - 1),
        },
        headerToken: undefined,
        cookieToken: previousToken,
        consoleAccessTokenReplacementRecord: replacementRecord,
      },
      expectedCalls: [sha256Hex(previousToken)],
    },
    {
      name: 'the current token',
      input: {
        accessToken: currentToken,
        previousAccessToken: null,
        headerToken: currentToken,
        cookieToken: null,
        consoleAccessTokenReplacementRecord: replacementRecord,
      },
      expectedCalls: [],
    },
    {
      name: 'an unknown token',
      input: {
        accessToken: currentToken,
        previousAccessToken: null,
        headerToken: 'unknown-token',
        cookieToken: null,
        consoleAccessTokenReplacementRecord: replacementRecord,
      },
      expectedCalls: [],
    },
  ])(
    'reports the accepted previous token sha256 only for $name',
    ({ input, expectedCalls }) => {
      const onPreviousAccepted = jest.fn();
      authorizeConsoleRequest({
        ...input,
        queryToken: null,
        secure: true,
        now,
        onPreviousAccepted,
      });
      expect(onPreviousAccepted.mock.calls).toEqual(
        expectedCalls.map((tokenSha256) => [tokenSha256]),
      );
    },
  );
});

describe('rejectRevokedConsoleV2Requests', () => {
  const currentToken = 'v2-gate-current-token';
  const otherToken = 'v2-gate-other-token';

  it.each([
    {
      name: 'a revoked current token in the header on a v2 API path',
      url: '/v2/api/projects',
      headers: { 'x-pv-token': currentToken },
      revoked: [sha256Hex(currentToken)],
      expectedStatus: 401,
    },
    {
      name: 'a revoked current token in the cookie on a v2 API path',
      url: '/v2/api/projects',
      headers: { cookie: `pv_token=${currentToken}` },
      revoked: [sha256Hex(currentToken)],
      expectedStatus: 401,
    },
    {
      name: 'a revoked current token in the query on a v2 API path',
      url: `/v2/api/projects?k=${currentToken}`,
      headers: {},
      revoked: [sha256Hex(currentToken)],
      expectedStatus: 401,
    },
    {
      name: 'a revoked query value beside a live cookie on a v2 API path',
      url: `/v2/api/projects?k=v2-gate-revoked-token`,
      headers: { cookie: `pv_token=${currentToken}` },
      revoked: [sha256Hex('v2-gate-revoked-token')],
      expectedStatus: null,
    },
    {
      name: 'a revoked query value beside a revoked cookie on a v2 API path',
      url: `/v2/api/projects?k=v2-gate-revoked-token`,
      headers: { cookie: `pv_token=v2-gate-other-revoked-token` },
      revoked: [
        sha256Hex('v2-gate-revoked-token'),
        sha256Hex('v2-gate-other-revoked-token'),
      ],
      expectedStatus: 401,
    },
    {
      name: 'an unparseable request target is passed on unchanged',
      url: '//[bad',
      headers: { 'x-pv-token': currentToken },
      revoked: [sha256Hex(currentToken)],
      expectedStatus: null,
    },
    {
      name: 'a token that is not revoked on a v2 API path',
      url: '/v2/api/projects',
      headers: { 'x-pv-token': currentToken },
      revoked: [sha256Hex(otherToken)],
      expectedStatus: null,
    },
    {
      name: 'a revoked token on a path that is not a v2 API path',
      url: `/v2/ui?k=${currentToken}`,
      headers: {},
      revoked: [sha256Hex(currentToken)],
      expectedStatus: null,
    },
  ])(
    'returns $expectedStatus for $name',
    ({ url, headers, revoked, expectedStatus }) => {
      const handle = jest.fn();
      const writeHead = jest.fn(
        (statusCode: number, headers: Record<string, string>): unknown => ({
          statusCode,
          headers,
        }),
      );
      const end = jest.fn((body: string): unknown => body);
      const response = { writeHead, end };
      rejectRevokedConsoleV2Requests(revoked, handle)(
        { method: 'GET', url, headers },
        response,
      );
      expect(writeHead.mock.calls[0]?.[0] ?? null).toBe(expectedStatus);
      expect(handle).toHaveBeenCalledTimes(expectedStatus === null ? 1 : 0);
    },
  );
});
