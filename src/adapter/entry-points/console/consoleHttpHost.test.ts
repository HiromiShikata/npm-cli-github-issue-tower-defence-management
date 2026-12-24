import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createConsoleHttpRequestListener } from './consoleHttpHost';

const request = (
  port: number,
  requestPath: string,
  method = 'GET',
): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const clientRequest = http.request(
      { host: '127.0.0.1', port, path: requestPath, method },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    clientRequest.on('error', reject);
    clientRequest.end();
  });

describe('createConsoleHttpRequestListener', () => {
  let server: http.Server | undefined;
  let fixtureDirectory: string;

  beforeEach(() => {
    fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-http-host-'),
    );
    fs.mkdirSync(path.join(fixtureDirectory, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(fixtureDirectory, 'index.html'), 'v2-index');
    fs.writeFileSync(path.join(fixtureDirectory, 'assets/app.js'), 'v2-app');
    fs.writeFileSync(path.join(fixtureDirectory, 'sw.js'), 'v2-sw');
  });

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server?.close((error) => (error ? reject(error) : resolve())),
      );
    }
    fs.rmSync(fixtureDirectory, { recursive: true, force: true });
  });

  const start = async (
    input: Parameters<typeof createConsoleHttpRequestListener>[0],
  ) => {
    const v1Paths: string[] = [];
    const handleV1 = (
      request: http.IncomingMessage,
      response: http.ServerResponse,
    ) => {
      v1Paths.push(request.url ?? '/');
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(
        `v1:${new URL(request.url ?? '/', 'http://localhost').pathname}`,
      );
    };
    server = http.createServer(
      createConsoleHttpRequestListener({ ...input, handleV1 }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    return { port: address.port, v1Paths };
  };

  it('routes V2 UI and non-V2 requests to their respective listeners', async () => {
    const { port, v1Paths } = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
      },
    });
    const cases = [
      ['/v2/', 200, 'v2-index'],
      ['/v2', 200, 'v2-index'],
      ['/v2/projects/abc/todo', 200, 'v2-index'],
      ['/v2/assets/app.js', 200, 'v2-app'],
      ['/v2/sw.js', 200, 'v2-sw'],
      ['/v2x', 200, 'v1:/v2x'],
      ['/', 200, 'v1:/'],
      ['/projects/abc/todo', 200, 'v1:/projects/abc/todo'],
      ['/sw.js', 200, 'v1:/sw.js'],
    ] as const;
    for (const [requestPath, statusCode, body] of cases) {
      await expect(request(port, requestPath)).resolves.toEqual({
        statusCode,
        body,
      });
    }
    expect(v1Paths).toEqual(['/v2x', '/', '/projects/abc/todo', '/sw.js']);
  });

  it('serves V2 API authorization and unknown-project responses', async () => {
    const withData = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
      },
    });
    await expect(
      request(withData.port, '/v2/api/projects/abc/snapshot'),
    ).resolves.toMatchObject({ statusCode: 401, body: 'Unauthorized' });
    await expect(
      request(withData.port, '/v2/api/projects/abc/snapshot?k=test-token'),
    ).resolves.not.toMatchObject({ statusCode: 401 });

    await new Promise<void>((resolve, reject) =>
      server?.close((error) => (error ? reject(error) : resolve())),
    );
    server = undefined;
    const withoutData = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: null,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
      },
    });
    await expect(
      request(withoutData.port, '/v2/api/projects/abc/snapshot?k=test-token'),
    ).resolves.toMatchObject({
      statusCode: 404,
      body: '{"error":"unknownProject"}',
    });
  });

  it('rejects unsupported methods on V2 UI paths', async () => {
    const { port } = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
      },
    });
    await expect(request(port, '/v2/', 'POST')).resolves.toMatchObject({
      statusCode: 405,
    });
  });
});
