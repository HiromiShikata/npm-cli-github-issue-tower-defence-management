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
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const createDeps = (overrides: Partial<ConsoleStatusWatchDeps> = {}) => {
  let now = 0;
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
    fetch: jest.fn(async () => response(304, null)),
    log: jest.fn(),
    now: () => now,
    ...overrides,
  };
  return {
    deps,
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
      const fetch = jest
        .fn()
        .mockResolvedValueOnce(
          response(200, [], { link: `<${nextUrl}>; rel="next"` }),
        )
        .mockResolvedValueOnce(response(200, []));
      const { deps } = createDeps({
        listPjcodes: () => ['acme'],
        resolveWatchTarget: async () => ({
          projectUrl: `https://github.com/${ownerKind}/${owner}/projects/1`,
          statusFieldId: 'node-status',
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
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(
        response(200, [{ id: 42, node_id: 'node-status', name: 'Status' }]),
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
    const { deps } = createDeps({ listPjcodes: () => ['acme'], fetch });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    await watch.tick();
    expect(fetch.mock.calls[0][0]).toBe(
      'https://api.github.com/users/acme/projectsV2/1/fields?per_page=100',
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
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest
        .fn()
        .mockResolvedValue(
          response(403, null, { 'x-ratelimit-remaining': '10' }),
        ),
    });
    await createConsoleStatusWatch(deps).tick();
    await createConsoleStatusWatch(deps).tick();
    expect(deps.fetch).toHaveBeenCalledTimes(2);
  });

  it('clears the conditional request after reread failure so the next run retries', async () => {
    const fetch = jest
      .fn()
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
      rereadUrls: jest.fn(async () => false as unknown as void),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(60_000);
    await watch.tick();
    setNow(120_000);
    await watch.tick();
    expect(fetch).toHaveBeenNthCalledWith(
      3,
      expect.any(String),
      expect.objectContaining({
        headers: expect.not.objectContaining({
          'if-none-match': expect.anything(),
        }),
      }),
    );
  });

  it('logs one run line for a changed run and no run line for an all-304 run', async () => {
    const log = jest.fn();
    const fetch = jest.fn().mockResolvedValue(response(304, null));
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
    const { deps } = createDeps({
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
                    id: 'status-id',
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
    await watch.tick();
    expect(deps.fetch).toHaveBeenNthCalledWith(
      3,
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'if-none-match': 'page-one' }),
      }),
    );
    expect(deps.fetch).toHaveBeenNthCalledWith(
      4,
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'if-none-match': 'page-two' }),
      }),
    );
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('304'));
  });

  it('applies a changed response status without rereading the issue and writes nothing for an identical response', async () => {
    const fetch = jest
      .fn()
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
                id: 'status-id',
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
                id: 'status-id',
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
    setNow(60_000);
    await watch.tick();
    expect(deps.applyStatus).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
  });

  it('logs all 304 responses as one per-minute total', async () => {
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest
        .fn()
        .mockResolvedValueOnce(response(304, null))
        .mockResolvedValueOnce(response(304, null)),
    });
    await createConsoleStatusWatch(deps).tick();
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(expect.stringMatching(/304.*2/));
  });

  const fieldsResponse = () =>
    response(200, [{ id: 12, node_id: 'status-id' }]);

  it('stops watch requests of an open page until the Retry-After of a rate-limit response', async () => {
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(fieldsResponse())
      .mockResolvedValue(response(429, null, { 'retry-after': '60' }));
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      hasOpenPage: () => true,
      fetch,
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(59_999);
    await watch.tick();
    expect(fetch).toHaveBeenCalledTimes(2);
    setNow(60_000);
    await watch.tick();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    [true, 4_999, 0],
    [true, 5_000, 1],
    [false, 59_999, 0],
    [false, 60_000, 1],
  ])(
    'with open page %s runs again %i ms after the previous run started',
    async (open, at, runs) => {
      let advance: (value: number) => void = () => undefined;
      const fetch = jest.fn(async (url: string | URL | Request) => {
        if (String(url).includes('/fields?')) return fieldsResponse();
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
      fetch: jest.fn(async (url: string | URL | Request) =>
        String(url).includes('/fields?')
          ? fieldsResponse()
          : response(304, null),
      ),
    });
    const watch = createConsoleStatusWatch(deps);
    for (let at = 0; at <= 60_000; at += 5_000) {
      setNow(at);
      await watch.tick();
    }
    expect(jest.mocked(deps.log).mock.calls).toEqual([
      ['status watch 304 project=acme count=1'],
      ['status watch 304 project=acme count=12'],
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
        String(url).includes('/fields?') ? fieldsResponse() : response(200, []),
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
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest.fn().mockReturnValueOnce(pending),
      rewriteLists: jest.fn(async () => 'wrote'),
    });
    const watch = createConsoleStatusWatch(deps);
    const first = watch.tick();
    await watch.tick();
    expect(deps.fetch).toHaveBeenCalledTimes(1);
    release?.();
    await first;
    expect(deps.rewriteLists).not.toHaveBeenCalled();
  });

  it('rereads appeared items and cached open items that disappeared, and keeps projects independent', async () => {
    const { deps } = createDeps({
      fetch: jest.fn(async (url: string | URL | Request) =>
        String(url).includes('acme')
          ? response(200, [
              {
                node_id: 'new',
                content: {
                  html_url: 'https://github.com/acme/repo/issues/1',
                  node_id: 'issue-1',
                },
                fields: [
                  {
                    id: 'status-id',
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
    expect(deps.rewriteLists).toHaveBeenCalledWith('acme');
    expect(deps.rewriteLists).toHaveBeenCalledWith('globex');
  });

  it('does not write when there is no cache and forgets ETags after a failed run', async () => {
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
    expect(deps.fetch).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.not.objectContaining({
          'if-none-match': expect.anything(),
        }),
      }),
    );
  });

  it('starts on a five second interval and stops without a further request', async () => {
    jest.useFakeTimers();
    const fetchFake = jest.fn(async () => response(304, null));
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: fetchFake,
    });
    const stop = startConsoleStatusWatch(deps);
    await jest.advanceTimersByTimeAsync(5_000);
    const count = fetchFake.mock.calls.length;
    stop();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(deps.fetch).toHaveBeenCalledTimes(count);
    jest.useRealTimers();
  });
});
