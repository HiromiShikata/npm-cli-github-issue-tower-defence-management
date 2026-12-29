import * as http from 'node:http';
import * as os from 'node:os';
import { createWebServer, stopWebServer } from './webServer';

const request = (
  server: http.Server,
  method: string,
  requestPath: string,
  body?: unknown,
): Promise<{ statusCode: number; body: unknown }> => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening');
  }
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const client = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: requestPath,
        method,
        headers:
          payload === null
            ? { 'x-pv-token': 'access-token' }
            : {
                'x-pv-token': 'access-token',
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          }),
        );
      },
    );
    client.on('error', reject);
    if (payload !== null) client.end(payload);
    else client.end();
  });
};

describe('webServer unwritten operations endpoint', () => {
  it('answers a rate-limited press quickly, exposes it after sixty seconds, and removes it after writing', async () => {
    const server = createWebServer({
      accessToken: 'access-token',
      uiDistDir: os.tmpdir(),
      consoleDataOutputDir: os.tmpdir(),
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      pressedOperationResendIntervalMs: 30000,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const startedAt = Date.now();
      const pressed = await request(server, 'POST', '/api/comment', {
        pjcode: 'example',
        url: 'https://github.com/example/repository/issues/42',
        body: 'comment',
      });
      expect(Date.now() - startedAt).toBeLessThan(2000);
      expect(pressed.body).toEqual({ ok: true, queued: true });

      const beforeMinute = await request(server, 'GET', '/api/unwritten');
      expect(beforeMinute.body).toEqual({ operations: [] });

      const now = jest.spyOn(Date, 'now').mockReturnValue(
        new Date('2026-12-29T00:01:00.000Z').getTime(),
      );
      const afterMinute = await request(server, 'GET', '/api/unwritten');
      expect(afterMinute.body).toEqual({
        operations: [
          {
            id: expect.any(String),
            issueUrl: 'https://github.com/example/repository/issues/42',
            acceptedAt: expect.any(String),
          },
        ],
      });
      now.mockRestore();
    } finally {
      await stopWebServer(server);
    }
  });
});
