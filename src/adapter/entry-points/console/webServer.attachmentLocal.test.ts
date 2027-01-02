import { mkdtemp, rm } from 'node:fs/promises';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import { createWebServer, type WebServerOptions } from './webServer';

const attachmentLocalPath = '/api/attachment-local';

const baseOptions = (
  attachmentOutbox: ConsoleAttachmentOutbox,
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
  attachmentOutbox,
});

const request = async (
  server: ReturnType<typeof createWebServer>,
  path: string,
) => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  return new Promise<{
    status: number;
    contentType: string | undefined;
    body: Buffer;
  }>((resolve, reject) => {
    const req = http.request(
      { port: address.port, path, headers: { 'x-pv-token': 'access-token' } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            contentType: response.headers['content-type'],
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
};

describe('local attachment route', () => {
  it('serves stored attachment bytes for server-attachment placeholders and returns 404 for unknown ids', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-local-'),
    );
    const outbox = new ConsoleAttachmentOutbox({
      directory,
      inlineUploadWaitMs: 0,
    });
    const upload = outbox.storeUpload(
      {
        issueOrPullRequestUrl: 'https://github.com/acme/repo/issues/101',
        fileName: 'screen.png',
        content: Buffer.from('local-image'),
      },
      async () => new Promise<never>(() => undefined),
    );
    const placeholder = (await upload).markdown;
    const id = placeholder.match(/server-attachment:([0-9a-f-]+)/)?.[1];
    if (id === undefined) throw new Error('placeholder id missing');
    const server = createWebServer(baseOptions(outbox));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const stored = await request(server, `${attachmentLocalPath}?id=${id}`);
      expect(stored.status).toBe(200);
      expect(stored.contentType).toBe('image/png');
      expect(stored.body).toEqual(Buffer.from('local-image'));

      const unknown = await request(
        server,
        `${attachmentLocalPath}?id=00000000-0000-0000-0000-000000000000`,
      );
      expect(unknown.status).toBe(404);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
