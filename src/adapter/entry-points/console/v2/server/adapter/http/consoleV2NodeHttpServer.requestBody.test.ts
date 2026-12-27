import http from 'node:http';
import { CONSOLE_REQUEST_BODY_MAX_BYTES } from '../../../../../../http/boundedRequestBody';
import type { ConsoleV2HttpRequest } from './consoleV2HttpRequest';
import { createConsoleV2NodeHttpServer } from './consoleV2NodeHttpServer';

const accessToken = 'console-v2-request-body-test-token';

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
      // The server may close the socket after answering 413 while the body is still in flight.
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
        Buffer.alloc(CONSOLE_REQUEST_BODY_MAX_BYTES + 1, 0x61),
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
