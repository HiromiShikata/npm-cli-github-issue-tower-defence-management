import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { mock } from 'jest-mock-extended';
import type { PreviousConsoleAccessToken } from './previousConsoleAccessToken';
import {
  buildTokenCookie,
  CONSOLE_TOKEN_COOKIE,
  CONSOLE_TOKEN_HEADER,
  handleWebRequest,
  authorizeConsoleRequest,
} from './webServer';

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
const dashboardOnlyToken = 'dashboard-only-console-token';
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

const responseFor = (): TestServerResponse => mock<TestServerResponse>();

const optionsFor = (
  dashboardOnlyAccessToken: string | null | undefined,
  dashboardDir: string | null = null,
): Parameters<typeof handleWebRequest>[0] => ({
  accessToken: currentToken,
  dashboardOnlyAccessToken,
  uiDistDir: os.tmpdir(),
  consoleDataOutputDir: null,
  inTmuxDataDir: null,
  dashboardDir,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  previousAccessToken,
});

const tokenRequestFor = (
  source: 'query' | 'header' | 'cookie',
  token: string,
): { url: string; headers: Record<string, string> } => {
  if (source === 'query') {
    return { url: `/tdpm.txt?k=${encodeURIComponent(token)}`, headers: {} };
  }
  if (source === 'header') {
    return { url: '/tdpm.txt', headers: { [CONSOLE_TOKEN_HEADER]: token } };
  }
  return {
    url: '/tdpm.txt',
    headers: { cookie: `${CONSOLE_TOKEN_COOKIE}=${token}` },
  };
};

describe('authorizeConsoleRequest dashboard-only token', () => {
  const inputFor = (
    overrides: Partial<Parameters<typeof authorizeConsoleRequest>[0]> = {},
  ): Parameters<typeof authorizeConsoleRequest>[0] => ({
    accessToken: currentToken,
    dashboardOnlyAccessToken: dashboardOnlyToken,
    previousAccessToken,
    secure: true,
    now: new Date('2100-01-01T00:00:00.000Z'),
    queryToken: null,
    headerToken: undefined,
    cookieToken: null,
    ...overrides,
  });

  it.each([
    { source: 'query', queryToken: dashboardOnlyToken },
    { source: 'header', headerToken: dashboardOnlyToken },
    { source: 'cookie', cookieToken: dashboardOnlyToken },
  ])(
    'accepts the dashboard-only token from the $source',
    ({ queryToken, headerToken, cookieToken }) => {
      expect(
        authorizeConsoleRequest(
          inputFor({ queryToken, headerToken, cookieToken }),
        ),
      ).toEqual({
        outcome: 'dashboardOnly',
      });
    },
  );

  it('accepts the token without expiry in the distant future', () => {
    expect(
      authorizeConsoleRequest(
        inputFor({
          queryToken: dashboardOnlyToken,
          now: new Date('2100-01-01'),
        }),
      ),
    ).toEqual({ outcome: 'dashboardOnly' });
  });

  it.each([undefined, null, ''])(
    'rejects an unconfigured dashboard-only token',
    (configuredToken) => {
      expect(
        authorizeConsoleRequest(
          inputFor({
            dashboardOnlyAccessToken: configuredToken,
            queryToken: dashboardOnlyToken,
          }),
        ),
      ).toEqual({ outcome: 'rejected' });
    },
  );

  it.each([
    {
      name: 'current token wins over dashboard-only token',
      input: {
        queryToken: currentToken,
        dashboardOnlyAccessToken: currentToken,
      },
      expected: { outcome: 'current' },
    },
    {
      name: 'dashboard-only token wins over previous token',
      input: {
        queryToken: dashboardOnlyToken,
        previousAccessToken: {
          ...previousAccessToken,
          token: dashboardOnlyToken,
        },
      },
      expected: { outcome: 'dashboardOnly' },
    },
  ])('$name', ({ input, expected }) => {
    expect(authorizeConsoleRequest(inputFor(input))).toEqual(expected);
  });
});

describe('dashboard-only token web server behavior', () => {
  let dashboardDir: string;

  beforeEach(() => {
    dashboardDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-only-static-'),
    );
    fs.writeFileSync(path.join(dashboardDir, 'tdpm.txt'), 'dashboard fragment');
  });

  afterEach(() => {
    fs.rmSync(dashboardDir, { recursive: true, force: true });
  });

  const tokenSources: Array<'query' | 'header' | 'cookie'> = [
    'query',
    'header',
    'cookie',
  ];

  it.each(tokenSources)(
    'serves the dashboard over secure mode from the $0 token source',
    async (source) => {
      const tokenRequest = tokenRequestFor(source, dashboardOnlyToken);
      const response = responseFor();
      await handleWebRequest(
        optionsFor(dashboardOnlyToken, dashboardDir),
        requestFor(tokenRequest.url, {
          ...tokenRequest.headers,
          'user-agent': 'dashboard-agent',
        }),
        response,
        true,
      );

      expect(response.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'Content-Type': 'text/html; charset=utf-8' }),
      );
      expect(String(jest.mocked(response.end).mock.calls[0][0])).toBe(
        'dashboard fragment',
      );
      expect(response.setHeader).not.toHaveBeenCalledWith(
        'Set-Cookie',
        expect.anything(),
      );
      expect(response.setHeader).not.toHaveBeenCalledWith(
        'X-Tdpm-Console-Current-Access-Token',
        expect.anything(),
      );
    },
  );

  it('logs the token fingerprint and user agent without logging the token', async () => {
    const consoleMethods = ['info', 'warn', 'error', 'log'] as const;
    const spies = consoleMethods.map((method) =>
      jest.spyOn(console, method).mockImplementation(() => undefined),
    );
    try {
      const response = responseFor();
      await handleWebRequest(
        optionsFor(dashboardOnlyToken, dashboardDir),
        requestFor('/tdpm.txt?k=' + dashboardOnlyToken, {
          'user-agent': 'dashboard-agent',
        }),
        response,
        true,
      );

      const expectedPrefix = createHash('sha256')
        .update(dashboardOnlyToken)
        .digest('hex')
        .slice(0, 8);
      expect(spies[0]).toHaveBeenCalledTimes(1);
      expect(spies[0]?.mock.calls[0]?.[0]).toEqual(
        expect.stringContaining(expectedPrefix),
      );
      expect(spies[0]?.mock.calls[0]?.[0]).toEqual(
        expect.stringContaining('dashboard-agent'),
      );
      expect(spies.flatMap((spy) => spy.mock.calls).flat()).not.toContain(
        dashboardOnlyToken,
      );
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it.each([
    '/api/review',
    '/data/situation.json',
    '/in-tmux-by-human/call-to-user/NA/session.yaml',
    '/in-tmux-by-human/attachment.json',
    '/api/not-found',
  ])(
    'rejects the dashboard-only token on %s like an unknown token',
    async (pathname) => {
      const dashboardResponse = responseFor();
      const unknownResponse = responseFor();
      await handleWebRequest(
        optionsFor(dashboardOnlyToken, dashboardDir),
        requestFor(`${pathname}?k=${dashboardOnlyToken}`),
        dashboardResponse,
        true,
      );
      await handleWebRequest(
        optionsFor(dashboardOnlyToken, dashboardDir),
        requestFor(`${pathname}?k=unknown-token`),
        unknownResponse,
        true,
      );

      expect(jest.mocked(dashboardResponse.writeHead).mock.calls).toEqual(
        jest.mocked(unknownResponse.writeHead).mock.calls,
      );
      expect(jest.mocked(dashboardResponse.setHeader).mock.calls).toEqual(
        jest.mocked(unknownResponse.setHeader).mock.calls,
      );
      expect(jest.mocked(dashboardResponse.end).mock.calls).toEqual(
        jest.mocked(unknownResponse.end).mock.calls,
      );
      expect(jest.mocked(dashboardResponse.write).mock.calls).toEqual(
        jest.mocked(unknownResponse.write).mock.calls,
      );
      expect(dashboardResponse.writeHead).toHaveBeenCalledWith(
        401,
        expect.anything(),
      );
      expect(dashboardResponse.setHeader).not.toHaveBeenCalledWith(
        'Set-Cookie',
        expect.anything(),
      );
      expect(dashboardResponse.setHeader).not.toHaveBeenCalledWith(
        'X-Tdpm-Console-Current-Access-Token',
        expect.anything(),
      );
    },
  );

  it.each(['/', '/tdpm.txt/extra'])(
    'rejects the dashboard-only token on %s without applying unknown-token behavior',
    async (pathname) => {
      const response = responseFor();
      await handleWebRequest(
        optionsFor(dashboardOnlyToken, dashboardDir),
        requestFor(`${pathname}?k=${dashboardOnlyToken}`),
        response,
        true,
      );

      expect(response.writeHead).toHaveBeenCalledWith(401, expect.anything());
      expect(response.setHeader).not.toHaveBeenCalledWith(
        'Set-Cookie',
        expect.anything(),
      );
      expect(response.setHeader).not.toHaveBeenCalledWith(
        'X-Tdpm-Console-Current-Access-Token',
        expect.anything(),
      );
    },
  );

  it.each([
    {
      name: 'non-secure dashboard',
      url: `/tdpm.txt?k=${dashboardOnlyToken}`,
      secure: false,
    },
    { name: 'unknown token', url: '/tdpm.txt?k=unknown-token', secure: true },
    { name: 'missing token', url: '/tdpm.txt', secure: true },
    {
      name: 'empty configured token',
      url: '/tdpm.txt?k=' + dashboardOnlyToken,
      secure: true,
      configured: '',
    },
    {
      name: 'undefined configured token',
      url: '/tdpm.txt?k=' + dashboardOnlyToken,
      secure: true,
      configured: undefined,
    },
    {
      name: 'null configured token',
      url: '/tdpm.txt?k=' + dashboardOnlyToken,
      secure: true,
      configured: null,
    },
  ])(
    '$name rejects the dashboard-only request',
    async ({ url, secure, configured }) => {
      const response = responseFor();
      await handleWebRequest(
        optionsFor(configured, dashboardDir),
        requestFor(url),
        response,
        secure,
      );
      expect(response.writeHead).toHaveBeenCalledWith(401, expect.anything());
      expect(response.setHeader).not.toHaveBeenCalledWith(
        'Set-Cookie',
        expect.anything(),
      );
      expect(response.setHeader).not.toHaveBeenCalledWith(
        'X-Tdpm-Console-Current-Access-Token',
        expect.anything(),
      );
    },
  );

  it('does not issue current-token headers or cookies for a dashboard-only request', async () => {
    const response = responseFor();
    await handleWebRequest(
      optionsFor(dashboardOnlyToken, dashboardDir),
      requestFor('/tdpm.txt?k=' + dashboardOnlyToken),
      response,
      true,
    );
    expect(response.setHeader).not.toHaveBeenCalledWith(
      'Set-Cookie',
      buildTokenCookie(currentToken, true),
    );
    expect(response.setHeader).not.toHaveBeenCalledWith(
      'X-Tdpm-Console-Current-Access-Token',
      currentToken,
    );
  });
});
