import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createWebServer } from './webServer';

const request = (port: number, requestPath: string) =>
  new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: requestPath }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      })
      .on('error', reject);
  });

describe('createWebServer V2 routing', () => {
  it('serves V1 and V2 UI while preserving the V1 project route', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const server = createWebServer({
      accessToken: 'test-token',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      await expect(request(address.port, '/')).resolves.toMatchObject({
        statusCode: 200,
        body: 'v1-index',
      });
      await expect(request(address.port, '/v2/')).resolves.toMatchObject({
        statusCode: 200,
        body: 'v2-index',
      });
      await expect(
        request(address.port, '/v2/projects/abc/todo'),
      ).resolves.toMatchObject({ statusCode: 200, body: 'v2-index' });
      await expect(
        request(address.port, '/projects/abc/todo-by-human'),
      ).resolves.toMatchObject({ statusCode: 200, body: 'v1-index' });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });
});
