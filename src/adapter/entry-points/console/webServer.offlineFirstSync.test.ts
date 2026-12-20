import { expect } from '@jest/globals';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

import { startWebServer, stopWebServer } from './webServer';

const accessToken = 'offline-first-sync-test-token';

type TestResponse = {
  statusCode: number;
  body: Buffer;
  headers: http.IncomingHttpHeaders;
};

const requestServer = (
  server: http.Server,
  requestPath: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<TestResponse> => {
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
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks),
            headers: response.headers,
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
};

const writeJson = (dataDir: string, relativePath: string, value: unknown) => {
  const filePath = path.join(dataDir, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
};

describe('console offline-first sync routes', () => {
  let temporaryDirectory: string;
  let dataDirectory: string;
  let server: http.Server;

  beforeEach(async () => {
    temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-offline-first-sync-'),
    );
    dataDirectory = path.join(temporaryDirectory, 'data');
    fs.mkdirSync(dataDirectory, { recursive: true });
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-1', title: 'Initial item' }],
    });
    writeJson(dataDirectory, 'acme/prs/detail/item-1.json', {
      projectItemId: 'item-1',
      body: 'Initial detail',
    });
    server = await startWebServer({
      accessToken,
      uiDistDir: path.join(temporaryDirectory, 'ui-dist'),
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
  });

  afterEach(async () => {
    await stopWebServer(server);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it('returns the complete list snapshot with a numeric revision and every tab', async () => {
    const response = await requestServer(
      server,
      `/projects/acme/lists?k=${accessToken}`,
    );
    const payload: unknown = JSON.parse(response.body.toString('utf8'));
    expect(response.statusCode).toBe(200);
    expect(payload).toEqual({
      revision: expect.any(Number),
      tabs: expect.objectContaining({
        prs: [{ projectItemId: 'item-1', title: 'Initial item' }],
      }),
    });
  });

  it.each([
    ['an old retained revision', 0],
    ['a future revision', 999],
  ])('requires a reset for %s', async (_name, since) => {
    const response = await requestServer(
      server,
      `/projects/acme/lists?since=${since}&k=${accessToken}`,
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body.toString('utf8'))).toEqual({
      revision: expect.any(Number),
      resetRequired: true,
    });
  });

  it('returns only changed and removed rows after a known revision', async () => {
    const first = await requestServer(
      server,
      `/projects/acme/lists?k=${accessToken}`,
    );
    const initialRevision = (
      JSON.parse(first.body.toString('utf8')) as { revision: number }
    ).revision;
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-1', title: 'Changed item' }],
    });
    const response = await requestServer(
      server,
      `/projects/acme/lists?since=${initialRevision}&k=${accessToken}`,
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body.toString('utf8'))).toEqual({
      revision: expect.any(Number),
      resetRequired: false,
      changedRows: [
        {
          tab: 'prs',
          itemId: 'item-1',
          rowRevision: expect.any(Number),
          row: { projectItemId: 'item-1', title: 'Changed item' },
        },
      ],
      removedRows: [],
    });
  });

  it('returns detail pages in projectItemId order and resumes from an opaque cursor', async () => {
    writeJson(dataDirectory, 'acme/prs/detail/item-2.json', {
      projectItemId: 'item-2',
      body: 'Second detail',
    });
    const first = await requestServer(
      server,
      `/projects/acme/details?limit=1&k=${accessToken}`,
    );
    const firstPayload = JSON.parse(first.body.toString('utf8')) as {
      details: Array<{ projectItemId: string }>;
      nextCursor: string | null;
    };
    expect(first.statusCode).toBe(200);
    expect(firstPayload.details.map((detail) => detail.projectItemId)).toEqual([
      'item-1',
    ]);
    expect(firstPayload.nextCursor).toEqual(expect.any(String));

    const second = await requestServer(
      server,
      `/projects/acme/details?limit=1&cursor=${encodeURIComponent(firstPayload.nextCursor ?? '')}&k=${accessToken}`,
    );
    expect(JSON.parse(second.body.toString('utf8'))).toEqual({
      revision: expect.any(Number),
      details: [
        {
          projectItemId: 'item-2',
          revision: expect.any(Number),
          updatedAt: expect.any(String),
          detail: { projectItemId: 'item-2', body: 'Second detail' },
        },
      ],
      nextCursor: null,
    });
  });

  it('limits a details response to 200 KiB unless one record alone exceeds it', async () => {
    writeJson(dataDirectory, 'acme/prs/detail/item-large.json', {
      projectItemId: 'item-large',
      body: 'x'.repeat(210 * 1024),
    });
    const response = await requestServer(
      server,
      `/projects/acme/details?k=${accessToken}`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-console-oversized']).toBe('1');
    expect(JSON.parse(response.body.toString('utf8')).details).toHaveLength(1);
  });

  it.each([
    ['missing', () => undefined],
    [
      'malformed',
      (directory: string) =>
        fs.writeFileSync(path.join(directory, 'acme/prs/list.json'), '{'),
    ],
  ])(
    'returns a JSON 500 for %s source data without a partial payload',
    async (_name, prepare) => {
      if (_name === 'missing') {
        fs.rmSync(path.join(dataDirectory, 'acme/prs/list.json'));
      } else {
        prepare(dataDirectory);
      }
      const response = await requestServer(
        server,
        `/projects/acme/lists?k=${accessToken}`,
      );
      expect(response.statusCode).toBe(500);
      expect(JSON.parse(response.body.toString('utf8'))).toEqual({
        error: expect.any(String),
      });
    },
  );

  it('revalidates the exact representation with a strong ETag and 304', async () => {
    const first = await requestServer(
      server,
      `/projects/acme/lists?k=${accessToken}`,
    );
    const second = await requestServer(
      server,
      `/projects/acme/lists?k=${accessToken}`,
      { 'If-None-Match': String(first.headers.etag) },
    );
    expect(first.headers.etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(first.headers['cache-control']).toBe('private, no-cache');
    expect(second.statusCode).toBe(304);
    expect(second.body.length).toBe(0);
  });
});
