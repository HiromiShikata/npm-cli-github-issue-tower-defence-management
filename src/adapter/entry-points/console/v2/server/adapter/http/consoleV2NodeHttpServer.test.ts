import * as http from 'node:http';
import { sha256Hex } from './consoleV2Sha256';
import { handleConsoleV2NodeHttpRequest } from './consoleV2NodeHttpServer';

const listenWith = async (
  revokedAccessTokenSha256s: readonly string[],
  handle: jest.Mock,
): Promise<http.Server> => {
  const server = http.createServer((request, response) => {
    void handleConsoleV2NodeHttpRequest(
      {
        handle,
        logError: jest.fn(),
        accessToken: 'secret-token',
        revokedAccessTokenSha256s,
      },
      request,
      response,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
};

const statusOf = (
  server: http.Server,
  path: string,
  headers: http.OutgoingHttpHeaders,
): Promise<number> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening on a TCP port');
  const { port } = address;
  return new Promise((resolve, reject) => {
    const request = http.get(
      { host: '127.0.0.1', port, path, headers },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on('error', reject);
  });
};

describe('handleConsoleV2NodeHttpRequest with revoked tokens', () => {
  const revoked = [sha256Hex('revoked-token')];
  let server: http.Server | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) =>
      server ? server.close(() => resolve()) : resolve(),
    );
    server = undefined;
  });

  it.each([
    {
      name: 'a revoked query value beside a live cookie',
      path: '/v2/api/projects?k=revoked-token',
      headers: { cookie: 'pv_token=secret-token' },
      expectedStatus: 200,
    },
    {
      name: 'a revoked header value beside a live query value',
      path: '/v2/api/projects?k=secret-token',
      headers: { 'x-pv-token': 'revoked-token' },
      expectedStatus: 200,
    },
    {
      name: 'a revoked cookie value beside a live header value',
      path: '/v2/api/projects',
      headers: {
        'x-pv-token': 'secret-token',
        cookie: 'pv_token=revoked-token',
      },
      expectedStatus: 200,
    },
    {
      name: 'a revoked query value alone',
      path: '/v2/api/projects?k=revoked-token',
      headers: {},
      expectedStatus: 401,
    },
    {
      name: 'a revoked header value alone',
      path: '/v2/api/projects',
      headers: { 'x-pv-token': 'revoked-token' },
      expectedStatus: 401,
    },
    {
      name: 'a revoked cookie value alone',
      path: '/v2/api/projects',
      headers: { cookie: 'pv_token=revoked-token' },
      expectedStatus: 401,
    },
  ])(
    'responds $expectedStatus for $name',
    async ({ path, headers, expectedStatus }) => {
      const handle = jest.fn().mockResolvedValue({
        kind: 'json',
        statusCode: 200,
        body: {},
      });
      server = await listenWith(revoked, handle);
      await expect(statusOf(server, path, headers)).resolves.toBe(
        expectedStatus,
      );
      expect(handle).toHaveBeenCalledTimes(expectedStatus === 200 ? 1 : 0);
    },
  );

  it('refuses a live current token that is itself revoked', async () => {
    const handle = jest.fn();
    server = await listenWith([sha256Hex('secret-token')], handle);
    await expect(
      statusOf(server, '/v2/api/projects?k=secret-token', {}),
    ).resolves.toBe(401);
    expect(handle).not.toHaveBeenCalled();
  });
});

describe('handleConsoleV2NodeHttpRequest with an injected access-token authorizer', () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) =>
      server ? server.close(() => resolve()) : resolve(),
    );
    server = undefined;
  });

  it('uses the injected decision instead of the configured token and never sets a cookie or token header', async () => {
    const handle = jest.fn().mockResolvedValue({
      kind: 'json',
      statusCode: 200,
      body: {},
    });
    const authorizeAccessToken = jest.fn(
      (request: { headers: Readonly<Record<string, string | undefined>> }) =>
        request.headers['x-pv-token'] === 'replaced-token',
    );
    server = http.createServer((request, response) => {
      void handleConsoleV2NodeHttpRequest(
        {
          handle,
          logError: jest.fn(),
          accessToken: 'secret-token',
          authorizeAccessToken,
        },
        request,
        response,
      );
    });
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', () => resolve()),
    );
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server has no port');
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const accepted = await fetch(`${baseUrl}/v2/api/projects`, {
      headers: { 'x-pv-token': 'replaced-token' },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get('set-cookie')).toBeNull();
    expect(
      accepted.headers.get('x-tdpm-console-current-access-token'),
    ).toBeNull();

    const rejected = await fetch(`${baseUrl}/v2/api/projects`, {
      headers: { 'x-pv-token': 'secret-token' },
    });
    expect(rejected.status).toBe(401);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(authorizeAccessToken).toHaveBeenCalledTimes(2);
  });
});
