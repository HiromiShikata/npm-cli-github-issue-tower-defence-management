import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createConsoleV2UiStaticListener } from './consoleV2UiStatic';

const request = (port: number, requestPath: string, method = 'GET') =>
  new Promise<{
    statusCode: number;
    headers: http.IncomingHttpHeaders;
    body: string;
  }>((resolve, reject) => {
    const clientRequest = http.request(
      { host: '127.0.0.1', port, path: requestPath, method },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    clientRequest.on('error', reject);
    clientRequest.end();
  });

describe('createConsoleV2UiStaticListener', () => {
  it.each([
    ['/v2', 200, 'index.html', 'text/html; charset=utf-8', 'no-cache'],
    ['/v2/', 200, 'index.html', 'text/html; charset=utf-8', 'no-cache'],
    [
      '/v2/projects/abc/todo',
      200,
      'index.html',
      'text/html; charset=utf-8',
      'no-cache',
    ],
    [
      '/v2/assets/app.js',
      200,
      'app.js',
      'text/javascript; charset=utf-8',
      'public, max-age=31536000, immutable',
    ],
    ['/v2/site.css', 200, 'site.css', 'text/css; charset=utf-8', 'no-cache'],
    [
      '/v2/data.json',
      200,
      'data.json',
      'application/json; charset=utf-8',
      'no-cache',
    ],
    [
      '/v2/manifest.webmanifest',
      200,
      'manifest.webmanifest',
      'application/manifest+json',
      'no-cache',
    ],
    ['/v2/icon.svg', 200, 'icon.svg', 'image/svg+xml', 'no-cache'],
    ['/v2/icon.png', 200, 'icon.png', 'image/png', 'no-cache'],
    ['/v2/font.woff2', 200, 'font.woff2', 'font/woff2', 'no-cache'],
    [
      '/v2/readme.txt',
      200,
      'readme.txt',
      'text/plain; charset=utf-8',
      'no-cache',
    ],
    [
      '/v2/unknown.bin',
      200,
      'unknown.bin',
      'application/octet-stream',
      'no-cache',
    ],
  ])(
    'serves %s as %s with the contract headers',
    async (requestPath, statusCode, fileName, contentType, cacheControl) => {
      const fixtureDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-v2-static-'),
      );
      fs.mkdirSync(path.join(fixtureDirectory, 'assets'), { recursive: true });
      const contents = new Map([
        ['index.html', '<html>index</html>'],
        ['app.js', 'app'],
        ['site.css', 'css'],
        ['data.json', '{}'],
        ['manifest.webmanifest', '{}'],
        ['icon.svg', '<svg/>'],
        ['icon.png', 'png'],
        ['font.woff2', 'font'],
        ['readme.txt', 'text'],
        ['unknown.bin', 'bin'],
      ]);
      for (const [name, value] of contents) {
        fs.writeFileSync(
          path.join(fixtureDirectory, name === 'app.js' ? 'assets' : '', name),
          value,
        );
      }
      const server = http.createServer(
        createConsoleV2UiStaticListener({ uiDistDir: fixtureDirectory }),
      );
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const address = server.address();
      if (address === null || typeof address === 'string')
        throw new Error('server did not bind');
      try {
        const response = await request(address.port, requestPath);
        expect(response.statusCode).toBe(statusCode);
        expect(response.body).toBe(contents.get(fileName));
        expect(response.headers['content-type']).toBe(contentType);
        expect(response.headers['cache-control']).toBe(cacheControl);
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        if (fileName === 'index.html') {
          expect(response.headers['content-security-policy']).toBe(
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
          );
        }
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
        fs.rmSync(fixtureDirectory, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ['/v2/missing.js', 404],
    ['/v2/%2e%2e/secret.txt', 404],
    ['/v2/', 404],
  ])('returns %s for %s', async (requestPath, expectedStatus) => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-v2-static-error-'),
    );
    if (requestPath === '/v2/')
      fs.rmSync(path.join(fixtureDirectory, 'index.html'), { force: true });
    const server = http.createServer(
      createConsoleV2UiStaticListener({ uiDistDir: fixtureDirectory }),
    );
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      await expect(request(address.port, requestPath)).resolves.toMatchObject({
        statusCode: expectedStatus,
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('accepts HEAD without returning a response body and rejects other methods', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-v2-static-method-'),
    );
    fs.writeFileSync(path.join(fixtureDirectory, 'index.html'), 'index');
    const server = http.createServer(
      createConsoleV2UiStaticListener({ uiDistDir: fixtureDirectory }),
    );
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      await expect(
        request(address.port, '/v2/', 'HEAD'),
      ).resolves.toMatchObject({ statusCode: 200, body: '' });
      await expect(
        request(address.port, '/v2/', 'POST'),
      ).resolves.toMatchObject({ statusCode: 405 });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('sends a Content-Security-Policy on the entry page that restricts form submission to the same origin', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-v2-static-csp-'),
    );
    fs.writeFileSync(path.join(fixtureDirectory, 'index.html'), 'index');
    const server = http.createServer(
      createConsoleV2UiStaticListener({ uiDistDir: fixtureDirectory }),
    );
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      const response = await request(address.port, '/v2/');
      const policyDirectives = String(
        response.headers['content-security-policy'] ?? '',
      )
        .split(';')
        .map((directive) => directive.trim());
      expect(policyDirectives).toContain("form-action 'self'");
      expect(policyDirectives.join('; ')).not.toContain("'unsafe-inline'");
      expect(policyDirectives).not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^style-src-elem(?:\s|$)/),
          expect.stringMatching(/^style-src-attr(?:\s|$)/),
        ]),
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });
});
