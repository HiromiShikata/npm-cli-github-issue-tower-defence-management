import * as http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import { createWebServer } from './webServer';

const request = async (
  port: number,
  path: string,
  body: unknown,
  token = 'access-token',
): Promise<{ status: number; body: unknown }> => {
  const encoded = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        port,
        path,
        method: 'POST',
        headers: {
          'x-pv-token': token,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(encoded),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end(encoded);
  });
};

describe('chunk upload web routes', () => {
  it('accepts a valid chunk status request through the web server', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-chunk-route-'));
    const uiDistDir = await mkdtemp(join(tmpdir(), 'console-chunk-ui-'));
    await writeFile(
      join(uiDistDir, 'index.html'),
      '<meta name="tdpm-console-bundle-version" content="test">',
    );
    const server = createWebServer({
      accessToken: 'access-token',
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      resolveGithubToken: () => 'github-token',
      attachmentOutbox: new ConsoleAttachmentOutbox({ directory }),
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('server did not listen');
    try {
      const result = await request(address.port, '/api/upload-chunk-status', {
        pjcode: 'project',
        url: 'https://github.com/example/repository/issues/1',
        fileName: 'screen.png',
        totalBytes: 3,
        uploadKey: 'held-screen',
      });
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ ok: true, receivedBytes: 0, result: null });
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
      await rm(uiDistDir, { recursive: true, force: true });
    }
  });

  it('keeps the current single-request upload route available to an old client', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-legacy-upload-'));
    const uiDistDir = await mkdtemp(join(tmpdir(), 'console-legacy-ui-'));
    await writeFile(
      join(uiDistDir, 'index.html'),
      '<meta name="tdpm-console-bundle-version" content="test">',
    );
    const server = createWebServer({
      accessToken: 'access-token',
      uiDistDir,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      resolveGithubToken: () => 'github-token',
      attachmentOutbox: new ConsoleAttachmentOutbox({ directory }),
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('server did not listen');
    try {
      const result = await request(address.port, '/api/upload', {
        pjcode: 'project',
        url: 'https://github.com/example/repository/issues/1',
        files: [],
      });
      expect(result.status).not.toBe(404);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
      await rm(uiDistDir, { recursive: true, force: true });
    }
  });
});
