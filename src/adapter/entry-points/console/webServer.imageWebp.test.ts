import * as http from 'node:http';
import sharp from 'sharp';
import { createImageWebpCache, type ImageWebpCache } from './consoleImageWebp';
import { createWebServer, type WebServerOptions } from './webServer';

const imageUrl = 'https://github.com/user-attachments/assets/sample-image';
const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';

const requestImage = async (
  server: ReturnType<typeof createWebServer>,
  headers: Record<string, string>,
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
        headers: { 'x-pv-token': 'access-token', ...headers },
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

const optionsFor = (body: Buffer): WebServerOptions => ({
  accessToken: 'access-token',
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
  imageWebpCache: createImageWebpCache({
    cacheDir: null,
    maxConcurrentConversions: 2,
    maxCacheBytes: 1024 * 1024,
    timeoutMs: 10_000,
    prefetchTimeoutMs: 10_000,
  }),
});

describe('image proxy WebP conversion', () => {
  it('returns WebP at the same dimensions to an image request', async () => {
    const png = await sharp({
      create: {
        width: 320,
        height: 200,
        channels: 3,
        background: { r: 9, g: 90, b: 160 },
      },
    })
      .png()
      .toBuffer();
    const server = createWebServer(optionsFor(png));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const response = await requestImage(server, {
        'sec-fetch-dest': 'image',
      });
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('image/webp');
      expect(response.headers.vary).toBe('Sec-Fetch-Dest');
      const metadata = await sharp(response.body).metadata();
      expect(metadata.format).toBe('webp');
      expect(metadata.width).toBe(320);
      expect(metadata.height).toBe(200);
    } finally {
      server.close();
    }
  });

  it('returns the original PNG to a top-level navigation such as opening the image in a new tab', async () => {
    const png = await sharp({
      create: {
        width: 320,
        height: 200,
        channels: 3,
        background: { r: 9, g: 90, b: 160 },
      },
    })
      .png()
      .toBuffer();
    const server = createWebServer(optionsFor(png));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const response = await requestImage(server, {
        'sec-fetch-dest': 'document',
      });
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.body.equals(png)).toBe(true);
      expect(response.headers.vary).toBe('Sec-Fetch-Dest');
    } finally {
      server.close();
    }
  });

  it('passes the prefetch header as the background-prefetch request kind', async () => {
    const png = await sharp({
      create: { width: 16, height: 16, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    const requestKinds: string[] = [];
    const server = createWebServer({
      ...optionsFor(png),
      imageWebpCache: {
        serve: async (
          image: Parameters<ImageWebpCache['serve']>[0],
          _url: string,
          requestKind: 'opened-screen' | 'background-prefetch',
        ) => {
          requestKinds.push(requestKind);
          return image;
        },
      },
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      await requestImage(server, {
        'sec-fetch-dest': 'image',
        'x-console-prefetch-id': 'prefetch-1',
      });
      await requestImage(server, { 'sec-fetch-dest': 'image' });
      expect(requestKinds).toEqual(['background-prefetch', 'opened-screen']);
    } finally {
      server.close();
    }
  });
});
