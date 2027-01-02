import {
  sha256Hex,
  type ConsoleAccessTokenReplacementRecord,
  type ConsoleAccessTokenReplacementStore,
} from './consoleAccessTokenReplacementRecord';
import {
  authorizeConsoleV2Request,
  createConsoleV2AccessTokenAuthorizer,
  type ConsoleV2AuthorizationOptions,
  type ConsoleV2RequestForAuthorization,
} from './webServer';

const currentToken = 'v2-auth-current-token';
const previousToken = 'v2-auth-previous-token';
const recordOnlyToken = 'v2-auth-record-only-token';
const unknownToken = 'v2-auth-unknown-token';
const now = new Date();
const eightDaysAgo = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000);
const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);

const replacementRecord = (
  replacedTokens: ConsoleAccessTokenReplacementRecord['replacedTokens'],
): ConsoleAccessTokenReplacementRecord => ({
  currentTokenSha256: sha256Hex('v2-auth-older-current-token'),
  replacedTokens,
});

const storeOf = (
  record: ConsoleAccessTokenReplacementRecord,
  recordAcceptance: jest.Mock = jest.fn(),
): ConsoleAccessTokenReplacementStore => ({
  snapshot: () => record,
  recordAcceptance,
});

const optionsOf = (input: {
  record?: ConsoleAccessTokenReplacementRecord;
  previousToken?: { token: string; expiresAt: Date } | null;
  revoked?: string[];
  recordAcceptance?: jest.Mock;
}): ConsoleV2AuthorizationOptions => ({
  accessToken: currentToken,
  previousAccessToken: input.previousToken ?? null,
  previousAccessTokens: [],
  revokedConsoleAccessTokenSha256: input.revoked ?? [],
  consoleAccessTokenReplacementStore: storeOf(
    input.record ??
      replacementRecord([
        {
          tokenSha256: sha256Hex(recordOnlyToken),
          replacedAt: oneHourAgo,
        },
      ]),
    input.recordAcceptance,
  ),
});

const requestOf = (
  query: string,
  headers: Record<string, string> = {},
): ConsoleV2RequestForAuthorization => ({
  url: new URL(`https://console.example.invalid/v2/api/projects${query}`),
  headers,
});

describe('authorizeConsoleV2Request', () => {
  let infoSpy: jest.SpyInstance;

  beforeEach(() => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  it.each([
    {
      name: 'a record-only token in the header over HTTPS',
      options: () => optionsOf({}),
      request: () => requestOf('', { 'x-pv-token': recordOnlyToken }),
      secure: true,
      expected: true,
    },
    {
      name: 'a record-only token in the cookie over HTTPS',
      options: () => optionsOf({}),
      request: () => requestOf('', { cookie: `pv_token=${recordOnlyToken}` }),
      secure: true,
      expected: true,
    },
    {
      name: 'a record-only token in the query over HTTPS',
      options: () => optionsOf({}),
      request: () => requestOf(`?k=${recordOnlyToken}`),
      secure: true,
      expected: true,
    },
    {
      name: 'a configured previous token in the header over HTTPS',
      options: () =>
        optionsOf({
          previousToken: {
            token: previousToken,
            expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
          },
          record: replacementRecord([]),
        }),
      request: () => requestOf('', { 'x-pv-token': previousToken }),
      secure: true,
      expected: true,
    },
    {
      name: 'a configured previous token in the cookie over HTTPS',
      options: () =>
        optionsOf({
          previousToken: {
            token: previousToken,
            expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
          },
          record: replacementRecord([]),
        }),
      request: () => requestOf('', { cookie: `pv_token=${previousToken}` }),
      secure: true,
      expected: true,
    },
    {
      name: 'the current token',
      options: () => optionsOf({}),
      request: () => requestOf('', { 'x-pv-token': currentToken }),
      secure: true,
      expected: true,
    },
    {
      name: 'a record-only token over plain HTTP',
      options: () => optionsOf({}),
      request: () => requestOf('', { 'x-pv-token': recordOnlyToken }),
      secure: false,
      expected: false,
    },
    {
      name: 'a configured previous token over plain HTTP',
      options: () =>
        optionsOf({
          previousToken: {
            token: previousToken,
            expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
          },
          record: replacementRecord([]),
        }),
      request: () => requestOf('', { 'x-pv-token': previousToken }),
      secure: false,
      expected: false,
    },
    {
      name: 'a record token unused for seven days',
      options: () =>
        optionsOf({
          record: replacementRecord([
            {
              tokenSha256: sha256Hex(recordOnlyToken),
              replacedAt: eightDaysAgo,
            },
          ]),
        }),
      request: () => requestOf('', { 'x-pv-token': recordOnlyToken }),
      secure: true,
      expected: false,
    },
    {
      name: 'a revoked record token',
      options: () =>
        optionsOf({
          revoked: [sha256Hex(recordOnlyToken)],
        }),
      request: () => requestOf('', { 'x-pv-token': recordOnlyToken }),
      secure: true,
      expected: false,
    },
    {
      name: 'an unknown token',
      options: () => optionsOf({}),
      request: () => requestOf('', { 'x-pv-token': unknownToken }),
      secure: true,
      expected: false,
    },
    {
      name: 'no token',
      options: () => optionsOf({}),
      request: () => requestOf(''),
      secure: true,
      expected: false,
    },
  ])(
    'returns $expected for $name',
    ({ options, request, secure, expected }) => {
      expect(authorizeConsoleV2Request(options(), secure, request())).toBe(
        expected,
      );
    },
  );

  it('records the acceptance of a record-only token and logs it without the token value', () => {
    const recordAcceptance = jest.fn();
    const accepted = authorizeConsoleV2Request(
      optionsOf({ recordAcceptance }),
      true,
      requestOf('', { 'x-pv-token': recordOnlyToken }),
    );

    expect(accepted).toBe(true);
    expect(recordAcceptance).toHaveBeenCalledWith(sha256Hex(recordOnlyToken));
    const logged = infoSpy.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .join('\n');
    expect(logged).toContain('accepted replaced access token from record');
    expect(logged).not.toContain(recordOnlyToken);
    expect(logged).not.toContain(sha256Hex(recordOnlyToken));
  });

  it('accepts a live record-only token beside a revoked current token over HTTPS', () => {
    const recordAcceptance = jest.fn();
    const accepted = authorizeConsoleV2Request(
      optionsOf({
        revoked: [sha256Hex(currentToken)],
        recordAcceptance,
      }),
      true,
      requestOf(`?k=${currentToken}`, { 'x-pv-token': recordOnlyToken }),
    );

    expect(accepted).toBe(true);
    expect(recordAcceptance).toHaveBeenCalledWith(sha256Hex(recordOnlyToken));
    const logged = infoSpy.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .join('\n');
    expect(logged).toContain('accepted replaced access token from record');
  });

  it('rejects a live record-only token beside a revoked current token over plain HTTP', () => {
    expect(
      authorizeConsoleV2Request(
        optionsOf({ revoked: [sha256Hex(currentToken)] }),
        false,
        requestOf(`?k=${currentToken}`, { 'x-pv-token': recordOnlyToken }),
      ),
    ).toBe(false);
  });

  it('does not record an acceptance for the current token', () => {
    const recordAcceptance = jest.fn();
    authorizeConsoleV2Request(
      optionsOf({ recordAcceptance }),
      true,
      requestOf('', { 'x-pv-token': currentToken }),
    );

    expect(recordAcceptance).not.toHaveBeenCalled();
  });
});

describe('createConsoleV2AccessTokenAuthorizer', () => {
  it('decides once per request object so the acceptance is logged and recorded once', () => {
    const infoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    const recordAcceptance = jest.fn();
    const authorize = createConsoleV2AccessTokenAuthorizer(
      optionsOf({ recordAcceptance }),
      true,
    );
    const request = requestOf('', { 'x-pv-token': recordOnlyToken });

    expect(authorize(request)).toBe(true);
    expect(authorize(request)).toBe(true);

    expect(recordAcceptance).toHaveBeenCalledTimes(1);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    infoSpy.mockRestore();
  });
});
