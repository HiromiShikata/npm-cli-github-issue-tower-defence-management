import { expect, jest } from '@jest/globals';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { startWebServer, stopWebServer } from './webServer';
import { CONSOLE_BUNDLE_VERSION_META_NAME } from './ui/src/features/console/lib/consoleBundleVersionMeta';

const testToken = 'request-log-secret-token-1234567890';

const createServer = async (): Promise<{
  server: http.Server;
  temporaryDirectory: string;
}> => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-request-log-'),
  );
  fs.writeFileSync(path.join(temporaryDirectory, 'tdpm.txt'), 'dashboard body');
  fs.mkdirSync(path.join(temporaryDirectory, 'ui-dist'));
  fs.writeFileSync(
    path.join(temporaryDirectory, 'ui-dist', 'index.html'),
    `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="test">`,
  );
  const server = await startWebServer({
    accessToken: testToken,
    repositoryNameWithOwner: 'test-owner/test-repo',
    uiDistDir: path.join(temporaryDirectory, 'ui-dist'),
    consoleDataOutputDir: null,
    inTmuxDataDir: null,
    dashboardDir: temporaryDirectory,
    dashboardDataDir: null,
    dashboardProjectNames: [],
    port: 0,
    listenHost: '127.0.0.1',
  });
  return { server, temporaryDirectory };
};

const serverPort = (server: http.Server): number => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on a TCP port');
  }
  return address.port;
};

const requestServer = (
  server: http.Server,
  requestPath: string,
  headers: http.OutgoingHttpHeaders,
): Promise<{ statusCode: number; body: Buffer }> =>
  new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: serverPort(server),
        path: requestPath,
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });

const requestLogLines = (
  consoleInfoSpy: jest.SpiedFunction<typeof console.info>,
): string[] =>
  consoleInfoSpy.mock.calls
    .map(([message]) => String(message))
    .filter((message) => message.includes('consoleRequest:'));

describe('web server request access logging', () => {
  afterEach(() => jest.restoreAllMocks());

  it('logs one completed HTTP request without query or header credentials', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    const { server, temporaryDirectory } = await createServer();
    try {
      const response = await requestServer(server, `/tdpm.txt?k=${testToken}`, {
        'x-pv-token': testToken,
      });

      expect(response.statusCode).toBe(200);
      expect(response.body.toString()).toBe('dashboard body');
      expect(requestLogLines(consoleInfoSpy)).toEqual([
        expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z consoleRequest: method=GET path=\/tdpm\.txt status=200 bytes=14 durationMs=\d+ remote=(::ffff:)?127\.0\.0\.1 outcome=completed$/,
        ),
      ]);
      expect(consoleInfoSpy.mock.calls.flat().join(' ')).not.toContain(
        testToken,
      );
    } finally {
      await stopWebServer(server);
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('keeps a normal response when the access logger throws', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {
      throw new Error('access logger failed');
    });
    const { server, temporaryDirectory } = await createServer();
    try {
      const response = await requestServer(server, '/tdpm.txt', {
        'x-pv-token': testToken,
      });

      expect(response.statusCode).toBe(200);
      expect(response.body.toString()).toBe('dashboard body');
    } finally {
      await stopWebServer(server);
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('records an aborted request when the client closes before a large response finishes', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-request-log-aborted-'),
    );
    fs.writeFileSync(
      path.join(temporaryDirectory, 'tdpm.txt'),
      Buffer.alloc(64 * 1024 * 1024, 'x'),
    );
    fs.mkdirSync(path.join(temporaryDirectory, 'ui-dist'));
    fs.writeFileSync(
      path.join(temporaryDirectory, 'ui-dist', 'index.html'),
      `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="test">`,
    );
    const server = await startWebServer({
      accessToken: testToken,
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: path.join(temporaryDirectory, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: temporaryDirectory,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      listenHost: '127.0.0.1',
    });
    try {
      await new Promise<void>((resolve) => {
        const socket = net.connect(serverPort(server), '127.0.0.1', () => {
          socket.write(
            `GET /tdpm.txt HTTP/1.1\r\nHost: localhost\r\nx-pv-token: ${testToken}\r\nConnection: close\r\n\r\n`,
          );
        });
        let responseBytes = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
          responseBytes = Buffer.concat([responseBytes, chunk]);
          const headerEnd = responseBytes.indexOf('\r\n\r\n');
          if (headerEnd >= 0 && responseBytes.length > headerEnd + 4) {
            socket.destroy();
          }
        });
        socket.on('close', resolve);
        socket.on('error', () => resolve());
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(requestLogLines(consoleInfoSpy)).toEqual([
        expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z consoleRequest: method=GET path=\/tdpm\.txt status=200 bytes=\d+ durationMs=\d+ remote=(::ffff:)?127\.0\.0\.1 outcome=aborted$/,
        ),
      ]);
    } finally {
      await stopWebServer(server);
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('records no status when the client closes before the response headers are sent', async () => {
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    const { server, temporaryDirectory } = await createServer();
    try {
      await new Promise<void>((resolve) => {
        const socket = net.connect(serverPort(server), '127.0.0.1', () => {
          socket.write(
            `POST /api/clientdiagnostics?k=${testToken} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1048576\r\nConnection: close\r\n\r\n`,
          );
          setTimeout(() => socket.destroy(), 10);
        });
        socket.on('close', resolve);
        socket.on('error', () => resolve());
      });

      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (requestLogLines(consoleInfoSpy).length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(requestLogLines(consoleInfoSpy)).toEqual([
        expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z consoleRequest: method=POST path=\/api\/clientdiagnostics status=- bytes=\d+ durationMs=\d+ remote=(::ffff:)?127\.0\.0\.1 outcome=aborted$/,
        ),
      ]);
    } finally {
      await stopWebServer(server);
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
