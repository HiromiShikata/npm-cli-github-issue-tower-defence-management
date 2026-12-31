import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { writeConsoleLists } from '../handlers/consoleListsWriter';
import {
  createConsoleStatusWatch,
  startConsoleStatusWatch,
  type ConsoleStatusWatchDeps,
} from './consoleStatusWatch';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

const response = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  new Response(status === 304 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const fieldsResponse = () => response(200, [{ id: 42, node_id: 'status-id' }]);

const urlOf = (input: Parameters<typeof globalThis.fetch>[0]) =>
  input instanceof Request ? input.url : input.toString();

const createFetchMock = () =>
  jest.fn<Promise<Response>, Parameters<typeof globalThis.fetch>>();

const createDeps = (overrides: Partial<ConsoleStatusWatchDeps> = {}) => {
  let now = 0;
  const itemsFetch = createFetchMock().mockImplementation(
    overrides.fetch ?? (async () => response(304, null)),
  );
  const deps: ConsoleStatusWatchDeps = {
    listPjcodes: () => ['acme', 'globex'],
    hasOpenPage: () => false,
    resolveWatchTarget: jest.fn(async (pjcode: string) => ({
      projectUrl: `https://github.com/orgs/${pjcode}/projects/1`,
      statusFieldId: 'status-id',
      token: 'token',
    })),
    readCachedItems: jest.fn(async () => []),
    applyStatus: jest.fn(async () => undefined),
    rewriteLists: jest.fn(async () => 'wrote'),
    rereadUrls: jest.fn(async () => undefined),
    rateLimitPause: createConsoleGithubRateLimitPause(() => now),
    log: jest.fn(),
    now: () => now,
    ...overrides,
    fetch: async (input, init) =>
      urlOf(input).includes('/fields?')
        ? fieldsResponse()
        : itemsFetch(input, init),
  };
  return {
    deps,
    itemsFetch,
    setNow: (value: number) => {
      now = value;
    },
  };
};

describe('console status watch', () => {
  it.each([
    ['users', 'acme'],
    ['orgs', 'acme'],
  ])(
    'uses the REST items URL for %s projects and preserves a next URL unchanged',
    async (ownerKind, owner) => {
      const nextUrl = `https://api.github.com/${ownerKind}/${owner}/projectsV2/1/items?q=existing&fields=42&per_page=100`;
      const fetch = createFetchMock()
        .mockResolvedValueOnce(
          response(200, [], { link: `<${nextUrl}>; rel="next"` }),
        )
        .mockResolvedValueOnce(response(200, []));
      const { deps } = createDeps({
        listPjcodes: () => ['acme'],
        resolveWatchTarget: async () => ({
          projectUrl: `https://github.com/${ownerKind}/${owner}/projects/1`,
          statusFieldId: 'status-id',
          token: 'token',
        }),
        fetch,
      });
      await createConsoleStatusWatch(deps).tick();
      expect(fetch).toHaveBeenNthCalledWith(
        1,
        `https://api.github.com/${ownerKind}/${owner}/projectsV2/1/items?q=status%3A%22Awaiting%20Owner%22%2C%22Failed%20Preparation%22%2C%22Todo%20by%20human%22%2C%22In%20Tmux%20by%20human%22&fields=42&per_page=100`,
        expect.anything(),
      );
      expect(fetch).toHaveBeenNthCalledWith(2, nextUrl, expect.anything());
    },
  );

  it('resolves the numeric REST field id once and matches response fields by node id', async () => {
    const fetch = createFetchMock()
      .mockResolvedValueOnce(
        response(200, [{ id: 42, node_id: 'status-id', name: 'Status' }]),
      )
      .mockResolvedValueOnce(
        response(200, [
          {
            node_id: 'item-1',
            content: {
              html_url: 'https://github.com/acme/repo/issues/1',
              node_id: 'issue-1',
            },
            fields: [
              {
                id: 42,
                name: 'Status',
                value: { name: { raw: 'Todo by human' } },
              },
            ],
          },
        ]),
      );
    const { deps, setNow } = createDeps({ listPjcodes: () => ['acme'] });
    deps.fetch = fetch;
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(60_000);
    await watch.tick();
    expect(fetch.mock.calls[0][0]).toBe(
      'https://api.github.com/orgs/acme/projectsV2/1/fields?per_page=100',
    );
    expect(fetch.mock.calls[1][0]).toContain('fields=42');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('rereads only disappeared cached items in the four open statuses', async () => {
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest.fn(async () => response(200, [])),
      readCachedItems: jest.fn(async () => [
        {
          url: 'https://github.com/acme/repo/issues/1',
          itemId: '1',
          status: 'Awaiting Owner',
          isClosed: false,
        },
        {
          url: 'https://github.com/acme/repo/issues/2',
          itemId: '2',
          status: 'Failed Preparation',
          isClosed: false,
        },
        {
          url: 'https://github.com/acme/repo/issues/3',
          itemId: '3',
          status: 'Todo by human',
          isClosed: false,
        },
        {
          url: 'https://github.com/acme/repo/issues/4',
          itemId: '4',
          status: 'In Tmux by human',
          isClosed: false,
        },
        {
          url: 'https://github.com/acme/repo/issues/5',
          itemId: '5',
          status: 'Done',
          isClosed: false,
        },
      ]),
    });
    await createConsoleStatusWatch(deps).tick();
    expect(deps.rereadUrls).toHaveBeenCalledWith([
      'https://github.com/acme/repo/issues/1',
      'https://github.com/acme/repo/issues/2',
      'https://github.com/acme/repo/issues/3',
      'https://github.com/acme/repo/issues/4',
    ]);
  });

  it('does not pause on a plain 403 with remaining quota', async () => {
    const { deps, itemsFetch } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest
        .fn()
        .mockResolvedValue(
          response(403, null, { 'x-ratelimit-remaining': '10' }),
        ),
    });
    await createConsoleStatusWatch(deps).tick();
    await createConsoleStatusWatch(deps).tick();
    expect(itemsFetch).toHaveBeenCalledTimes(2);
  });

  it('clears the conditional request after reread failure so the next run retries', async () => {
    const fetch = createFetchMock()
      .mockResolvedValueOnce(response(200, [], { etag: 'etag-1' }))
      .mockResolvedValueOnce(response(200, [], { etag: 'etag-2' }))
      .mockResolvedValueOnce(response(304, null));
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      fetch,
      readCachedItems: jest.fn(async () => [
        {
          url: 'https://github.com/acme/repo/issues/1',
          itemId: 'item-1',
          status: 'Todo by human',
          isClosed: false,
        },
      ]),
      rereadUrls: jest.fn(async () => false),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(60_000);
    await watch.tick();
    setNow(120_000);
    await watch.tick();
    expect(
      new Headers(fetch.mock.calls[2][1]?.headers).has('if-none-match'),
    ).toBe(false);
  });

  it('logs one run line for a changed run and no run line for an all-304 run', async () => {
    const log = jest.fn();
    const fetch = createFetchMock().mockResolvedValue(response(304, null));
    const { deps } = createDeps({ listPjcodes: () => ['acme'], log, fetch });
    await createConsoleStatusWatch(deps).tick();
    expect(log).not.toHaveBeenCalledWith(
      expect.stringContaining('trigger=watch'),
    );
    log.mockClear();
    fetch.mockResolvedValue(response(200, []));
    await createConsoleStatusWatch(deps).tick();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('project=acme'));
  });
  it('fetches all pages with the status query and remembers next links for page 304 responses', async () => {
    const { deps, setNow, itemsFetch } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest
        .fn()
        .mockResolvedValueOnce(
          response(
            200,
            [
              {
                node_id: 'item-1',
                content: {
                  html_url: 'https://github.com/acme/repo/issues/1',
                  node_id: 'issue-1',
                },
                fields: [
                  {
                    id: 42,
                    name: 'Status',
                    value: {
                      id: 'status-value',
                      name: { raw: 'Todo by human', html: 'Todo by human' },
                    },
                  },
                ],
              },
            ],
            {
              etag: 'page-one',
              link: '<https://api.github.com/next>; rel="next"',
            },
          ),
        )
        .mockResolvedValueOnce(response(200, [], { etag: 'page-two' }))
        .mockResolvedValueOnce(response(304, null))
        .mockResolvedValueOnce(response(304, null)),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(60_000);
    await watch.tick();
    expect(
      new Headers(itemsFetch.mock.calls[2][1]?.headers).get('if-none-match'),
    ).toBe('page-one');
    expect(
      new Headers(itemsFetch.mock.calls[3][1]?.headers).get('if-none-match'),
    ).toBe('page-two');
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('304'));
  });

  it('applies a changed response status without rereading the issue and writes nothing for an identical response', async () => {
    const fetch = createFetchMock()
      .mockResolvedValueOnce(
        response(200, [
          {
            node_id: 'item-1',
            content: {
              html_url: 'https://github.com/acme/repo/issues/1',
              node_id: 'issue-1',
            },
            fields: [
              {
                id: 42,
                name: 'Status',
                value: {
                  id: 'status-value',
                  name: { raw: 'Awaiting Owner', html: 'Awaiting Owner' },
                },
              },
            ],
          },
        ]),
      )
      .mockResolvedValueOnce(
        response(200, [
          {
            node_id: 'item-1',
            content: {
              html_url: 'https://github.com/acme/repo/issues/1',
              node_id: 'issue-1',
            },
            fields: [
              {
                id: 42,
                name: 'Status',
                value: {
                  id: 'status-value',
                  name: { raw: 'Awaiting Owner', html: 'Awaiting Owner' },
                },
              },
            ],
          },
        ]),
      );
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      fetch,
      readCachedItems: jest.fn(async () => [
        {
          url: 'https://github.com/acme/repo/issues/1',
          itemId: 'item-1',
          status: 'Todo by human',
          isClosed: false,
        },
      ]),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    expect(deps.applyStatus).toHaveBeenCalledWith(
      'acme',
      'https://github.com/acme/repo/issues/1',
      'Awaiting Owner',
    );
    expect(deps.rereadUrls).not.toHaveBeenCalled();
    jest.mocked(deps.applyStatus).mockClear();
    jest.mocked(deps.rewriteLists).mockClear();
    jest.mocked(deps.readCachedItems).mockResolvedValue([
      {
        url: 'https://github.com/acme/repo/issues/1',
        itemId: 'item-1',
        status: 'Awaiting Owner',
        isClosed: false,
      },
    ]);
    setNow(60_000);
    await watch.tick();
    expect(deps.applyStatus).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
  });

  it('logs a watch run skipped by the rate-limit pause', async () => {
    const now = () => 1_000;
    const pause = createConsoleGithubRateLimitPause(now);
    pause.recordFailure('acme', new Error('Retry-After: 60'));
    const log = jest.fn();
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      rateLimitPause: pause,
      now,
      log,
    });
    await createConsoleStatusWatch(deps).tick();
    expect(log).toHaveBeenCalledTimes(1);
    for (const field of [
      'project=acme',
      'trigger=watch',
      'durationMs=',
      'requests=0',
    ]) {
      expect(log).toHaveBeenCalledWith(expect.stringContaining(field));
    }
  });

  it('stops watch requests of an open page until the Retry-After of a rate-limit response', async () => {
    const fetch = createFetchMock().mockResolvedValue(
      response(429, null, { 'retry-after': '60' }),
    );
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      hasOpenPage: () => true,
      fetch,
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(59_999);
    await watch.tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    setNow(60_000);
    await watch.tick();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [true, 2_999, 0],
    [true, 3_000, 1],
    [false, 59_999, 0],
    [false, 60_000, 1],
  ])(
    'with open page %s runs again %i ms after the previous run started',
    async (open, at, runs) => {
      let advance: (value: number) => void = () => undefined;
      const fetch = jest.fn(async (url: string | URL | Request) => {
        expect(urlOf(url)).toContain('/items?');
        advance(1_000);
        return response(304, null);
      });
      const { deps, setNow } = createDeps({
        listPjcodes: () => ['acme'],
        hasOpenPage: () => open,
        fetch,
      });
      advance = setNow;
      const watch = createConsoleStatusWatch(deps);
      await watch.tick();
      fetch.mockClear();
      setNow(at);
      await watch.tick();
      expect(fetch).toHaveBeenCalledTimes(runs);
    },
  );

  it('sums every 304 of a minute into one log line', async () => {
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      hasOpenPage: () => true,
      fetch: jest.fn(async () => response(304, null)),
    });
    const watch = createConsoleStatusWatch(deps);
    for (let at = 0; at <= 60_000; at += 3_000) {
      setNow(at);
      await watch.tick();
    }
    expect(jest.mocked(deps.log).mock.calls).toEqual([
      ['status watch 304 project=acme count=1'],
      ['status watch 304 project=acme count=20'],
    ]);
  });

  it('never rereads a cached item whose status is outside the watched statuses', async () => {
    const cachedItem = (number: number, status: string) => ({
      url: `https://github.com/acme/repo/issues/${number}`,
      itemId: `item-${number}`,
      status,
      isClosed: false,
    });
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      readCachedItems: async () => [
        cachedItem(1, 'Awaiting Workspace'),
        cachedItem(2, 'Preparation'),
        cachedItem(3, 'Awaiting Owner'),
      ],
      fetch: jest.fn(async (url: string | URL | Request) =>
        urlOf(url).includes('/fields?') ? fieldsResponse() : response(200, []),
      ),
    });
    await createConsoleStatusWatch(deps).tick();
    expect(deps.rereadUrls).toHaveBeenCalledWith([
      'https://github.com/acme/repo/issues/3',
    ]);
  });

  it('does not overlap a project run and does nothing when all pages are unchanged', async () => {
    let release: (() => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(response(200, []));
    });
    const { deps, itemsFetch } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest.fn().mockReturnValueOnce(pending),
      rewriteLists: jest.fn(async () => 'wrote'),
    });
    const watch = createConsoleStatusWatch(deps);
    const first = watch.tick();
    await new Promise((resolve) => setImmediate(resolve));
    await watch.tick();
    expect(itemsFetch).toHaveBeenCalledTimes(1);
    release?.();
    await first;
    expect(deps.rewriteLists).not.toHaveBeenCalled();
  });

  it('rereads appeared items and cached open items that disappeared, and keeps projects independent', async () => {
    const { deps } = createDeps({
      fetch: jest.fn(async (url: string | URL | Request) =>
        urlOf(url).includes('acme')
          ? response(200, [
              {
                node_id: 'new',
                content: {
                  html_url: 'https://github.com/acme/repo/issues/1',
                  node_id: 'issue-1',
                },
                fields: [
                  {
                    id: 42,
                    name: 'Status',
                    value: {
                      id: 'status-value',
                      name: { raw: 'Todo by human', html: 'Todo by human' },
                    },
                  },
                ],
              },
            ])
          : response(200, []),
      ),
      readCachedItems: jest.fn(async (pjcode: string) =>
        pjcode === 'acme'
          ? [
              {
                url: 'https://github.com/acme/repo/issues/2',
                itemId: 'old',
                status: 'Todo by human',
                isClosed: false,
              },
            ]
          : [],
      ),
    });
    await createConsoleStatusWatch(deps).tick();
    expect(deps.rereadUrls).toHaveBeenCalledWith([
      'https://github.com/acme/repo/issues/1',
      'https://github.com/acme/repo/issues/2',
    ]);
    expect(deps.rewriteLists).not.toHaveBeenCalledWith('acme');
    expect(deps.rewriteLists).not.toHaveBeenCalledWith('globex');
    expect(deps.rewriteLists).toHaveBeenCalledTimes(0);
  });

  it('does not request or write when there is no cache', async () => {
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      readCachedItems: jest.fn(async () => null),
      fetch: jest
        .fn()
        .mockRejectedValueOnce(new Error('failed'))
        .mockResolvedValue(response(304, null)),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    await watch.tick();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
  });

  it('starts on a three second interval with timer jitter and stops without a further request', async () => {
    jest.useFakeTimers();
    try {
      const { deps, itemsFetch } = createDeps({
        listPjcodes: () => ['acme'],
        hasOpenPage: () => true,
        now: () => Date.now() - 1,
      });
      const stop = startConsoleStatusWatch(deps);
      await jest.advanceTimersByTimeAsync(2_999);
      expect(itemsFetch).toHaveBeenCalledTimes(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(itemsFetch).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(3_000);
      expect(itemsFetch).toHaveBeenCalledTimes(2);
      stop();
      await jest.advanceTimersByTimeAsync(6_000);
      expect(itemsFetch).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a closed page on a sixty second watch interval', async () => {
    jest.useFakeTimers();
    try {
      const { deps, itemsFetch } = createDeps({
        listPjcodes: () => ['acme'],
        now: () => Date.now() - 1,
      });
      const stop = startConsoleStatusWatch(deps);
      await jest.advanceTimersByTimeAsync(3_000);
      expect(itemsFetch).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(59_999);
      expect(itemsFetch).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(itemsFetch).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps newer lists after an older rebuild write and a 304 watch cycle', async () => {
    const dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'watch-lists-'),
    );
    try {
      const project: Project = {
        ...mock<Project>(),
        id: 'project-id',
        url: 'https://github.com/orgs/acme/projects/1',
        status: { name: 'Status', fieldId: 'status-id', statuses: [] },
        story: null,
      };
      const itemUrl = 'https://github.com/acme/repo/issues/2';
      const item: Issue = {
        ...mock<Issue>(),
        itemId: 'item-2',
        number: 2,
        title: 'Item B',
        url: itemUrl,
        nameWithOwner: 'acme/repo',
        status: 'Awaiting Owner',
        story: null,
        assignees: ['owner'],
        labels: [],
        dependedIssueUrls: [],
        nextActionDate: null,
        nextActionHour: null,
        body: '',
        author: 'owner',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
        isClosed: false,
        isPr: false,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      };
      const writeOptions = {
        consoleDataOutputDir: dataDirectory,
        pjcode: 'acme',
        assigneeLogin: 'owner',
        project,
      };
      expect(
        writeConsoleLists({
          ...writeOptions,
          issues: [item],
          generatedAt: '2026-01-03T00:00:00Z',
        }),
      ).toBe(true);
      const newerPath = path.join(dataDirectory, 'acme', 'prs', 'list.json');
      const olderPath = path.join(
        dataDirectory,
        'acme',
        'todo-by-human',
        'list.json',
      );
      const newerList = fs.readFileSync(newerPath, 'utf8');
      const olderList = fs.readFileSync(olderPath, 'utf8');
      expect(newerList).toContain(itemUrl);
      expect(olderList).not.toContain(itemUrl);
      expect(
        writeConsoleLists({
          ...writeOptions,
          issues: [{ ...item, status: 'Todo by human' }],
          generatedAt: '2026-01-02T00:00:00Z',
        }),
      ).toBe(false);
      expect(fs.readFileSync(newerPath, 'utf8')).toBe(newerList);
      expect(fs.readFileSync(olderPath, 'utf8')).toBe(olderList);
      const { deps, itemsFetch } = createDeps({ listPjcodes: () => ['acme'] });
      await createConsoleStatusWatch(deps).tick();
      expect(itemsFetch).toHaveBeenCalledTimes(1);
      expect(deps.rewriteLists).not.toHaveBeenCalled();
      expect(fs.readFileSync(newerPath, 'utf8')).toBe(newerList);
      expect(fs.readFileSync(olderPath, 'utf8')).toBe(olderList);
      expect(fs.readFileSync(newerPath, 'utf8')).toContain(itemUrl);
      expect(fs.readFileSync(olderPath, 'utf8')).not.toContain(itemUrl);
    } finally {
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  it('rewrites on the next run after a failed run even when nothing differs', async () => {
    const fetch = createFetchMock()
      .mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValueOnce(response(200, [], { etag: 'page-one' }));
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      fetch,
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(60_000);
    await watch.tick();
    expect(deps.rewriteLists).toHaveBeenCalledTimes(1);
    expect(deps.rewriteLists).toHaveBeenCalledWith('acme');
  });

  it('rewrites an all-304 run while the project has a failed rewrite', async () => {
    const fetch = createFetchMock()
      .mockResolvedValueOnce(response(200, [], { etag: 'page-one' }))
      .mockResolvedValueOnce(response(304, null));
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      fetch,
      hasFailedRewrite: jest.fn(() => true),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(60_000);
    await watch.tick();
    expect(deps.rewriteLists).toHaveBeenCalledWith('acme');
  });
});
