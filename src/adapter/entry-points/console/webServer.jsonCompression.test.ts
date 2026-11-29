import { expect, jest } from '@jest/globals';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';

import { startWebServer, stopWebServer } from './webServer';

jest.mock('zlib', () => {
  const actual = jest.requireActual<typeof import('zlib')>('zlib');
  return { ...actual, brotliCompress: jest.fn(actual.brotliCompress) };
});

const testToken = 'json-compression-test-token';

const requestServer = (
  server: http.Server,
  requestPath: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<{
  statusCode: number;
  body: Buffer;
  cacheControl: string | undefined;
  contentType: string | undefined;
  contentEncoding: string | undefined;
  vary: string | undefined;
  contentLength: string | undefined;
}> => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on a TCP port');
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: address.port, path: requestPath, headers },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks),
            cacheControl: response.headers['cache-control'],
            contentType: response.headers['content-type'],
            contentEncoding: response.headers['content-encoding'],
            vary: response.headers.vary,
            contentLength: response.headers['content-length'],
          });
        });
      },
    );
    request.on('error', reject);
    request.end();
  });
};

const decompress = async (
  body: Buffer,
  encoding: 'br' | 'gzip',
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const decompressFunction =
      encoding === 'br' ? zlib.brotliDecompress : zlib.gunzip;
    decompressFunction(body, (error, result) => {
      if (error !== null) {
        reject(error);
        return;
      }
      resolve(result);
    });
  });

describe('webServer JSON read API compression', () => {
  const createServer = async (): Promise<{
    server: http.Server;
    temporaryDirectory: string;
  }> => {
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-json-compression-'),
    );
    const server = await startWebServer({
      accessToken: testToken,
      uiDistDir: path.join(temporaryDirectory, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    return { server, temporaryDirectory };
  };

  afterEach(() => jest.restoreAllMocks());

  it.each([
    { acceptEncoding: 'br, gzip', encoding: 'br' as const },
    { acceptEncoding: 'gzip', encoding: 'gzip' as const },
  ])(
    'compresses /api/projects with $encoding when it is accepted',
    async ({ acceptEncoding, encoding }) => {
      const { server, temporaryDirectory } = await createServer();
      try {
        const response = await requestServer(
          server,
          `/api/projects?k=${testToken}`,
          { 'Accept-Encoding': acceptEncoding },
        );
        const decompressedBody = await decompress(response.body, encoding);
        expect(response.statusCode).toBe(200);
        expect(response.contentEncoding).toBe(encoding);
        expect(response.vary).toContain('Accept-Encoding');
        expect(response.contentLength).toBe(String(response.body.length));
        expect(decompressedBody.toString('utf-8')).toBe(
          JSON.stringify({
            pjcodes: [],
            projectUrls: null,
            fleetTaskCreateUrl: null,
            nameWithOwnerByPjcode: null,
            disabledPjcodes: [],
            workflowStoryEntries: null,
            workflowAgentOptions: null,
            actionableCounts: null,
          }),
        );
        expect(response.contentType).toBe('application/json; charset=utf-8');
        expect(response.cacheControl).toBe('no-store');
      } finally {
        await stopWebServer(server);
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { acceptEncoding: 'br, gzip', encoding: 'br' as const },
    { acceptEncoding: 'gzip', encoding: 'gzip' as const },
  ])(
    'compresses /api/features with $encoding when it is accepted',
    async ({ acceptEncoding, encoding }) => {
      const { server, temporaryDirectory } = await createServer();
      try {
        const response = await requestServer(
          server,
          `/api/features?k=${testToken}`,
          { 'Accept-Encoding': acceptEncoding },
        );
        const decompressedBody = await decompress(response.body, encoding);
        expect(response.statusCode).toBe(200);
        expect(response.contentEncoding).toBe(encoding);
        expect(response.vary).toContain('Accept-Encoding');
        expect(response.contentLength).toBe(String(response.body.length));
        expect(decompressedBody.toString('utf-8')).toBe(
          JSON.stringify({ airplaneMode: true }),
        );
      } finally {
        await stopWebServer(server);
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
      }
    },
  );

  it('sends an error response of a read API uncompressed even when brotli is accepted', async () => {
    const { server, temporaryDirectory } = await createServer();
    try {
      const response = await requestServer(
        server,
        `/api/projectreadmeconfig?k=${testToken}`,
        { 'Accept-Encoding': 'br, gzip' },
      );
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.contentEncoding).toBeUndefined();
      expect(JSON.parse(response.body.toString('utf-8'))).toEqual(
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(response.contentType).toBe('application/json; charset=utf-8');
    } finally {
      await stopWebServer(server);
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('falls back to an uncompressed body and logs when brotli compression fails', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const isErrorFirstCallback = (
      value: unknown,
    ): value is (error: Error | null, result: Buffer<ArrayBuffer>) => void =>
      typeof value === 'function';
    const failingBrotliCompress = Object.assign(
      (...args: unknown[]) => {
        const callback = args.at(-1);
        if (isErrorFirstCallback(callback)) {
          callback(new Error('brotli failed'), Buffer.alloc(0));
        }
      },
      { __promisify__: zlib.brotliCompress.__promisify__ },
    );
    jest
      .mocked(zlib.brotliCompress)
      .mockImplementationOnce(failingBrotliCompress);
    const { server, temporaryDirectory } = await createServer();
    try {
      const response = await requestServer(
        server,
        `/api/projects?k=${testToken}`,
        { 'Accept-Encoding': 'br' },
      );
      expect(response.statusCode).toBe(200);
      expect(response.contentEncoding).toBeUndefined();
      expect(response.body.toString('utf-8')).toBe(
        JSON.stringify({
          pjcodes: [],
          projectUrls: null,
          fleetTaskCreateUrl: null,
          nameWithOwnerByPjcode: null,
          disabledPjcodes: [],
          workflowStoryEntries: null,
          workflowAgentOptions: null,
          actionableCounts: null,
        }),
      );
      expect(consoleError).toHaveBeenCalledWith(
        'br compression failed',
        expect.any(Error),
      );
    } finally {
      await stopWebServer(server);
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('keeps /api/projects uncompressed without Accept-Encoding', async () => {
    const { server, temporaryDirectory } = await createServer();
    try {
      const response = await requestServer(
        server,
        `/api/projects?k=${testToken}`,
      );
      expect(response.statusCode).toBe(200);
      expect(response.contentEncoding).toBeUndefined();
      expect(response.body.toString('utf-8')).toBe(
        JSON.stringify({
          pjcodes: [],
          projectUrls: null,
          fleetTaskCreateUrl: null,
          nameWithOwnerByPjcode: null,
          disabledPjcodes: [],
          workflowStoryEntries: null,
          workflowAgentOptions: null,
          actionableCounts: null,
        }),
      );
      expect(response.contentType).toBe('application/json; charset=utf-8');
      expect(response.cacheControl).toBe('no-store');
    } finally {
      await stopWebServer(server);
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
