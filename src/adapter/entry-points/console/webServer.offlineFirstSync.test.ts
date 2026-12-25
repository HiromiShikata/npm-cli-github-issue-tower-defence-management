import { expect } from '@jest/globals';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

import { CONSOLE_SYNC_PAGE_BYTE_BUDGET } from './consoleSyncDelivery';
import { CONSOLE_BUNDLE_VERSION_META_NAME } from './consoleBundleVersion';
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
      {
        host: '127.0.0.1',
        port: address.port,
        path: `${requestPath}${requestPath.includes('?') ? '&' : '?'}k=${accessToken}`,
        headers,
      },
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

const writeUiDist = (uiDistDir: string) => {
  fs.mkdirSync(uiDistDir, { recursive: true });
  fs.writeFileSync(
    path.join(uiDistDir, 'index.html'),
    `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="test">`,
  );
};

type ListTabBody = {
  document?: Record<string, unknown>;
  order?: string[];
  upserts: Array<{ id: string; row: unknown }>;
};

type ListsBody = {
  revision: number;
  mode: 'full' | 'delta';
  tabs: Record<string, ListTabBody>;
  removedTabs: string[];
};

type DetailsBody = {
  revision: number;
  mode: 'full' | 'delta' | 'reset';
  details: Array<{ projectItemId: string; revision: number; detail: object }>;
  removedDetails: string[];
  nextOffset: number | null;
};

const isRecordBody = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isListsBody = (value: unknown): value is ListsBody =>
  isRecordBody(value) &&
  typeof value.revision === 'number' &&
  isRecordBody(value.tabs) &&
  Array.isArray(value.removedTabs);

const isDetailsBody = (value: unknown): value is DetailsBody =>
  isRecordBody(value) &&
  typeof value.revision === 'number' &&
  Array.isArray(value.details) &&
  Array.isArray(value.removedDetails);

const parseJsonBody = (response: TestResponse): unknown =>
  JSON.parse(response.body.toString('utf8'));

const parseListsBody = (response: TestResponse): ListsBody => {
  const parsed = parseJsonBody(response);
  if (!isListsBody(parsed)) throw new Error('unexpected lists body');
  return parsed;
};

const parseDetailsBody = (response: TestResponse): DetailsBody => {
  const parsed = parseJsonBody(response);
  if (!isDetailsBody(parsed)) throw new Error('unexpected details body');
  return parsed;
};

const decompressResponseBody = (
  response: TestResponse,
  encoding: 'br' | 'gzip',
): Buffer =>
  encoding === 'br'
    ? zlib.brotliDecompressSync(response.body)
    : zlib.gunzipSync(response.body);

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
      statusOptions: [{ name: 'Todo' }],
    });
    writeJson(dataDirectory, 'acme/prs/detail/item-1.json', {
      projectItemId: 'item-1',
      body: 'Initial detail',
    });
    writeJson(dataDirectory, 'acme/stories/list.json', {
      items: [],
      stories: [{ name: 'Story A' }],
    });
    const uiDistDir = path.join(temporaryDirectory, 'ui-dist');
    writeUiDist(uiDistDir);
    server = await startWebServer({
      accessToken,
      uiDistDir,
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

  it('returns the full lists state with every tab document and its rows in order', async () => {
    const response = await requestServer(server, '/projects/acme/lists');
    expect(response.statusCode).toBe(200);
    const body = parseListsBody(response);
    expect(body.mode).toBe('full');
    expect(typeof body.revision).toBe('number');
    const tabs = body.tabs;
    expect(Object.keys(tabs).sort()).toEqual(['prs', 'stories']);
    expect(tabs.prs.document).toMatchObject({
      statusOptions: [{ name: 'Todo' }],
    });
    expect(tabs.prs.order).toEqual(['item-1']);
    expect(tabs.prs.upserts).toEqual([
      { id: 'item-1', row: { projectItemId: 'item-1', title: 'Initial item' } },
    ]);
    expect(tabs.stories.order).toEqual([]);
  });

  it('returns an empty delta with the same revision when nothing changed', async () => {
    const first = parseListsBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const revision = first.revision;
    const second = await requestServer(
      server,
      `/projects/acme/lists?since=${revision}`,
    );
    expect(parseListsBody(second)).toEqual({
      revision,
      mode: 'delta',
      tabs: {},
      removedTabs: [],
    });
  });

  it('returns only the changed row and the new order after a known revision', async () => {
    const first = parseListsBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const since = first.revision;
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [
        { projectItemId: 'item-1', title: 'Initial item' },
        { projectItemId: 'item-2', title: 'Added item' },
      ],
      statusOptions: [{ name: 'Todo' }],
    });
    const delta = parseListsBody(
      await requestServer(server, `/projects/acme/lists?since=${since}`),
    );
    expect(delta.mode).toBe('delta');
    expect(delta.revision).toBeGreaterThan(since);
    const prs = delta.tabs.prs;
    expect(prs.order).toEqual(['item-1', 'item-2']);
    expect(prs.upserts.map((upsert) => upsert.id)).toEqual(['item-2']);
  });

  it('merges an upsert and a removal from several revisions into one delta', async () => {
    const first = parseListsBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const since = first.revision;
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-1', title: 'Edited once' }],
    });
    await requestServer(server, `/projects/acme/lists?since=${since}`);
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-1', title: 'Edited twice' }],
    });
    const delta = parseListsBody(
      await requestServer(server, `/projects/acme/lists?since=${since}`),
    );
    const prs = delta.tabs.prs;
    expect(prs.order).toBeUndefined();
    expect(prs.upserts).toEqual([
      { id: 'item-1', row: { projectItemId: 'item-1', title: 'Edited twice' } },
    ]);
  });

  it('returns a full state when the requested revision is older than the retained history', async () => {
    const first = parseListsBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const since = first.revision;
    for (let index = 0; index < 205; index += 1) {
      writeJson(dataDirectory, 'acme/prs/list.json', {
        items: [{ projectItemId: 'item-1', title: `Version ${index}` }],
      });
      await requestServer(
        server,
        `/projects/acme/lists?since=${since + index + 1}`,
      );
    }
    const stale = parseListsBody(
      await requestServer(server, `/projects/acme/lists?since=${since}`),
    );
    expect(stale.mode).toBe('full');
  });

  it('keeps revisions strictly increasing through 250 source changes', async () => {
    let previous = parseListsBody(
      await requestServer(server, '/projects/acme/lists'),
    ).revision;
    for (let index = 0; index < 250; index += 1) {
      writeJson(dataDirectory, 'acme/prs/list.json', {
        items: [{ projectItemId: 'item-1', title: `Version ${index}` }],
      });
      const revision = parseListsBody(
        await requestServer(server, '/projects/acme/lists'),
      ).revision;
      expect(revision).toBeGreaterThan(previous);
      previous = revision;
    }
  });

  it.each([
    ['a negative since', '/projects/acme/lists?since=-1'],
    ['a non-numeric since', '/projects/acme/lists?since=abc'],
    ['a non-numeric limit', '/projects/acme/details?since=0&limit=abc'],
    ['a zero limit', '/projects/acme/details?limit=0'],
    ['a limit above the maximum', '/projects/acme/details?limit=501'],
    ['a negative offset', '/projects/acme/details?offset=-1'],
  ])('rejects %s with 400', async (_label, requestPath) => {
    const response = await requestServer(server, requestPath);
    expect(response.statusCode).toBe(400);
  });

  it('pages all details once with offset and nextOffset', async () => {
    for (let index = 2; index <= 5; index += 1) {
      writeJson(dataDirectory, `acme/prs/detail/item-${index}.json`, {
        projectItemId: `item-${index}`,
        body: `Detail ${index}`,
      });
    }
    const seen: string[] = [];
    let offset = 0;
    for (;;) {
      const page = parseDetailsBody(
        await requestServer(
          server,
          `/projects/acme/details?limit=2&offset=${offset}`,
        ),
      );
      seen.push(...page.details.map((detail) => detail.projectItemId));
      if (page.nextOffset === null) break;
      offset = page.nextOffset;
    }
    expect(seen).toEqual(['item-1', 'item-2', 'item-3', 'item-4', 'item-5']);
  });

  it('returns only details changed after since and reports removed details', async () => {
    const first = parseDetailsBody(
      await requestServer(server, '/projects/acme/details'),
    );
    const since = first.revision;
    writeJson(dataDirectory, 'acme/prs/detail/item-1.json', {
      projectItemId: 'item-1',
      body: 'Changed detail',
    });
    fs.rmSync(path.join(dataDirectory, 'acme/prs/detail/item-1.json'));
    writeJson(dataDirectory, 'acme/prs/detail/item-9.json', {
      projectItemId: 'item-9',
      body: 'New',
    });
    const delta = parseDetailsBody(
      await requestServer(server, `/projects/acme/details?since=${since}`),
    );
    expect(delta.mode).toBe('delta');
    expect(delta.details.map((detail) => detail.projectItemId)).toEqual([
      'item-9',
    ]);
    expect(delta.removedDetails).toEqual(['item-1']);
  });

  it('keeps every detail page within the 200 KiB budget unless one record alone exceeds it', async () => {
    const large = 'x'.repeat(60 * 1024);
    for (let index = 0; index < 8; index += 1) {
      writeJson(dataDirectory, `acme/prs/detail/bulk-${index}.json`, {
        projectItemId: `bulk-${index}`,
        body: large,
      });
    }
    writeJson(dataDirectory, 'acme/prs/detail/huge.json', {
      projectItemId: 'zz-huge',
      body: 'y'.repeat(CONSOLE_SYNC_PAGE_BYTE_BUDGET + 1024),
    });
    let offset = 0;
    for (;;) {
      const response = await requestServer(
        server,
        `/projects/acme/details?limit=500&offset=${offset}`,
      );
      expect(response.statusCode).toBe(200);
      const page = parseDetailsBody(response);
      const pageIsOversized = response.headers['x-console-oversized'] === '1';
      if (!pageIsOversized) {
        expect(response.body.length).toBeLessThanOrEqual(
          CONSOLE_SYNC_PAGE_BYTE_BUDGET,
        );
      } else {
        expect(page.details.length).toBe(1);
      }
      if (page.nextOffset === null) break;
      offset = page.nextOffset;
    }
  });

  it.each([
    '/projects/acme/lists',
    '/projects/acme/details',
  ])(
    'keeps the identity %s response uncompressed with its cache headers',
    async (requestPath) => {
      const expectedIdentity = await requestServer(server, requestPath);
      const response = await requestServer(server, requestPath);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-encoding']).toBeUndefined();
      expect(response.headers['cache-control']).toBe('private, no-cache');
      expect(response.body).toEqual(expectedIdentity.body);
    },
  );

  it.each([
    '/projects/acme/lists',
    '/projects/acme/details',
  ])(
    'compresses and preserves the JSON body for %s when accepted',
    async (requestPath) => {
      const identity = await requestServer(server, requestPath);
      const encoded = await requestServer(server, requestPath, {
        'Accept-Encoding': 'gzip, deflate, br',
      });
      const encoding = encoded.headers['content-encoding'];
      expect(encoding === 'br' || encoding === 'gzip').toBe(true);
      expect(encoded.headers.vary).toContain('Accept-Encoding');
      expect(
        decompressResponseBody(encoded, encoding as 'br' | 'gzip'),
      ).toEqual(identity.body);
      expect(encoded.headers['cache-control']).toBe('private, no-cache');
    },
  );

  it.each([
    { requestPath: '/projects/acme/lists', acceptEncoding: undefined },
    { requestPath: '/projects/acme/details', acceptEncoding: undefined },
    { requestPath: '/projects/acme/lists', acceptEncoding: 'gzip' },
    { requestPath: '/projects/acme/details', acceptEncoding: 'gzip' },
  ])(
    'returns 304 for an unchanged $requestPath request with its $acceptEncoding ETag',
    async ({ requestPath, acceptEncoding }) => {
      const first = await requestServer(
        server,
        requestPath,
        acceptEncoding === undefined
          ? {}
          : { 'Accept-Encoding': acceptEncoding },
      );
      const second = await requestServer(
        server,
        requestPath,
        acceptEncoding === undefined
          ? { 'If-None-Match': String(first.headers.etag) }
          : {
              'Accept-Encoding': acceptEncoding,
              'If-None-Match': String(first.headers.etag),
            },
      );
      expect(first.headers.etag).toBeDefined();
      if (acceptEncoding !== undefined) {
        expect(first.headers['content-encoding']).toBe('gzip');
      } else {
        expect(first.headers['content-encoding']).toBeUndefined();
      }
      expect(second.statusCode).toBe(304);
      expect(second.body.length).toBe(0);
      expect(second.headers.etag).toBe(first.headers.etag);
      expect(second.headers['cache-control']).toBe('private, no-cache');
    },
  );

  it.each([
    {
      requestPath: '/projects/acme/lists',
      writeOversizedSource: (directory: string) => {
        fs.rmSync(path.join(directory, 'acme/prs/list.json'));
        fs.rmSync(path.join(directory, 'acme/stories/list.json'));
        writeJson(directory, 'acme/prs/list.json', {
          items: [
            {
              projectItemId: 'oversized-list-item',
              body: 'x'.repeat(CONSOLE_SYNC_PAGE_BYTE_BUDGET + 1024),
            },
          ],
        });
      },
    },
    {
      requestPath: '/projects/acme/details',
      writeOversizedSource: (directory: string) => {
        fs.rmSync(path.join(directory, 'acme/prs/detail/item-1.json'));
        writeJson(directory, 'acme/prs/detail/oversized-detail.json', {
          projectItemId: 'oversized-detail',
          body: 'y'.repeat(CONSOLE_SYNC_PAGE_BYTE_BUDGET + 1024),
        });
      },
    },
  ])(
    'preserves X-Console-Oversized for compressed $requestPath responses',
    async ({ requestPath, writeOversizedSource }) => {
      writeOversizedSource(dataDirectory);
      const response = await requestServer(server, requestPath, {
        'Accept-Encoding': 'gzip',
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-console-oversized']).toBe('1');
      expect(response.headers['content-encoding']).toBe('gzip');
      expect(response.headers.vary).toContain('Accept-Encoding');
    },
  );

  it('answers an unchanged request with 304 for the same entity tag', async () => {
    const first = await requestServer(server, '/projects/acme/lists');
    const etag = String(first.headers.etag);
    expect(typeof etag).toBe('string');
    const second = await requestServer(server, '/projects/acme/lists', {
      'If-None-Match': etag,
    });
    expect(second.statusCode).toBe(304);
    expect(second.body.length).toBe(0);
  });

  it('does not expose the source directory in a malformed-source 500 response', async () => {
    fs.writeFileSync(
      path.join(dataDirectory, 'acme/prs/list.json'),
      '{not json',
    );
    const response = await requestServer(server, '/projects/acme/lists');
    expect(response.statusCode).toBe(500);
    expect(response.body.toString('utf8')).not.toContain(dataDirectory);
  });

  it('requires the access token for the sync routes', async () => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('no port');
    const response = await new Promise<number>((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port: address.port, path: '/projects/acme/lists' },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      request.on('error', reject);
      request.end();
    });
    expect(response).toBe(401);
  });

  it('keeps a small delta across an HTTP server restart', async () => {
    const restartDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-restart-delta-'),
    );
    const restartData = path.join(restartDirectory, 'data');
    const actionStore = path.join(restartDirectory, 'actions');
    fs.mkdirSync(restartData, { recursive: true });
    const stories = Object.fromEntries(
      Array.from({ length: 60 }, (_value, index) => [
        `story-${index}`,
        { title: `Story ${index}`, items: [] },
      ]),
    );
    writeJson(restartData, 'example-project/prs/list.json', {
      items: [{ projectItemId: 'row-1', title: 'before' }],
    });
    writeJson(restartData, 'example-project/stories/list.json', {
      items: [],
      stories,
    });
    const options = {
      accessToken,
      uiDistDir: path.join(restartDirectory, 'ui-dist'),
      consoleDataOutputDir: restartData,
      consoleActionStoreDir: actionStore,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    };
    writeUiDist(options.uiDistDir);
    let restartedServer: http.Server | null = null;
    try {
      const firstServer = await startWebServer(options);
      const first = parseListsBody(
        await requestServer(firstServer, '/projects/example-project/lists'),
      );
      await stopWebServer(firstServer);
      writeJson(restartData, 'example-project/prs/list.json', {
        items: [{ projectItemId: 'row-1', title: 'after restart' }],
      });
      restartedServer = await startWebServer(options);
      const response = await requestServer(
        restartedServer,
        `/projects/example-project/lists?since=${first.revision}`,
      );
      const delta = parseListsBody(response);
      expect(delta.mode).toBe('delta');
      expect(response.body.length).toBeLessThan(50_000);
      expect(delta.tabs.prs.upserts).toEqual([
        {
          id: 'row-1',
          row: { projectItemId: 'row-1', title: 'after restart' },
        },
      ]);
    } finally {
      if (restartedServer !== null) await stopWebServer(restartedServer);
      fs.rmSync(restartDirectory, { recursive: true, force: true });
    }
  });

  it('stops after a state-changing request has persisted its sync state', async () => {
    const stopDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-stop-sync-'),
    );
    const stopDataDirectory = path.join(stopDirectory, 'data');
    const stopUiDistDirectory = path.join(stopDirectory, 'ui-dist');
    fs.mkdirSync(stopDataDirectory, { recursive: true });
    writeJson(stopDataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-1', title: 'Initial item' }],
    });
    writeUiDist(stopUiDistDirectory);
    const stopServer = await startWebServer({
      accessToken,
      uiDistDir: stopUiDistDirectory,
      consoleDataOutputDir: stopDataDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    const originalRename = fs.promises.rename.bind(fs.promises);
    let releaseRename = (): void => {
      throw new Error('rename release was not initialized');
    };
    const renameStarted = new Promise<void>((resolve) => {
      jest.spyOn(fs.promises, 'rename').mockImplementation(async (...args) => {
        resolve();
        await new Promise<void>((renameResolve) => {
          releaseRename = renameResolve;
        });
        return originalRename(...args);
      });
    });
    try {
      await requestServer(stopServer, '/projects/acme/lists');
      await renameStarted;
      const stopping = stopWebServer(stopServer);
      let stopSettled = false;
      void stopping.then(() => {
        stopSettled = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopSettled).toBe(false);
      releaseRename();
      await stopping;
      expect(
        fs.existsSync(
          path.join(stopDataDirectory, 'console-sync-state', 'state.json'),
        ),
      ).toBe(true);
    } finally {
      jest.restoreAllMocks();
      if (stopServer.listening) await stopWebServer(stopServer);
      fs.rmSync(stopDirectory, { recursive: true, force: true });
    }
  });
});
