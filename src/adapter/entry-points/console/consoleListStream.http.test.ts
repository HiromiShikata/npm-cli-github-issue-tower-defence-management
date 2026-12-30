import { expect } from '@jest/globals';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

import {
  createConsoleSyncService,
  type ConsoleSyncService,
} from './consoleSyncDelivery';
import {
  hasOpenListStream,
  openConsoleListStream,
} from './consoleListStreamHub';
import { startWebServer, stopWebServer } from './webServer';

const accessToken = 'console-list-stream-test-token';

type TestResponse = {
  statusCode: number;
  body: string;
  headers: http.IncomingHttpHeaders;
};

type StreamConnection = {
  request: http.ClientRequest;
  response: http.IncomingMessage;
  waitFor: (
    predicate: (body: string) => boolean,
    timeoutMs?: number,
  ) => Promise<string>;
  close: () => void;
  body: () => string;
};

type ListBody = {
  revision: number;
  mode: string;
  tabs: Record<string, unknown>;
  removedTabs: string[];
};

const isListBody = (value: unknown): value is ListBody =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'revision' in value &&
  typeof value.revision === 'number' &&
  'tabs' in value &&
  typeof value.tabs === 'object' &&
  value.tabs !== null &&
  !Array.isArray(value.tabs) &&
  'removedTabs' in value &&
  Array.isArray(value.removedTabs);

const parseListBody = (response: TestResponse): ListBody => {
  const parsed: unknown = JSON.parse(response.body);
  if (!isListBody(parsed)) throw new Error('unexpected lists response');
  return parsed;
};

const writeJson = (
  dataDirectory: string,
  relativePath: string,
  value: unknown,
): void => {
  const filePath = path.join(dataDirectory, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
};

const writeUiDist = (directory: string): void => {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'index.html'), '<!doctype html>');
};

const serverPort = (server: http.Server): number => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on TCP');
  }
  return address.port;
};

const requestServer = (
  server: http.Server,
  requestPath: string,
  token = accessToken,
  headers: http.OutgoingHttpHeaders = {},
): Promise<TestResponse> =>
  new Promise((resolve, reject) => {
    const query =
      token.length === 0
        ? ''
        : `${requestPath.includes('?') ? '&' : '?'}k=${token}`;
    const request = http.request(
      {
        host: '127.0.0.1',
        port: serverPort(server),
        path: `${requestPath}${query}`,
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: response.headers,
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });

const connectStream = async (
  server: http.Server,
  requestPath: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<StreamConnection> => {
  const connection = await new Promise<{
    request: http.ClientRequest;
    response: http.IncomingMessage;
  }>((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: serverPort(server),
        path: `${requestPath}${requestPath.includes('?') ? '&' : '?'}k=${accessToken}`,
        headers,
      },
      (response) => resolve({ request, response }),
    );
    request.on('error', reject);
    request.end();
  });
  let body = '';
  const waiters: Array<{
    predicate: (body: string) => boolean;
    resolve: (body: string) => void;
  }> = [];
  connection.response.setEncoding('utf8');
  connection.response.on('data', (chunk: string) => {
    body += chunk;
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      if (waiters[index].predicate(body)) {
        const waiter = waiters.splice(index, 1)[0];
        waiter.resolve(body);
      }
    }
  });
  const waitFor = (
    predicate: (value: string) => boolean,
    timeoutMs = 1200,
  ): Promise<string> =>
    new Promise((resolve, reject) => {
      if (predicate(body)) {
        resolve(body);
        return;
      }
      const timeout = setTimeout(() => {
        const index = waiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`stream timeout after ${timeoutMs}ms: ${body}`));
      }, timeoutMs);
      waiters.push({
        predicate: (value) => {
          if (!predicate(value)) return false;
          clearTimeout(timeout);
          return true;
        },
        resolve,
      });
    });
  return {
    ...connection,
    waitFor,
    close: () => connection.request.destroy(),
    body: () => body,
  };
};

const frameTexts = (body: string): string[] =>
  body.split('\n\n').filter((frame) => frame.length > 0);

const frameJson = (frame: string): unknown => {
  const data = frame.split('\n').find((line) => line.startsWith('data: '));
  if (data === undefined) throw new Error('frame has no data');
  return JSON.parse(data.slice('data: '.length));
};

const waitForClose = (response: http.IncomingMessage): Promise<void> =>
  new Promise((resolve) => {
    if (response.closed) resolve();
    else response.once('close', () => resolve());
  });

const waitUntil = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition was not met');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('console V1 list stream', () => {
  let temporaryDirectory: string;
  let dataDirectory: string;
  let server: http.Server;

  beforeEach(async () => {
    temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-list-stream-'),
    );
    dataDirectory = path.join(temporaryDirectory, 'data');
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-1', title: 'Initial item' }],
    });
    writeJson(dataDirectory, 'other/prs/list.json', {
      items: [{ projectItemId: 'other-1', title: 'Other item' }],
    });
    const uiDistDirectory = path.join(temporaryDirectory, 'ui-dist');
    writeUiDist(uiDistDirectory);
    server = await startWebServer({
      accessToken,
      uiDistDir: uiDistDirectory,
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
  });

  afterEach(async () => {
    if (server.listening) await stopWebServer(server);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it('refuses unauthenticated streams without list data', async () => {
    const response = await requestServer(
      server,
      '/projects/acme/lists/stream',
      '',
    );
    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain('Initial item');
  });

  it('answers 500 when the server has no list data directory', async () => {
    const withoutData = await startWebServer({
      accessToken,
      uiDistDir: path.join(temporaryDirectory, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
    const response = await requestServer(
      withoutData,
      '/projects/acme/lists/stream',
    );
    await stopWebServer(withoutData);
    expect(response.statusCode).toBe(500);
  });

  it('answers like the lists endpoint when the project has no list source', async () => {
    const response = await requestServer(
      server,
      '/projects/missing/lists/stream',
    );
    expect(response.statusCode).toBe(500);
    expect(hasOpenListStream('missing')).toBe(false);
  });

  it.each(['abc', '-1', '1.5'])(
    'answers 400 like the lists endpoint for since=%s',
    async (since) => {
      const lists = await requestServer(
        server,
        `/projects/acme/lists?since=${since}`,
      );
      const stream = await requestServer(
        server,
        `/projects/acme/lists/stream?since=${since}`,
      );
      expect(stream.statusCode).toBe(400);
      expect(JSON.parse(stream.body)).toEqual(JSON.parse(lists.body));
      expect(hasOpenListStream('acme')).toBe(false);
    },
  );

  it('keeps the stream open on an unreadable list and sends the next valid one', async () => {
    const current = parseListBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const stream = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${current.revision}`,
    );
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    fs.writeFileSync(path.join(dataDirectory, 'acme/prs/list.json'), '{');
    await waitUntil(() => errors.mock.calls.length > 0);
    expect(frameTexts(stream.body())).toEqual([]);
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-9', title: 'Recovered item' }],
    });
    await stream.waitFor((value) => value.includes('Recovered item'));
    errors.mockRestore();
    stream.close();
  });

  it('sends a patch whose data equals the lists endpoint response', async () => {
    const lists = await requestServer(server, '/projects/acme/lists');
    const expected = parseListBody(lists);
    const stream = await connectStream(server, '/projects/acme/lists/stream');
    const body = await stream.waitFor((value) => value.includes('\n\n'));
    expect(stream.response.statusCode).toBe(200);
    expect(stream.response.headers['content-type']).toBe(
      'text/event-stream; charset=utf-8',
    );
    expect(stream.response.headers['cache-control']).toBe('no-store');
    const frame = frameTexts(body)[0];
    expect(frame).toBe(
      `id: ${expected.revision}\nevent: patch\ndata: ${JSON.stringify(expected)}`,
    );
    expect(frameJson(frame)).toEqual(expected);
    stream.close();
  });

  it('sends removed and added items, then only later deltas after reconnect', async () => {
    const initial = parseListBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const first = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${initial.revision}`,
    );
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-2', title: 'Added item' }],
    });
    const firstBody = await first.waitFor(
      (value) => frameTexts(value).length >= 1,
    );
    const firstFrame = frameTexts(firstBody)[0];
    const firstPayload = frameJson(firstFrame);
    expect(firstPayload).toEqual(
      parseListBody(
        await requestServer(
          server,
          `/projects/acme/lists?since=${initial.revision}`,
        ),
      ),
    );
    first.close();
    const firstRevision = parseInt(firstFrame.split('\n')[0].slice(4), 10);
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'item-2', title: 'Changed later' }],
    });
    const second = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${firstRevision}`,
    );
    const secondBody = await second.waitFor((value) => value.includes('\n\n'));
    expect(frameJson(frameTexts(secondBody)[0])).toEqual(
      parseListBody(
        await requestServer(
          server,
          `/projects/acme/lists?since=${firstRevision}`,
        ),
      ),
    );
    expect(JSON.stringify(frameJson(frameTexts(secondBody)[0]))).not.toContain(
      'Added item',
    );
    second.close();
  });

  it('does not send a frame when the client is already current', async () => {
    const current = parseListBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const stream = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${current.revision}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    stream.close();
    expect(frameTexts(stream.body())).toEqual([]);
  });

  it.each([
    ['older', 0, 'since is older than the retained history'],
    ['ahead', Number.MAX_SAFE_INTEGER, 'since is ahead of the latest revision'],
  ])('ends with the %s resync reason', async (_name, since, reason) => {
    const stream = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${since}`,
    );
    const body = await stream.waitFor((value) => value.includes('\n\n'));
    const frame = frameTexts(body)[0];
    expect(frame.startsWith('event: resync\ndata: ')).toBe(true);
    expect(frameJson(frame)).toEqual({
      latestRevision: expect.any(Number),
      reason,
    });
    await waitForClose(stream.response);
  });

  it('delivers a rename from another OS process within one second', async () => {
    const current = parseListBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const stream = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${current.revision}`,
    );
    const target = path.join(dataDirectory, 'acme/prs/list.json');
    const temporary = `${target}.child.tmp`;
    const child = spawn(process.execPath, [
      '-e',
      'require("fs").writeFileSync(process.argv[1], process.argv[3]); require("fs").renameSync(process.argv[1], process.argv[2])',
      temporary,
      target,
      JSON.stringify({
        items: [{ projectItemId: 'item-3', title: 'Child item' }],
      }),
    ]);
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`child exited ${code}`)),
      );
    });
    const body = await stream.waitFor(
      (value) => value.includes('Child item'),
      1000,
    );
    expect(body).toContain('Child item');
    stream.close();
  });

  it('coalesces a locked burst into one frame after the lock is released', async () => {
    const current = parseListBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const stream = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${current.revision}`,
    );
    const lock = path.join(dataDirectory, 'acme/.console-list-write.lock');
    fs.writeFileSync(lock, 'lock');
    for (let index = 0; index < 3; index += 1) {
      writeJson(dataDirectory, 'acme/prs/list.json', {
        items: [
          { projectItemId: `item-${index + 2}`, title: `Burst ${index}` },
        ],
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(frameTexts(stream.body())).toHaveLength(0);
    fs.rmSync(lock);
    const body = await stream.waitFor((value) => value.includes('Burst 2'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(frameTexts(body)).toHaveLength(1);
    stream.close();
  });

  it('tracks disconnects, isolates projects, and closes streams on shutdown', async () => {
    const acme = parseListBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const other = parseListBody(
      await requestServer(server, '/projects/other/lists'),
    );
    const acmeStream = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${acme.revision}`,
    );
    const otherStream = await connectStream(
      server,
      `/projects/other/lists/stream?since=${other.revision}`,
    );
    expect(hasOpenListStream('acme')).toBe(true);
    expect(hasOpenListStream('other')).toBe(true);
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: [{ projectItemId: 'acme-2', title: 'Acme only' }],
    });
    const acmeBody = await acmeStream.waitFor((value) =>
      value.includes('Acme only'),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(acmeBody).toContain('Acme only');
    expect(otherStream.response.readableEnded).toBe(false);
    acmeStream.close();
    await waitUntil(() => !hasOpenListStream('acme'));
    expect(hasOpenListStream('other')).toBe(true);
    const stopped = stopWebServer(server);
    await Promise.all([stopped, waitForClose(otherStream.response)]);
    expect(otherStream.response.destroyed).toBe(true);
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

  it('limits one browser to four streams and frees a slot after disconnect', async () => {
    const current = parseListBody(
      await requestServer(server, '/projects/acme/lists'),
    );
    const headers = { 'user-agent': 'same-browser' };
    const streams = await Promise.all(
      Array.from({ length: 4 }, () =>
        connectStream(
          server,
          `/projects/acme/lists/stream?since=${current.revision}`,
          headers,
        ),
      ),
    );
    const fifth = await requestServer(
      server,
      `/projects/acme/lists/stream?since=${current.revision}`,
      accessToken,
      headers,
    );
    expect(fifth.statusCode).toBe(503);
    expect(fifth.headers['retry-after']).toBeDefined();
    streams[0].close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const replacement = await connectStream(
      server,
      `/projects/acme/lists/stream?since=${current.revision}`,
      headers,
    );
    expect(replacement.response.statusCode).toBe(200);
    replacement.close();
    streams.slice(1).forEach((stream) => stream.close());
  });
});

describe('console list stream hub backpressure', () => {
  it('destroys a client that remains undrained', async () => {
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-list-stream-stalled-'),
    );
    const dataDirectory = path.join(temporaryDirectory, 'data');
    writeJson(dataDirectory, 'acme/prs/list.json', {
      items: Array.from({ length: 10000 }, (_value, index) => ({
        projectItemId: `item-${index}`,
        title: 'x'.repeat(500),
      })),
    });
    const syncService: ConsoleSyncService = createConsoleSyncService(
      Date.now(),
      null,
    );
    const server = http.createServer((request, response) => {
      openConsoleListStream({
        response,
        pjcode: 'acme',
        since: null,
        dataDirectory,
        syncService,
        browserKey: 'stalled-browser',
        stalledClientTimeoutMs: 50,
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    const request = http.get({
      host: '127.0.0.1',
      port: serverPort(server),
      path: '/',
    });
    const requestErrors: string[] = [];
    request.on('error', (error) => requestErrors.push(error.message));
    request.on('response', (response) => response.pause());
    await waitUntil(() => hasOpenListStream('acme'));
    await waitUntil(() => !hasOpenListStream('acme'));
    request.destroy();
    expect(requestErrors.filter((m) => m !== 'socket hang up')).toEqual([]);
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });
});
