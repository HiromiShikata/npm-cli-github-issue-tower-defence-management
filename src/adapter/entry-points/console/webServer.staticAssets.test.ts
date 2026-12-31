import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { startWebServer } from './webServer';

type ResponseData = {
  body: Buffer;
  headers: http.IncomingHttpHeaders;
  statusCode: number;
};

const requestServer = (
  server: http.Server,
  requestPath: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<ResponseData> => {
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
        response.on('end', () =>
          resolve({
            body: Buffer.concat(chunks),
            headers: response.headers,
            statusCode: response.statusCode ?? 0,
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
};

const closeServer = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });

const startAssetServer = async (
  files: Record<string, string | Buffer>,
): Promise<{ server: http.Server; tmpDir: string }> => {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-static-assets-'),
  );
  const uiDistDir = path.join(tmpDir, 'ui-dist');
  for (const [filePath, content] of Object.entries(files)) {
    const absolutePath = path.join(uiDistDir, filePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, content);
  }
  const server = await startWebServer({
    accessToken: 'static-assets-test-token',
    repositoryNameWithOwner: 'test-owner/test-repo',
    uiDistDir,
    consoleDataOutputDir: null,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [],
    port: 0,
  });
  return { server, tmpDir };
};

const disposeAssetServer = async (
  server: http.Server,
  tmpDir: string,
): Promise<void> => {
  await closeServer(server);
  fs.rmSync(tmpDir, { recursive: true, force: true });
};

const html = '<!doctype html><title>console</title>';
const javascript = 'console.log("bundle");';
const stylesheet = 'body { color: navy; }';

describe('static asset headers', () => {
  it('keeps non-hashed assets and documents no-store', async () => {
    const { server, tmpDir } = await startAssetServer({
      'index.html': html,
      'assets/app.js': javascript,
      'assets/mermaid-frame.js': javascript,
      'mermaid-frame.html': '<!doctype html><title>Mermaid</title>',
    });
    try {
      expect(
        (await requestServer(server, '/assets/app.js')).headers[
          'cache-control'
        ],
      ).toBe('no-store');
      const mermaidScript = await requestServer(
        server,
        '/assets/mermaid-frame.js',
      );
      expect(mermaidScript.headers['cache-control']).toBe('no-store');
      expect(mermaidScript.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );
      expect(
        (await requestServer(server, '/index.html')).headers['cache-control'],
      ).toBe('no-store');
      expect((await requestServer(server, '/')).headers['cache-control']).toBe(
        'no-store',
      );
      const mermaidFrame = await requestServer(server, '/mermaid-frame.html');
      expect(mermaidFrame.headers['content-security-policy']).toBe(
        [
          "default-src 'none'",
          "script-src 'self'",
          "style-src 'self'",
          "style-src-attr 'unsafe-inline'",
          'img-src data:',
          "connect-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'self'",
        ].join('; '),
      );
      expect(mermaidFrame.headers['x-frame-options']).toBe('SAMEORIGIN');
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it('lets the browser keep the versioned Mermaid frame for offline use', async () => {
    const { server, tmpDir } = await startAssetServer({
      'assets/mermaid-frame.js': javascript,
      'mermaid-frame.html': '<!doctype html><title>Mermaid</title>',
    });
    try {
      const versionedDocument = await requestServer(
        server,
        '/mermaid-frame.html?v=2.271.3',
      );
      expect(versionedDocument.headers['cache-control']).toBe(
        'public, max-age=31536000, immutable',
      );
      expect(versionedDocument.headers['content-security-policy']).toContain(
        "script-src 'self'",
      );
      expect(versionedDocument.headers['x-frame-options']).toBe('SAMEORIGIN');
      const versionedScript = await requestServer(
        server,
        '/assets/mermaid-frame.js?v=KlZKvLfQw8GyXAr-',
      );
      expect(versionedScript.headers['cache-control']).toBe(
        'public, max-age=31536000, immutable',
      );
      expect(versionedScript.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );
      expect(versionedScript.headers['access-control-allow-origin']).toBe(
        undefined,
      );
      const sandboxedScript = await requestServer(
        server,
        '/assets/mermaid-frame.js?v=KlZKvLfQw8GyXAr-',
        { origin: 'null' },
      );
      expect(sandboxedScript.headers['access-control-allow-origin']).toBe('*');
      expect(sandboxedScript.headers.vary).toBe('Origin, Accept-Encoding');
      expect(
        (await requestServer(server, '/mermaid-frame.html')).headers[
          'cache-control'
        ],
      ).toBe('no-store');
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it('lets the console page run only the exact Mermaid frame receiver and script it embeds', async () => {
    const withFrame = await startAssetServer({
      'index.html': html,
      'assets/mermaid-frame.js': javascript,
    });
    const withoutFrame = await startAssetServer({ 'index.html': html });
    try {
      const policy = String(
        (await requestServer(withFrame.server, '/')).headers[
          'content-security-policy'
        ],
      );
      expect(policy).toMatch(
        /script-src 'self' 'sha256-[A-Za-z0-9+/]{43}=' 'sha256-[A-Za-z0-9+/]{43}='; style-src/,
      );
      expect(
        String(
          (await requestServer(withoutFrame.server, '/')).headers[
            'content-security-policy'
          ],
        ),
      ).toContain("script-src 'self';");
    } finally {
      await disposeAssetServer(withFrame.server, withFrame.tmpDir);
      await disposeAssetServer(withoutFrame.server, withoutFrame.tmpDir);
    }
  });

  it('serves an unencoded response without Accept-Encoding with the original bytes', async () => {
    const originalBytes = Buffer.from([0, 1, 2, 255, 254]);
    const { server, tmpDir } = await startAssetServer({
      'assets/app.js': originalBytes,
    });
    try {
      const response = await requestServer(server, '/assets/app.js');
      expect(response.headers['content-encoding']).toBeUndefined();
      expect(response.body).toEqual(originalBytes);
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });
});

describe('static asset content delivery', () => {
  it.each([
    {
      name: 'Brotli',
      headers: { 'accept-encoding': 'br, gzip' },
      contentEncoding: 'br',
      decompress: (body: Buffer) => zlib.brotliDecompressSync(body),
    },
    {
      name: 'gzip',
      headers: { 'accept-encoding': 'gzip' },
      contentEncoding: 'gzip',
      decompress: (body: Buffer) => zlib.gunzipSync(body),
    },
    {
      name: 'identity',
      headers: {},
      contentEncoding: undefined,
      decompress: (body: Buffer) => body,
    },
  ])(
    'serves the SPA shell document with $name negotiation and no-store caching',
    async ({ headers, contentEncoding, decompress }) => {
      const originalBytes = Buffer.from(html);
      const { server, tmpDir } = await startAssetServer({
        'index.html': originalBytes,
      });
      try {
        const response = await requestServer(server, '/', headers);
        expect(response.headers['content-encoding']).toBe(contentEncoding);
        expect(response.headers.vary).toContain('Accept-Encoding');
        expect(response.headers['content-length']).toBe(
          String(response.body.length),
        );
        expect(decompress(response.body)).toEqual(originalBytes);
        expect(response.headers['cache-control']).toBe('no-store');
      } finally {
        await disposeAssetServer(server, tmpDir);
      }
    },
  );

  it.each([
    { filePath: 'assets/index-DMpT3DM0.js', body: javascript },
    { filePath: 'assets/index-C79F4qHC.css', body: stylesheet },
  ])('uses immutable caching for $filePath', async ({ filePath, body }) => {
    const { server, tmpDir } = await startAssetServer({ [filePath]: body });
    try {
      const response = await requestServer(server, `/${filePath}`);
      expect(response.headers['cache-control']).toBe(
        'public, max-age=31536000, immutable',
      );
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it.each([
    { filePath: 'assets/index-DMpT3DM0.js', body: javascript },
    { filePath: 'assets/index-C79F4qHC.css', body: stylesheet },
    { filePath: 'index.html', body: html },
  ])('compresses text $filePath with Brotli', async ({ filePath, body }) => {
    const originalBytes = Buffer.from(body);
    const { server, tmpDir } = await startAssetServer({
      [filePath]: originalBytes,
    });
    try {
      const response = await requestServer(server, `/${filePath}`, {
        'accept-encoding': 'br, gzip',
      });
      expect(response.headers['content-encoding']).toBe('br');
      expect(zlib.brotliDecompressSync(response.body)).toEqual(originalBytes);
      expect(response.headers['content-length']).toBe(
        String(response.body.length),
      );
      expect(response.headers.vary).toContain('Accept-Encoding');
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it('compresses the JavaScript bundle with gzip when Brotli is not accepted', async () => {
    const originalBytes = Buffer.from(javascript);
    const { server, tmpDir } = await startAssetServer({
      'assets/index-DMpT3DM0.js': originalBytes,
    });
    try {
      const response = await requestServer(
        server,
        '/assets/index-DMpT3DM0.js',
        {
          'accept-encoding': 'gzip',
        },
      );
      expect(response.headers['content-encoding']).toBe('gzip');
      expect(zlib.gunzipSync(response.body)).toEqual(originalBytes);
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it.each(['identity', undefined])(
    'keeps text bytes uncompressed for Accept-Encoding %s',
    async (encoding) => {
      const originalBytes = Buffer.from(html);
      const { server, tmpDir } = await startAssetServer({
        'index.html': originalBytes,
      });
      try {
        const headers =
          encoding === undefined ? {} : { 'accept-encoding': encoding };
        const response = await requestServer(server, '/index.html', headers);
        expect(response.headers['content-encoding']).toBeUndefined();
        expect(response.body).toEqual(originalBytes);
        expect(response.headers.vary).toContain('Accept-Encoding');
      } finally {
        await disposeAssetServer(server, tmpDir);
      }
    },
  );

  it('does not compress binary assets', async () => {
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const { server, tmpDir } = await startAssetServer({
      'favicon.ico': pngBytes,
    });
    try {
      const response = await requestServer(server, '/favicon.ico', {
        'accept-encoding': 'br, gzip',
      });
      expect(response.headers['content-encoding']).toBeUndefined();
      expect(response.body).toEqual(pngBytes);
      expect(response.headers['content-type']).toContain('image/x-icon');
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it('serves changed content instead of a stale cached response', async () => {
    const { server, tmpDir } = await startAssetServer({
      'assets/index-DMpT3DM0.js': 'old bundle',
    });
    try {
      const assetPath = path.join(
        tmpDir,
        'ui-dist',
        'assets',
        'index-DMpT3DM0.js',
      );
      await requestServer(server, '/assets/index-DMpT3DM0.js', {
        'accept-encoding': 'br',
      });
      const newBytes = Buffer.from('new bundle');
      fs.writeFileSync(assetPath, newBytes);
      const response = await requestServer(
        server,
        '/assets/index-DMpT3DM0.js',
        {
          'accept-encoding': 'br',
        },
      );
      expect(zlib.brotliDecompressSync(response.body)).toEqual(newBytes);
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it('compresses a large repetitive text asset to a smaller body', async () => {
    const originalBytes = Buffer.from(
      'const repeated = "value";\n'.repeat(10000),
    );
    expect(originalBytes.length).toBeGreaterThan(200 * 1024);
    const { server, tmpDir } = await startAssetServer({
      'assets/index-DMpT3DM0.js': originalBytes,
    });
    try {
      const response = await requestServer(
        server,
        '/assets/index-DMpT3DM0.js',
        {
          'accept-encoding': 'br',
        },
      );
      expect(response.body.length).toBeLessThan(originalBytes.length);
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });
});
