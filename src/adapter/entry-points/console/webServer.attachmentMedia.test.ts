import * as http from 'node:http';
import { Readable } from 'node:stream';
import { createWebServer, type WebServerOptions } from './webServer';
import {
  ATTACHMENT_KIND_REQUEST_PATH,
  ATTACHMENT_MEDIA_REQUEST_PATH,
  type AttachmentProbe,
} from './consoleAttachmentMedia';

const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';
const sourceUrl = 'https://github.com/user-attachments/assets/video-1';
const consoleTokenHeaders = { 'x-pv-token': 'access-token' };

const baseOptions = (
  overrides: Partial<WebServerOptions> = {},
): WebServerOptions => ({
  accessToken: 'access-token',
  repositoryNameWithOwner: 'test-owner/test-repo',
  uiDistDir: '/tmp',
  consoleDataOutputDir: null,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  resolveGithubToken: () => 'github-token',
  ...overrides,
});

const request = async (
  server: ReturnType<typeof createWebServer>,
  path: string,
  headers: Record<string, string> = {},
) => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  return new Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }>((resolve, reject) => {
    const req = http.request(
      { port: address.port, path, headers },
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
    req.on('error', reject);
    req.end();
  });
};

const listen = async (
  server: ReturnType<typeof createWebServer>,
): Promise<void> => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
};

describe('attachment media web routes', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns the probed kind as JSON', async () => {
    const probe: AttachmentProbe = async () => ({
      status: 302,
      location: 'https://s3.example/a?response-content-type=video/mp4',
      contentType: null,
    });
    const server = createWebServer(baseOptions({ attachmentProbe: probe }));
    await listen(server);
    try {
      const response = await request(
        server,
        `${ATTACHMENT_KIND_REQUEST_PATH}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        consoleTokenHeaders,
      );
      expect(response.status).toBe(200);
      expect(response.body.toString()).toBe('{"kind":"video"}');
    } finally {
      server.close();
    }
  });

  it.each([200, 206])(
    'streams a video response and forwards Range with status %i',
    async (status) => {
      const attachmentMediaFetcher = jest.fn(
        async (_url: string, _headers: Record<string, string>) => ({
          status,
          contentType: 'video/webm',
          headers: { 'content-length': '4', 'content-range': 'bytes 0-3/8' },
          body: Readable.from([Buffer.from('test')]),
        }),
      );
      const server = createWebServer(baseOptions({ attachmentMediaFetcher }));
      await listen(server);
      try {
        const response = await request(
          server,
          `${ATTACHMENT_MEDIA_REQUEST_PATH}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
          { ...consoleTokenHeaders, range: 'bytes=0-3' },
        );
        expect(response.status).toBe(status);
        expect(response.body.toString()).toBe('test');
        expect(attachmentMediaFetcher).toHaveBeenCalledWith(sourceUrl, {
          Authorization: 'token github-token',
          Range: 'bytes=0-3',
        });
        expect(response.headers['accept-ranges']).toBe('bytes');
      } finally {
        server.close();
      }
    },
  );

  it('returns a ranged video slice through /api/media', async () => {
    const attachmentMediaFetcher = jest.fn(
      async (_url: string, _headers: Record<string, string>) => ({
        status: 206,
        contentType: 'video/mp4',
        headers: {
          'content-length': '100',
          'content-range': 'bytes 0-99/256',
        },
        body: Readable.from([Buffer.alloc(100, 5)]),
      }),
    );
    const server = createWebServer(baseOptions({ attachmentMediaFetcher }));
    await listen(server);
    try {
      const response = await request(
        server,
        `${ATTACHMENT_MEDIA_REQUEST_PATH}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        { ...consoleTokenHeaders, range: 'bytes=0-99' },
      );
      expect(response.status).toBe(206);
      expect(response.headers['content-range']).toBe('bytes 0-99/256');
      expect(response.body).toEqual(Buffer.alloc(100, 5));
      expect(attachmentMediaFetcher).toHaveBeenCalledWith(sourceUrl, {
        Authorization: 'token github-token',
        Range: 'bytes=0-99',
      });
    } finally {
      server.close();
    }
  });

  it('rejects non-video media and disallowed URLs', async () => {
    const server = createWebServer(
      baseOptions({
        attachmentMediaFetcher: async () => ({
          status: 200,
          contentType: 'image/png',
          headers: {},
          body: Readable.from([]),
        }),
      }),
    );
    await listen(server);
    try {
      const image = await request(
        server,
        `${ATTACHMENT_MEDIA_REQUEST_PATH}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        consoleTokenHeaders,
      );
      const invalid = await request(
        server,
        `${ATTACHMENT_MEDIA_REQUEST_PATH}?url=${encodeURIComponent('https://example.com/x')}&itemUrl=${encodeURIComponent(itemUrl)}`,
        consoleTokenHeaders,
      );
      expect(image.status).toBe(415);
      expect(invalid.status).toBe(400);
    } finally {
      server.close();
    }
  });

  it('returns 502 for both routes when no token is configured', async () => {
    const server = createWebServer(baseOptions({ resolveGithubToken: null }));
    await listen(server);
    try {
      for (const route of [
        ATTACHMENT_KIND_REQUEST_PATH,
        ATTACHMENT_MEDIA_REQUEST_PATH,
      ]) {
        await expect(
          request(
            server,
            `${route}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
            consoleTokenHeaders,
          ),
        ).resolves.toMatchObject({ status: 502 });
      }
    } finally {
      server.close();
    }
  });

  it.each([ATTACHMENT_KIND_REQUEST_PATH, ATTACHMENT_MEDIA_REQUEST_PATH])(
    'rejects unauthenticated requests to %s without fetching upstream',
    async (route) => {
      const attachmentMediaFetcher = jest.fn();
      const attachmentProbe = jest.fn();
      const server = createWebServer(
        baseOptions({ attachmentMediaFetcher, attachmentProbe }),
      );
      await listen(server);
      try {
        const response = await request(
          server,
          `${route}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        );
        expect(response.status).toBe(401);
        expect(attachmentMediaFetcher).not.toHaveBeenCalled();
        expect(attachmentProbe).not.toHaveBeenCalled();
      } finally {
        server.close();
      }
    },
  );
});
