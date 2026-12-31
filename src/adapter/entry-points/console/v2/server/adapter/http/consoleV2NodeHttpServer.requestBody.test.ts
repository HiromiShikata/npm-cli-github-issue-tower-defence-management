import http from 'node:http';
import net from 'node:net';
import type { ConsoleV2HttpRequest } from './consoleV2HttpRequest';
import { createConsoleV2NodeHttpServer } from './consoleV2NodeHttpServer';

const accessToken = 'console-v2-request-body-test-token';
const requestBodyMaxBytes = 1024;

const postBody = (
  port: number,
  payload: Buffer,
): Promise<{
  statusCode: number;
  body: string;
  connection: string | undefined;
}> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: `/v2/api/operations?k=${accessToken}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.byteLength,
        },
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            connection: response.headers.connection,
          }),
        );
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE' || error.code === 'ECONNRESET') return;
      reject(error);
    });
    req.end(payload);
  });

describe('console v2 node HTTP server request body limit', () => {
  it('answers an authenticated v2 operation body over the limit with HTTP 413 without calling the handler', async () => {
    const handle = jest.fn((_request: ConsoleV2HttpRequest) =>
      Promise.resolve({
        kind: 'json' as const,
        statusCode: 200,
        body: { ok: true },
      }),
    );
    const server = createConsoleV2NodeHttpServer({
      handle,
      logError: () => undefined,
      accessToken,
      requestBodyMaxBytes,
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind to a port');
    const { port } = address;
    try {
      const result = await postBody(
        port,
        Buffer.alloc(requestBodyMaxBytes + 1, 0x61),
      );

      expect(result.statusCode).toBe(413);
      expect(JSON.parse(result.body)).toEqual({
        error: 'request body is too large',
      });
      expect(result.connection).toBe('close');
      expect(handle).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('console v2 node HTTP server client disconnect while the body is read', () => {
  it('logs a client cut mid body as a disconnect, without calling logError or the handler', async () => {
    const handle = jest.fn((_request: ConsoleV2HttpRequest) =>
      Promise.resolve({
        kind: 'json' as const,
        statusCode: 200,
        body: { ok: true },
      }),
    );
    const logError = jest.fn();
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    const server = createConsoleV2NodeHttpServer({
      handle,
      logError,
      accessToken,
      requestBodyMaxBytes,
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('unexpected server address');
      }
      await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection(address.port, '127.0.0.1', () => {
          socket.write(
            [
              `POST /v2/api/operations?k=${accessToken} HTTP/1.1`,
              'Host: 127.0.0.1',
              'Content-Type: application/json',
              'Content-Length: 1000',
              '',
              '{"partial"',
            ].join('\r\n'),
          );
          setTimeout(() => {
            socket.destroy();
            resolve();
          }, 150);
        });
        socket.on('error', reject);
      });
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(handle).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
      expect(consoleInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining('console request: client disconnected ('),
        `/v2/api/operations?k=${accessToken}`,
      );
    } finally {
      consoleInfoSpy.mockRestore();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
