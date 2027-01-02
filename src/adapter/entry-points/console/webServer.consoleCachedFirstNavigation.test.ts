import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startWebServer, stopWebServer } from './webServer';

type ResponseData = { body: Buffer; statusCode: number };

const requestServer = (
  server: http.Server,
  requestPath: string,
): Promise<ResponseData> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: address.port, path: requestPath },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            body: Buffer.concat(chunks),
            statusCode: response.statusCode ?? 0,
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
};

const startAssetServer = async (enabled?: boolean) => {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-cached-first-navigation-'),
  );
  const uiDistDir = path.join(tmpDir, 'ui-dist');
  fs.mkdirSync(uiDistDir, { recursive: true });
  const index = Buffer.from(
    '<!doctype html><html><head><title>Example</title></head><body></body></html>',
  );
  const serviceWorker = Buffer.from(
    'self.addEventListener("fetch", () => undefined);\n',
  );
  fs.writeFileSync(path.join(uiDistDir, 'index.html'), index);
  fs.writeFileSync(path.join(uiDistDir, 'sw.js'), serviceWorker);
  const server = await startWebServer({
    accessToken: 'example-token',
    uiDistDir,
    consoleCachedFirstNavigationEnabled: enabled,
    consoleDataOutputDir: null,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [],
    port: 0,
  });
  return { server, tmpDir, index, serviceWorker };
};

describe('console cached-first navigation assets', () => {
  it('adds the feature flag to the service worker and shell documents when enabled', async () => {
    const { server, tmpDir } = await startAssetServer(true);
    try {
      const serviceWorker = await requestServer(server, '/sw.js');
      expect(serviceWorker.statusCode).toBe(200);
      expect(serviceWorker.body.toString()).toBe(
        'self.__CONSOLE_FEATURE_FLAGS__ = {"consoleCachedFirstNavigation":true};\nself.addEventListener("fetch", () => undefined);\n',
      );
      for (const requestPath of ['/', '/index.html', '/projects/example']) {
        const page = await requestServer(server, requestPath);
        const body = page.body.toString();
        expect(body.match(/<head>/g)).toHaveLength(1);
        expect(body).toContain(
          '<meta name="console-feature-flags" content=\'{"consoleCachedFirstNavigation":true}\'>',
        );
      }
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([undefined, false])(
    'keeps built assets byte-identical when enabled is %s',
    async (enabled) => {
      const { server, tmpDir, index, serviceWorker } =
        await startAssetServer(enabled);
      try {
        for (const [requestPath, expected] of [
          ['/sw.js', serviceWorker],
          ['/', index],
          ['/index.html', index],
        ] as const) {
          const response = await requestServer(server, requestPath);
          expect(response.body.equals(expected)).toBe(true);
          expect(response.body.toString()).not.toContain(
            '__CONSOLE_FEATURE_FLAGS__',
          );
          expect(response.body.toString()).not.toContain(
            'console-feature-flags',
          );
        }
      } finally {
        await stopWebServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );
});
