import * as http from 'node:http';
import { createWebServer, type WebServerOptions } from './webServer';
import { ATTACHMENT_MEDIA_REQUEST_PATH } from './consoleAttachmentMedia';

const itemUrl = 'https://github.com/acme/repo/issues/1';
const sourceUrl = 'https://github.com/user-attachments/assets/x';
const consoleTokenHeaders = { 'x-pv-token': 'access-token' };

const baseOptions = (): WebServerOptions => ({
  accessToken: 'access-token',
  repositoryNameWithOwner: 'test-owner/test-repo',
  uiDistDir: '/tmp',
  consoleDataOutputDir: null,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  resolveGithubToken: () => 'github-token',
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

describe('attachment media web route default fetch', () => {
  afterEach(() => jest.restoreAllMocks());

  it('streams video from the default attachment media fetcher', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('video', {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      }),
    );
    const server = createWebServer(baseOptions());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const response = await request(
        server,
        `${ATTACHMENT_MEDIA_REQUEST_PATH}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        consoleTokenHeaders,
      );
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('video/mp4');
      expect(response.body.toString()).toBe('video');
      expect(fetch).toHaveBeenCalledWith(sourceUrl, {
        headers: { Authorization: 'token github-token' },
        redirect: 'follow',
      });
    } finally {
      server.close();
    }
  });

  it('rejects image content without streaming its body', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('not-video', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    );
    const server = createWebServer(baseOptions());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const response = await request(
        server,
        `${ATTACHMENT_MEDIA_REQUEST_PATH}?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        consoleTokenHeaders,
      );
      expect(response.status).toBe(415);
      expect(response.body).toEqual(
        Buffer.from('{"error":"unsupported media content type"}'),
      );
      expect(fetch).toHaveBeenCalledWith(
        sourceUrl,
        expect.objectContaining({ redirect: 'follow' }),
      );
    } finally {
      server.close();
    }
  });

  it('passes the sanitized URL and request headers to the default fetcher', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('video', {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      }),
    );
    const server = createWebServer(baseOptions());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const url =
        'https://user:secret@github.com:443/user-attachments/assets/x?download=1#fragment';
      const response = await request(
        server,
        `${ATTACHMENT_MEDIA_REQUEST_PATH}?url=${encodeURIComponent(url)}&itemUrl=${encodeURIComponent(itemUrl)}`,
        { ...consoleTokenHeaders, range: 'bytes=0-1' },
      );
      expect(response.status).toBe(200);
      expect(fetch).toHaveBeenCalledWith(
        'https://github.com/user-attachments/assets/x?download=1',
        {
          headers: {
            Authorization: 'token github-token',
            Range: 'bytes=0-1',
          },
          redirect: 'follow',
        },
      );
    } finally {
      server.close();
    }
  });
});
