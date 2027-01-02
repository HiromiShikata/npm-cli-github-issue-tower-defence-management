import * as http from 'node:http';

import { createWebServer, type WebServerOptions } from './webServer';

const imageUrl = 'https://github.com/user-attachments/assets/image-1';
const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';

const request = async (
  server: ReturnType<typeof createWebServer>,
  range?: string,
) => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening');
  }
  return new Promise<{
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
  }>((resolve, reject) => {
    const request = http.request(
      {
        port: address.port,
        path: `/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        headers: {
          'x-pv-token': 'access-token',
          ...(range === undefined ? {} : { range }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
};

const listen = async (
  server: ReturnType<typeof createWebServer>,
): Promise<void> => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
};

const baseOptions = (body: Buffer): WebServerOptions => ({
  accessToken: 'access-token',
  repositoryNameWithOwner: 'test-owner/test-repo',
  uiDistDir: '/tmp',
  consoleDataOutputDir: null,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  resolveGithubToken: () => 'github-token',
  imageFetcher: async () => ({
    status: 200,
    contentType: 'image/png',
    body,
  }),
});

describe('image proxy byte ranges', () => {
  it.each([
    ['bytes=10-19', 206, 10, 'bytes 10-19/1048576'],
    ['bytes=1048570-', 206, 6, 'bytes 1048570-1048575/1048576'],
    ['bytes=-10', 206, 10, 'bytes 1048566-1048575/1048576'],
  ])(
    'serves %s as a bounded partial response',
    async (range, status, length, contentRange) => {
      const body = Buffer.alloc(1_048_576, 7);
      const server = createWebServer(baseOptions(body));
      await listen(server);
      try {
        const response = await request(server, range);
        expect(response.status).toBe(status);
        expect(response.headers['accept-ranges']).toBe('bytes');
        expect(response.headers['content-range']).toBe(contentRange);
        expect(response.headers['content-length']).toBe(String(length));
        expect(response.body).toHaveLength(length);
      } finally {
        server.close();
      }
    },
  );

  it('returns 416 for an unsatisfiable range and keeps the full response available without Range', async () => {
    const body = Buffer.alloc(1_048_576, 9);
    const server = createWebServer(baseOptions(body));
    await listen(server);
    try {
      const invalid = await request(server, 'bytes=1048576-');
      expect(invalid.status).toBe(416);
      expect(invalid.headers['content-range']).toBe('bytes */1048576');
      const full = await request(server);
      expect(full.status).toBe(200);
      expect(full.headers['accept-ranges']).toBe('bytes');
      expect(full.body).toEqual(body);
    } finally {
      server.close();
    }
  });
});
