import * as fs from 'fs';
import type { ServerResponse } from 'http';
import { mock } from 'jest-mock-extended';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';
import {
  hasOpenListStream,
  openConsoleListStream,
} from './consoleListStreamHub';
import { createConsoleListsRewriteQueue } from './consoleListsRewriteQueue';
import {
  startConsoleStatusWatch,
  type ConsoleStatusWatchDeps,
  type ConsoleStatusWatchItem,
} from './consoleStatusWatch';
import { createConsoleSyncService } from './consoleSyncDelivery';

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readFileSync: jest.fn(),
  statSync: jest.fn(),
}));

beforeEach(() => jest.useFakeTimers({ now: 0 }));
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('delivers a watched status change to an open list stream within the first watcher tick and three seconds', async () => {
  const dataDirectory = '/in-memory-console';
  const listPath = `${dataDirectory}/acme/todo-by-human/list.json`;
  const issueUrl = 'https://github.com/acme/repo/issues/1';
  let githubStatus = 'Todo by human';
  let cached: ConsoleStatusWatchItem[] = [
    { url: issueUrl, itemId: 'item-1', status: githubStatus, isClosed: false },
  ];
  const files = new Map<string, string>();
  const listDocument = () => ({
    items: cached.map((item) => ({
      projectItemId: item.itemId,
      url: item.url,
      status: item.status,
    })),
  });
  files.set(listPath, JSON.stringify(listDocument()));
  let modifiedAt = 0;
  jest
    .mocked(fs.existsSync)
    .mockImplementation((file) => files.has(String(file)));
  jest.mocked(fs.readFileSync).mockImplementation((file) => {
    const json = files.get(String(file));
    if (json === undefined) {
      throw Object.assign(
        new Error(`Missing in-memory file: ${String(file)}`),
        {
          code: 'ENOENT',
        },
      );
    }
    return json;
  });
  jest.mocked(fs.statSync).mockImplementation((file) => {
    const json = files.get(String(file));
    if (json === undefined) throw new Error('Missing in-memory file');
    return Object.assign(mock<fs.Stats>(), {
      mtimeMs: modifiedAt,
      size: Buffer.byteLength(json),
      ino: 1,
    });
  });
  const frames: Array<{ at: number; frame: string }> = [];
  const response = mock<ServerResponse>({ writableNeedDrain: false });
  response.write.mockImplementation((chunk: string | Uint8Array) => {
    frames.push({ at: Date.now(), frame: chunk.toString() });
    return true;
  });
  let closeStream = () => {};
  response.once.mockImplementation((event, listener) => {
    if (event === 'close') closeStream = () => listener();
    return response;
  });
  openConsoleListStream({
    response,
    pjcode: 'acme',
    since: null,
    dataDirectory,
    syncService: createConsoleSyncService(0),
    browserKey: 'in-memory-browser',
  });
  const writes: Array<{ board: string; at: number }> = [];
  const log = jest.fn();
  const queue = createConsoleListsRewriteQueue(
    async (board) => {
      writes.push({ board, at: Date.now() });
      files.set(listPath, JSON.stringify(listDocument()));
      modifiedAt = Date.now();
      return 'wrote';
    },
    { log },
  );
  const githubFetch = jest.fn<Promise<Response>, Parameters<typeof fetch>>(
    async (input) =>
      new Response(
        JSON.stringify(
          (input instanceof Request ? input.url : input.toString()).includes(
            '/fields?',
          )
            ? [{ id: 42, node_id: 'status-field' }]
            : [
                {
                  node_id: 'item-1',
                  content: { html_url: issueUrl, state: 'open' },
                  fields: [{ id: 42, value: { name: { raw: githubStatus } } }],
                },
              ],
        ),
      ),
  );
  const deps: ConsoleStatusWatchDeps = {
    listPjcodes: () => ['acme'],
    hasOpenPage: hasOpenListStream,
    resolveWatchTarget: async () => ({
      projectUrl: 'https://github.com/orgs/acme/projects/1',
      statusFieldId: 'status-field',
      token: 'test-token',
    }),
    readCachedItems: async () => cached.map((item) => ({ ...item })),
    applyStatus: async (_board, url, status) => {
      cached = cached.map((item) =>
        item.url === url ? { ...item, status } : item,
      );
    },
    rewriteLists: queue.rewrite,
    hasFailedRewrite: queue.hasFailedRewrite,
    rereadUrls: jest.fn(async () => true),
    rateLimitPause: createConsoleGithubRateLimitPause(Date.now),
    fetch: githubFetch,
    now: Date.now,
    log,
  };
  const stop = startConsoleStatusWatch(deps);
  try {
    await jest.advanceTimersByTimeAsync(3_500);
    expect(writes).toEqual([]);
    expect(frames).toHaveLength(1);
    const changedAt = Date.now();
    githubStatus = 'Awaiting Owner';
    await jest.advanceTimersByTimeAsync(2_499);
    expect(writes).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect(writes).toEqual([{ board: 'acme', at: 6_000 }]);
    await jest.advanceTimersByTimeAsync(500);
    expect(frames).toHaveLength(2);
    const delivery = frames[1];
    const payload = delivery.frame.split('\ndata: ')[1]?.trim();
    if (payload === undefined) throw new Error('Missing list stream payload');
    const body: unknown = JSON.parse(payload);
    expect(body).toEqual({
      revision: 2,
      mode: 'delta',
      tabs: {
        'todo-by-human': {
          upserts: [
            {
              id: 'item-1',
              row: {
                projectItemId: 'item-1',
                url: issueUrl,
                status: 'Awaiting Owner',
              },
            },
          ],
        },
      },
      removedTabs: [],
    });
    expect(delivery.at - changedAt).toBeGreaterThanOrEqual(0);
    expect(delivery.at - changedAt).toBeLessThanOrEqual(3_000);
  } finally {
    stop();
    closeStream();
  }
});
