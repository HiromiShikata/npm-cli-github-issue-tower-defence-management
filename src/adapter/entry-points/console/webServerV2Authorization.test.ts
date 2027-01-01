import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  sha256Hex,
  type ConsoleAccessTokenReplacementRecord,
  type ConsoleAccessTokenReplacementStore,
} from './consoleAccessTokenReplacementRecord';
import { handleConsoleV2NodeHttpRequest } from './v2/server/adapter/http/consoleV2NodeHttpServer';
import { authorizeConsoleV2Request } from './webServer';
import type { WebServerOptions } from './webServer';

const currentToken = 'v2-auth-current-token';
const previousToken = 'v2-auth-previous-token';
const recordOnlyToken = 'v2-auth-record-only-token';
const revokedToken = 'v2-auth-revoked-token';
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
}): WebServerOptions =>
  ({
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
  }) as unknown as WebServerOptions;

const requestOf = (
  query: string,
  headers: Record<string, string> = {},
): {
  method: string;
  url: URL;
  headers: Record<string, string | undefined>;
} => ({
  method: 'GET',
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
      expect(
        authorizeConsoleV2Request(options(), secure, request() as never),
      ).toBe(expected);
    },
  );

  it('records the acceptance of a record-only token and logs it without the token value', () => {
    const recordAcceptance = jest.fn();
    const accepted = authorizeConsoleV2Request(
      optionsOf({ recordAcceptance }),
      true,
      requestOf('', { 'x-pv-token': recordOnlyToken }) as never,
    );

    expect(accepted).toBe(true);
    expect(recordAcceptance).toHaveBeenCalledWith(sha256Hex(recordOnlyToken));
    const logged = infoSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('accepted replaced access token from record');
    expect(logged).not.toContain(recordOnlyToken);
    expect(logged).not.toContain(sha256Hex(recordOnlyToken));
  });

  it('does not record an acceptance for the current token', () => {
    const recordAcceptance = jest.fn();
    authorizeConsoleV2Request(
      optionsOf({ recordAcceptance }),
      true,
      requestOf('', { 'x-pv-token': currentToken }) as never,
    );

    expect(recordAcceptance).not.toHaveBeenCalled();
  });
});

describe('v2 API response to a replaced token over HTTP', () => {
  let server: http.Server;
  let baseUrl: string;
  let infoSpy: jest.SpyInstance;

  beforeEach(async () => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const options = optionsOf({});
    server = http.createServer((request, response) => {
      void handleConsoleV2NodeHttpRequest(
        {
          handle: async () => ({
            kind: 'json',
            statusCode: 200,
            body: { ok: true },
          }),
          logError: () => undefined,
          accessToken: currentToken,
          authorizeAccessToken: (consoleRequest) =>
            authorizeConsoleV2Request(options, true, consoleRequest),
        },
        request,
        response,
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    infoSpy.mockRestore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('accepts a record-only token without setting a cookie or the current token header', async () => {
    const response = await fetch(`${baseUrl}/v2/api/projects`, {
      headers: { 'x-pv-token': recordOnlyToken },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(
      response.headers.get('x-tdpm-console-current-access-token'),
    ).toBeNull();
  });

  it('answers 401 to a token the record does not hold', async () => {
    const response = await fetch(`${baseUrl}/v2/api/projects`, {
      headers: { 'x-pv-token': unknownToken },
    });

    expect(response.status).toBe(401);
  });
});
