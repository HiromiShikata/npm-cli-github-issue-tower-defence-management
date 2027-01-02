import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createConsoleV2NodeHttpServer,
  consoleV2WaitMilliseconds,
} from './consoleV2NodeHttpServer';
import { createConsoleV2HttpHandler } from './consoleV2HttpHandler';
import { createNodeFsConsoleDurableFileSystem } from '../repository/nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleChangeLogRepository } from '../repository/nodeFsConsoleChangeLogRepository';
import { createNodeFsConsoleProjectItemRecordRepository } from '../repository/nodeFsConsoleProjectItemRecordRepository';
import { createNodeFsConsoleOperationLedgerRepository } from '../repository/nodeFsConsoleOperationLedgerRepository';
import { createNodeFsConsoleStoryRecordRepository } from '../repository/nodeFsConsoleStoryRecordRepository';
import { createNodeFsConsoleProjectRecordRepository } from '../repository/nodeFsConsoleProjectRecordRepository';
import { consoleChangeLogAppendProjectItemChanges } from '../../usecase/consoleChangeLogAppendProjectItemChanges';
import { consoleChangeLogReadFullSnapshot } from '../../usecase/consoleChangeLogReadFullSnapshot';
import { consoleChangeLogReadChangesAfter } from '../../usecase/consoleChangeLogReadChangesAfter';
import { consoleOperationApply } from '../../usecase/consoleOperationApply';
import type { ConsoleV2HttpResponse } from './consoleV2HttpRequest';
import type {
  ConsoleOperation,
  ConsoleOperationOutcome,
} from '../../domain/consoleOperation';
import type { ConsoleOperationDispatcher } from '../../usecase/adapter-interface/consoleOperationApplier';
import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleProjectItemSource } from '../../usecase/adapter-interface/consoleProjectItemSource';

const listen = async (server: http.Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server did not bind to a port');
  return address.port;
};

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === code;

const isAsymmetricMatcher = (value: unknown): value is jest.AsymmetricMatcher =>
  typeof value === 'object' &&
  value !== null &&
  'asymmetricMatch' in value &&
  typeof value.asymmetricMatch === 'function';

const stringContaining = (value: string): jest.AsymmetricMatcher => {
  const matcher: unknown = expect.stringContaining(value);
  if (!isAsymmetricMatcher(matcher))
    throw new Error('expected an asymmetric matcher');
  return matcher;
};

const streamUntil = (
  port: number,
  pathName: string,
  headers: Record<string, string>,
  marker: string,
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> =>
  new Promise((resolve, reject) => {
    const clientRequest = http.request(
      { host: '127.0.0.1', port, path: pathName, method: 'GET', headers },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
          if (body.includes(marker)) {
            response.destroy();
            resolve({
              statusCode: response.statusCode ?? 0,
              headers: response.headers,
              body,
            });
          }
        });
        response.on('error', reject);
      },
    );
    clientRequest.on('error', (error) => {
      if (!hasErrorCode(error, 'ECONNRESET')) reject(error);
    });
    clientRequest.end();
  });

const request = (
  port: number,
  pathName: string,
  method = 'GET',
  headers: Record<string, string> = {},
  body = '',
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> =>
  new Promise((resolve, reject) => {
    const clientRequest = http.request(
      { host: '127.0.0.1', port, path: pathName, method, headers },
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
    clientRequest.end(body);
  });

describe('createConsoleV2NodeHttpServer', () => {
  let server: http.Server;

  afterEach(async () => {
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
  });

  it('writes JSON, text, and event stream responses with the required headers', async () => {
    const responses: ConsoleV2HttpResponse[] = [
      { kind: 'json', statusCode: 200, body: { value: 'example' } },
      { kind: 'text', statusCode: 401, body: 'Unauthorized' },
      {
        kind: 'eventStream',
        statusCode: 200,
        start: async (write: (chunk: string) => void) => {
          write('id: 1\nevent: patch\ndata: {}\n\n');
        },
      },
    ];
    const handle = jest.fn().mockImplementation(async () => responses.shift());
    server = createConsoleV2NodeHttpServer({
      handle,
      logError: jest.fn(),
      accessToken: 'secret-token',
    });
    const port = await listen(server);

    const json = await request(port, '/json');
    expect(json.statusCode).toBe(200);
    expect(json.headers['content-type']).toBe(
      'application/json; charset=utf-8',
    );
    expect(json.headers['cache-control']).toBe('no-store');
    expect(json.body).toBe('{"value":"example"}');

    const text = await request(port, '/text');
    expect(text.statusCode).toBe(401);
    expect(text.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(text.body).toBe('Unauthorized');

    const stream = await request(port, '/stream');
    expect(stream.statusCode).toBe(200);
    expect(stream.headers['content-type']).toBe(
      'text/event-stream; charset=utf-8',
    );
    expect(stream.headers['cache-control']).toBe('no-store');
    expect(stream.body).toBe('id: 1\nevent: patch\ndata: {}\n\n');
  });

  it('logs thrown handlers and returns an internal JSON error', async () => {
    const error = new Error('example handler failure');
    const logError = jest.fn();
    server = createConsoleV2NodeHttpServer({
      handle: jest.fn().mockRejectedValue(error),
      logError,
      accessToken: 'secret-token',
    });
    const port = await listen(server);
    await expect(request(port, '/failure')).resolves.toMatchObject({
      statusCode: 500,
      body: '{"error":"internal"}',
    });
    expect(logError).toHaveBeenCalledWith(error);
  });

  it('writes every chunk of a stream response body in order', async () => {
    const encoder = new TextEncoder();
    server = createConsoleV2NodeHttpServer({
      handle: jest.fn().mockResolvedValue({
        kind: 'stream',
        statusCode: 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('first '));
            controller.enqueue(encoder.encode('second'));
            controller.close();
          },
        }),
      }),
      logError: jest.fn(),
      accessToken: 'secret-token',
    });
    const port = await listen(server);
    await expect(request(port, '/stream-body')).resolves.toMatchObject({
      statusCode: 200,
      body: 'first second',
    });
  });

  it('aborts the stream signal when the client closes the connection', async () => {
    let streamSignal: AbortSignal | undefined;
    server = createConsoleV2NodeHttpServer({
      handle: async () => ({
        kind: 'eventStream',
        statusCode: 200,
        start: async (_write: (chunk: string) => void, signal: AbortSignal) => {
          streamSignal = signal;
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
        },
      }),
      logError: jest.fn(),
      accessToken: 'secret-token',
    });
    const port = await listen(server);
    await new Promise<void>((resolve, reject) => {
      const clientRequest = http.get(
        { host: '127.0.0.1', port, path: '/stream' },
        (response) => {
          response.once('data', () => {
            response.destroy();
            resolve();
          });
          setTimeout(() => {
            response.destroy();
            resolve();
          }, 100);
        },
      );
      clientRequest.on('error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(streamSignal?.aborted).toBe(true);
  });

  it.each([undefined, 'wrong-token'])(
    'returns 401 before an unauthenticated chunked body is ended (%s)',
    async (token) => {
      const handle = createConsoleV2HttpHandler({
        accessToken: 'secret-token',
        readChangesAfter: jest.fn(),
        readFullSnapshot: jest.fn(),
        streamPollIntervalMilliseconds: 10,
        waitMilliseconds: jest.fn(),
        logError: jest.fn(),
        operationApply: jest.fn(),
      });
      server = createConsoleV2NodeHttpServer({
        handle,
        logError: jest.fn(),
        accessToken: 'secret-token',
      });
      const port = await listen(server);
      await new Promise<void>((resolve, reject) => {
        const clientRequest = http.request({
          host: '127.0.0.1',
          port,
          path: '/v2/api/projects/example/operations',
          method: 'POST',
          headers:
            token === undefined
              ? { 'transfer-encoding': 'chunked' }
              : { 'transfer-encoding': 'chunked', 'x-pv-token': token },
        });
        const failureTimer = setTimeout(() => {
          clientRequest.destroy();
          reject(new Error('unauthenticated request waited for its body'));
        }, 200);
        clientRequest.on('error', (error) => {
          clearTimeout(failureTimer);
          reject(error);
        });
        clientRequest.write('{"operationId":"partial"}');
        clientRequest.on('response', (response) => {
          expect(response.statusCode).toBe(401);
          clearTimeout(failureTimer);
          response.resume();
          response.once('end', () => {
            clientRequest.destroy();
            resolve();
          });
        });
      });
    },
  );
});

describe('consoleV2WaitMilliseconds', () => {
  it('resolves after a delay and immediately for an aborted signal', async () => {
    const startedAt = Date.now();
    await consoleV2WaitMilliseconds(15, new AbortController().signal);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(10);

    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(
      consoleV2WaitMilliseconds(1000, alreadyAborted.signal),
    ).resolves.toBeUndefined();

    const abortDuringWait = new AbortController();
    const promise = consoleV2WaitMilliseconds(1000, abortDuringWait.signal);
    abortDuringWait.abort();
    await expect(promise).resolves.toBeUndefined();
  });
});

describe('real file-backed console V2 HTTP integration', () => {
  let temporaryDirectory: string;
  let server: http.Server;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'console-v2-http-'),
    );
  });

  afterEach(async () => {
    if (server?.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it('serves snapshots, changes, patches, reconnects, resyncs, and rejects unauthenticated requests', async () => {
    const fakeItems: ConsoleProjectItem[] = [
      {
        projectItemId: 'item-1',
        kind: 'Issue',
        number: 1,
        title: 'Example item',
        status: 'Todo',
        storyOptionId: null,
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        updatedAt: '2026-12-24T00:00:00.000Z',
        isClosed: false,
        assigneeLogins: [],
        dependedIssueUrls: [],
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
      },
    ];
    const project = {
      pjcode: 'example-project',
      name: 'Project',
      githubProjectUrl: 'https://github.com/users/owner/projects/1',
    };
    const stories: {
      storyOptionId: string;
      name: string;
      color: string;
      description: string;
      order: number;
    }[] = [];
    const fileSystem = createNodeFsConsoleDurableFileSystem();
    const changeLogRepository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: temporaryDirectory,
      fileSystem,
    });
    const storyRecordRepository = createNodeFsConsoleStoryRecordRepository({
      baseDirectory: temporaryDirectory,
      fileSystem,
    });
    const projectRecordRepository = createNodeFsConsoleProjectRecordRepository({
      baseDirectory: temporaryDirectory,
      fileSystem,
    });
    const projectItemRecordRepository =
      createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: temporaryDirectory,
        fileSystem,
      });
    const projectItemSource: ConsoleProjectItemSource = {
      readCurrent: jest.fn().mockResolvedValue({
        kind: 'found',
        project,
        stories,
        projectItems: fakeItems,
      }),
    };
    const append = consoleChangeLogAppendProjectItemChanges(
      {
        changeLogRepository,
        projectItemRecordRepository,
        storyRecordRepository,
        projectRecordRepository,
        projectItemSource,
      },
      2,
    );
    const readFullSnapshot = consoleChangeLogReadFullSnapshot(
      {
        changeLogRepository,
        projectItemRecordRepository,
        storyRecordRepository,
        projectRecordRepository,
        projectItemSource,
      },
      2,
    );
    const readChangesAfter = consoleChangeLogReadChangesAfter(
      {
        changeLogRepository,
        projectItemRecordRepository,
        storyRecordRepository,
        projectRecordRepository,
        projectItemSource,
      },
      2,
    );
    const { createConsoleV2HttpHandler } =
      await import('./consoleV2HttpHandler');
    const handler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter,
      readFullSnapshot,
      streamPollIntervalMilliseconds: 10,
      waitMilliseconds: consoleV2WaitMilliseconds,
      logError: jest.fn(),
    });
    server = createConsoleV2NodeHttpServer({
      handle: handler,
      logError: jest.fn(),
      accessToken: 'secret-token',
    });
    const port = await listen(server);
    const token = '&k=secret-token';

    await expect(
      request(port, `/v2/api/projects/example-project/snapshot?k=secret-token`),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: stringContaining('"latestRevision":2'),
    });
    await expect(
      request(
        port,
        `/v2/api/projects/example-project/changes?cursor=0${token}`,
      ),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: stringContaining('"revision":1'),
    });

    const firstStream = await streamUntil(
      port,
      `/v2/api/projects/example-project/stream?cursor=0${token}`,
      {},
      'id: 1\nevent: patch',
    );
    expect(firstStream.body).toContain('id: 1\nevent: patch\n');
    expect(firstStream.body).toContain('"kind":"upsertProject"');

    stories.push({
      storyOptionId: 'story-1',
      name: 'Story',
      color: 'RED',
      description: 'Description',
      order: 0,
    });
    fakeItems[0] = {
      ...fakeItems[0],
      status: 'Done',
      updatedAt: '2026-12-24T01:00:00.000Z',
    };
    await expect(
      request(port, `/v2/api/projects/example-project/snapshot?k=secret-token`),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: stringContaining('"latestRevision":4'),
    });
    const secondStream = await streamUntil(
      port,
      '/v2/api/projects/example-project/stream?k=secret-token',
      { 'last-event-id': '3' },
      'id: 4\nevent: patch',
    );
    expect(secondStream.body).toContain('id: 4\nevent: patch\n');
    const laterChanges = await request(
      port,
      `/v2/api/projects/example-project/changes?cursor=3${token}`,
    );
    expect(laterChanges.body).toContain('"revision":4');
    expect(laterChanges.body).toContain('"kind":"upsertStory"');

    fakeItems[0] = {
      ...fakeItems[0],
      status: 'Review',
      updatedAt: '2026-12-24T02:00:00.000Z',
    };
    await request(
      port,
      `/v2/api/projects/example-project/snapshot?k=secret-token`,
    );
    fakeItems[0] = {
      ...fakeItems[0],
      status: 'Closed',
      updatedAt: '2026-12-24T03:00:00.000Z',
    };
    await request(
      port,
      `/v2/api/projects/example-project/snapshot?k=secret-token`,
    );
    const resync = await streamUntil(
      port,
      `/v2/api/projects/example-project/stream?cursor=0${token}`,
      {},
      'event: resync',
    );
    expect(resync.body).toContain(
      'event: resync\ndata: {"latestRevision":6,"reason":"cursorOlderThanRetainedRange"}\n\n',
    );

    await expect(
      request(port, '/v2/api/projects/example-project/snapshot'),
    ).resolves.toMatchObject({ statusCode: 401, body: 'Unauthorized' });
    await append('example-project');
  });

  it('applies an operation over HTTP and emits one persisted upsert revision on replay', async () => {
    const fakeItems: ConsoleProjectItem[] = [
      {
        projectItemId: 'item-1',
        kind: 'Issue',
        number: 1,
        title: 'Example item',
        status: 'Todo',
        storyOptionId: null,
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        updatedAt: '2026-12-24T00:00:00.000Z',
        isClosed: false,
        assigneeLogins: [],
        dependedIssueUrls: [],
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
      },
    ];
    const fileSystem = createNodeFsConsoleDurableFileSystem();
    const changeLogRepository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: temporaryDirectory,
      fileSystem,
    });
    const projectItemRecordRepository =
      createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: temporaryDirectory,
        fileSystem,
      });
    const operationLedgerRepository =
      createNodeFsConsoleOperationLedgerRepository({
        baseDirectory: temporaryDirectory,
        fileSystem,
      });
    const projectItemSource: ConsoleProjectItemSource = {
      readCurrent: jest.fn().mockResolvedValue({
        kind: 'found',
        projectItems: fakeItems,
      }),
    };
    const append = consoleChangeLogAppendProjectItemChanges(
      { changeLogRepository, projectItemRecordRepository, projectItemSource },
      10,
    );
    await expect(append('example-project')).resolves.toMatchObject({
      kind: 'appended',
      latestRevision: 1,
    });

    const operationApplier: ConsoleOperationDispatcher = {
      supports: () => true,
      readApplicationState: jest.fn().mockResolvedValue({ kind: 'notApplied' }),
      apply: jest
        .fn<Promise<ConsoleOperationOutcome>, [string, ConsoleOperation]>()
        .mockImplementation(async () => {
          fakeItems[0] = {
            ...fakeItems[0],
            status: 'Done',
            updatedAt: '2026-12-25T00:00:00.000Z',
          };
          return { kind: 'applied' };
        }),
    };
    const operationApply = consoleOperationApply({
      operationApplier,
      operationLedgerRepository,
      projectItemSource,
      changeLogRepository,
    });
    const readFullSnapshot = consoleChangeLogReadFullSnapshot(
      { changeLogRepository, projectItemRecordRepository, projectItemSource },
      10,
    );
    const readChangesAfter = consoleChangeLogReadChangesAfter(
      { changeLogRepository, projectItemRecordRepository, projectItemSource },
      10,
    );
    const { createConsoleV2HttpHandler } =
      await import('./consoleV2HttpHandler');
    const handler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter,
      readFullSnapshot,
      streamPollIntervalMilliseconds: 10,
      waitMilliseconds: consoleV2WaitMilliseconds,
      logError: jest.fn(),
      operationApply,
    });
    server = createConsoleV2NodeHttpServer({
      handle: handler,
      logError: jest.fn(),
      accessToken: 'secret-token',
    });
    const port = await listen(server);
    const body = JSON.stringify({
      kind: 'Status',
      projectItemId: 'item-1',
      value: { kind: 'Status', statusName: 'Done', commentBody: null },
    });
    const post = (pathName: string) =>
      request(
        port,
        pathName,
        'POST',
        {
          authorization: 'Bearer secret-token',
          'x-pv-token': 'secret-token',
          'idempotency-key': 'operation-1',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
        },
        body,
      );

    await expect(
      post('/v2/api/projects/example-project/operations'),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: '{"kind":"applied"}',
    });
    const changesAfterApply = await request(
      port,
      '/v2/api/projects/example-project/changes?cursor=1&k=secret-token',
    );
    expect(changesAfterApply.statusCode).toBe(200);
    expect(changesAfterApply.body).toContain('"revision":2');
    expect(changesAfterApply.body).toContain('"status":"Done"');

    await expect(
      post('/v2/api/projects/example-project/operations'),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: '{"kind":"applied"}',
    });
    const changesAfterReplay = await request(
      port,
      '/v2/api/projects/example-project/changes?cursor=1&k=secret-token',
    );
    expect(changesAfterReplay.body).toContain('"revision":2');
    expect(changesAfterReplay.body).not.toContain('"revision":3');
    expect(operationApplier.apply).toHaveBeenCalledTimes(1);
  });

  it('applies two overlapping operation POSTs with one idempotency key once and answers both with the same result', async () => {
    const fakeItems: ConsoleProjectItem[] = [
      {
        projectItemId: 'item-1',
        kind: 'Issue',
        number: 1,
        title: 'Example item',
        status: 'Todo',
        storyOptionId: null,
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        updatedAt: '2026-12-24T00:00:00.000Z',
        isClosed: false,
        assigneeLogins: [],
        dependedIssueUrls: [],
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
      },
    ];
    const fileSystem = createNodeFsConsoleDurableFileSystem();
    const changeLogRepository = createNodeFsConsoleChangeLogRepository({
      baseDirectory: temporaryDirectory,
      fileSystem,
    });
    const projectItemRecordRepository =
      createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: temporaryDirectory,
        fileSystem,
      });
    const operationLedgerRepository =
      createNodeFsConsoleOperationLedgerRepository({
        baseDirectory: temporaryDirectory,
        fileSystem,
      });
    const projectItemSource: ConsoleProjectItemSource = {
      readCurrent: jest.fn().mockResolvedValue({
        kind: 'found',
        projectItems: fakeItems,
      }),
    };
    const append = consoleChangeLogAppendProjectItemChanges(
      { changeLogRepository, projectItemRecordRepository, projectItemSource },
      10,
    );
    await expect(append('example-project')).resolves.toMatchObject({
      kind: 'appended',
      latestRevision: 1,
    });

    const operationApplier: ConsoleOperationDispatcher = {
      supports: () => true,
      readApplicationState: jest.fn().mockResolvedValue({ kind: 'notApplied' }),
      apply: jest
        .fn<Promise<ConsoleOperationOutcome>, [string, ConsoleOperation]>()
        .mockImplementation(async () => {
          await new Promise((resolve) => setTimeout(resolve, 300));
          fakeItems[0] = {
            ...fakeItems[0],
            status: 'Done',
            updatedAt: '2026-12-25T00:00:00.000Z',
          };
          return { kind: 'applied' };
        }),
    };
    const operationApply = consoleOperationApply({
      operationApplier,
      operationLedgerRepository,
      projectItemSource,
      changeLogRepository,
    });
    const readFullSnapshot = consoleChangeLogReadFullSnapshot(
      { changeLogRepository, projectItemRecordRepository, projectItemSource },
      10,
    );
    const readChangesAfter = consoleChangeLogReadChangesAfter(
      { changeLogRepository, projectItemRecordRepository, projectItemSource },
      10,
    );
    const handler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter,
      readFullSnapshot,
      streamPollIntervalMilliseconds: 10,
      waitMilliseconds: consoleV2WaitMilliseconds,
      logError: jest.fn(),
      operationApply,
    });
    server = createConsoleV2NodeHttpServer({
      handle: handler,
      logError: jest.fn(),
      accessToken: 'secret-token',
    });
    const port = await listen(server);
    const body = JSON.stringify({
      kind: 'Status',
      projectItemId: 'item-1',
      value: { kind: 'Status', statusName: 'Done', commentBody: null },
    });
    const post = () =>
      request(
        port,
        '/v2/api/projects/example-project/operations',
        'POST',
        {
          authorization: 'Bearer secret-token',
          'x-pv-token': 'secret-token',
          'idempotency-key': 'operation-1',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
        },
        body,
      );

    const [first, second] = await Promise.all([post(), post()]);
    expect(first).toMatchObject({
      statusCode: 200,
      body: '{"kind":"applied"}',
    });
    expect(second).toMatchObject({
      statusCode: 200,
      body: '{"kind":"applied"}',
    });
    expect(operationApplier.apply).toHaveBeenCalledTimes(1);
    const changesAfterOverlap = await request(
      port,
      '/v2/api/projects/example-project/changes?cursor=1&k=secret-token',
    );
    expect(changesAfterOverlap.body).toContain('"revision":2');
    expect(changesAfterOverlap.body).not.toContain('"revision":3');
  });

  it('uses the idempotency-key header and same-origin cookie authentication for operation POSTs', async () => {
    const operationApply = jest
      .fn<Promise<{ kind: 'applied' }>, [string, ConsoleOperation]>()
      .mockResolvedValue({ kind: 'applied' });
    const { createConsoleV2HttpHandler } =
      await import('./consoleV2HttpHandler');
    const handler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter: jest.fn(),
      readFullSnapshot: jest.fn(),
      streamPollIntervalMilliseconds: 10,
      waitMilliseconds: consoleV2WaitMilliseconds,
      logError: jest.fn(),
      operationApply,
    });
    server = createConsoleV2NodeHttpServer({
      handle: handler,
      logError: jest.fn(),
      accessToken: 'secret-token',
    });
    const port = await listen(server);
    const operationValue = {
      kind: 'Status',
      statusName: 'Done',
      commentBody: null,
    };
    const post = (
      body: Record<string, unknown>,
      headers: Record<string, string> = {},
      idempotencyKey: string | null = 'op-1',
    ) => {
      const serializedBody = JSON.stringify(body);
      const requestHeaders: Record<string, string> = {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(serializedBody)),
        ...headers,
      };
      if (idempotencyKey !== null)
        requestHeaders['idempotency-key'] = idempotencyKey;
      return request(
        port,
        '/v2/api/projects/example-project/operations',
        'POST',
        requestHeaders,
        serializedBody,
      );
    };

    const cases: ReadonlyArray<{
      name: string;
      body: Record<string, unknown>;
      headers: Record<string, string>;
      statusCode: number;
      idempotencyKey?: string | null;
    }> = [
      {
        name: 'header only',
        body: {
          kind: 'Status',
          projectItemId: 'item-1',
          value: operationValue,
        },
        headers: { cookie: 'pv_token=secret-token' },
        statusCode: 200,
      },
      {
        name: 'matching header and body',
        body: {
          operationId: 'op-1',
          kind: 'Status',
          projectItemId: 'item-1',
          value: operationValue,
        },
        headers: { cookie: 'pv_token=secret-token' },
        statusCode: 200,
      },
      {
        name: 'mismatching header and body',
        body: {
          operationId: 'op-2',
          kind: 'Status',
          projectItemId: 'item-1',
          value: operationValue,
        },
        headers: { cookie: 'pv_token=secret-token' },
        statusCode: 400,
      },
      {
        name: 'no idempotency key',
        body: {
          kind: 'Status',
          projectItemId: 'item-1',
          value: operationValue,
        },
        headers: { cookie: 'pv_token=secret-token' },
        statusCode: 400,
        idempotencyKey: null,
      },
      {
        name: 'no authentication cookie',
        body: {
          kind: 'Status',
          projectItemId: 'item-1',
          value: operationValue,
        },
        headers: {},
        statusCode: 401,
      },
    ];
    for (const testCase of cases) {
      const response = await post(
        testCase.body,
        testCase.headers,
        'idempotencyKey' in testCase ? testCase.idempotencyKey : 'op-1',
      );
      expect(response.statusCode).toBe(testCase.statusCode);
      if (testCase.statusCode === 200)
        expect(response.body).toBe('{"kind":"applied"}');
    }
    expect(operationApply).toHaveBeenCalledTimes(2);
    expect(operationApply.mock.calls[0][1]).toMatchObject({
      operationId: 'op-1',
    });
    expect(operationApply.mock.calls[1][1]).toMatchObject({
      operationId: 'op-1',
    });
  });
});
