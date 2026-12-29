import {
  createConsoleStatusWatch,
  startConsoleStatusWatch,
  type ConsoleStatusWatchDeps,
} from './consoleStatusWatch';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

const response = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const createDeps = (overrides: Partial<ConsoleStatusWatchDeps> = {}) => {
  let now = 0;
  const deps: ConsoleStatusWatchDeps = {
    listPjcodes: () => ['acme', 'globex'],
    hasOpenPage: () => false,
    resolveWatchTarget: jest.fn(async (pjcode: string) => ({ projectUrl: `https://github.com/orgs/${pjcode}/projects/1`, statusFieldId: 'status-id', token: 'token' })),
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
  return { deps, setNow: (value: number) => { now = value; } };
};

describe('console status watch', () => {
  it('fetches all pages with the status query and remembers next links for page 304 responses', async () => {
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest.fn()
        .mockResolvedValueOnce(response(200, [{ node_id: 'item-1', content: { html_url: 'https://github.com/acme/repo/issues/1', node_id: 'issue-1' }, fields: [{ id: 'status-id', name: 'Status', value: { id: 'status-value', name: { raw: 'Todo by human', html: 'Todo by human' } } }] }], { etag: 'page-one', link: '<https://api.github.com/next>; rel="next"' }))
        .mockResolvedValueOnce(response(200, [], { etag: 'page-two' }))
        .mockResolvedValueOnce(response(304, null))
        .mockResolvedValueOnce(response(304, null)),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    await watch.tick();
    expect(deps.fetch).toHaveBeenNthCalledWith(3, expect.any(String), expect.objectContaining({ headers: expect.objectContaining({ 'if-none-match': 'page-one' }) }));
    expect(deps.fetch).toHaveBeenNthCalledWith(4, expect.any(String), expect.objectContaining({ headers: expect.objectContaining({ 'if-none-match': 'page-two' }) }));
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('304'));
  });

  it('applies a changed response status without rereading the issue and writes nothing for an identical response', async () => {
    const fetch = jest.fn()
      .mockResolvedValueOnce(response(200, [{ node_id: 'item-1', content: { html_url: 'https://github.com/acme/repo/issues/1', node_id: 'issue-1' }, fields: [{ id: 'status-id', name: 'Status', value: { id: 'status-value', name: { raw: 'Awaiting Owner', html: 'Awaiting Owner' } } }] }]))
      .mockResolvedValueOnce(response(200, [{ node_id: 'item-1', content: { html_url: 'https://github.com/acme/repo/issues/1', node_id: 'issue-1' }, fields: [{ id: 'status-id', name: 'Status', value: { id: 'status-value', name: { raw: 'Awaiting Owner', html: 'Awaiting Owner' } } }] }]));
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      fetch,
      readCachedItems: jest.fn(async () => [{ url: 'https://github.com/acme/repo/issues/1', itemId: 'item-1', status: 'Todo by human', isClosed: false }]),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    expect(deps.applyStatus).toHaveBeenCalledWith('acme', 'https://github.com/acme/repo/issues/1', 'Awaiting Owner');
    expect(deps.rereadUrls).not.toHaveBeenCalled();
    deps.applyStatus.mockClear();
    deps.rewriteLists.mockClear();
    setNow(60_000);
    await watch.tick();
    expect(deps.applyStatus).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
  });

  it('logs all 304 responses as one per-minute total', async () => {
    const { deps } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest.fn()
        .mockResolvedValueOnce(response(304, null))
        .mockResolvedValueOnce(response(304, null)),
    });
    await createConsoleStatusWatch(deps).tick();
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(expect.stringMatching(/304.*2/));
  });

  it('stops watch requests for a project after a rate-limit response', async () => {
    const { deps, setNow } = createDeps({
      listPjcodes: () => ['acme'],
      fetch: jest.fn().mockResolvedValue(response(429, null, { 'retry-after': '60' })),
    });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(59_999);
    await watch.tick();
    expect(deps.fetch).toHaveBeenCalledTimes(1);
  });

  it('uses five seconds for an open page and sixty seconds otherwise, including a recent lists request hook', async () => {
    const { deps, setNow } = createDeps({ listPjcodes: () => ['acme'], hasOpenPage: jest.fn().mockReturnValueOnce(true).mockReturnValue(false), fetch: jest.fn(async () => response(304, null)) });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    setNow(4_999);
    await watch.tick();
    setNow(5_000);
    await watch.tick();
    setNow(64_999);
    await watch.tick();
    setNow(65_000);
    await watch.tick();
    expect(deps.fetch).toHaveBeenCalledTimes(3);
  });

  it('does not overlap a project run and does nothing when all pages are unchanged', async () => {
    let release: (() => void) | undefined;
    const pending = new Promise<Response>((resolve) => { release = () => resolve(response(200, [])); });
    const { deps } = createDeps({ listPjcodes: () => ['acme'], fetch: jest.fn().mockReturnValueOnce(pending), rewriteLists: jest.fn(async () => 'wrote') });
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
      fetch: jest.fn(async (url: string) => url.includes('acme') ? response(200, [{ node_id: 'new', content: { html_url: 'https://github.com/acme/repo/issues/1', node_id: 'issue-1' }, fields: [{ id: 'status-id', name: 'Status', value: { id: 'status-value', name: { raw: 'Todo by human', html: 'Todo by human' } } }] }]) : response(200, [])),
      readCachedItems: jest.fn(async (pjcode: string) => pjcode === 'acme' ? [{ url: 'https://github.com/acme/repo/issues/2', itemId: 'old', status: 'Todo by human', isClosed: false }] : []),
    });
    await createConsoleStatusWatch(deps).tick();
    expect(deps.rereadUrls).toHaveBeenCalledWith(['https://github.com/acme/repo/issues/1', 'https://github.com/acme/repo/issues/2']);
    expect(deps.rewriteLists).toHaveBeenCalledWith('acme');
    expect(deps.rewriteLists).toHaveBeenCalledWith('globex');
  });

  it('does not write when there is no cache and forgets ETags after a failed run', async () => {
    const { deps } = createDeps({ listPjcodes: () => ['acme'], readCachedItems: jest.fn(async () => null), fetch: jest.fn().mockRejectedValueOnce(new Error('failed')).mockResolvedValue(response(304, null)) });
    const watch = createConsoleStatusWatch(deps);
    await watch.tick();
    await watch.tick();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
    expect(deps.fetch).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ headers: expect.not.objectContaining({ 'if-none-match': expect.anything() }) }));
  });

  it('starts on a five second interval and stops without a further request', async () => {
    jest.useFakeTimers();
    const { deps } = createDeps({ listPjcodes: () => ['acme'], fetch: jest.fn(async () => response(304, null)) });
    const stop = startConsoleStatusWatch(deps);
    await jest.advanceTimersByTimeAsync(5_000);
    const count = deps.fetch.mock.calls.length;
    stop();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(deps.fetch).toHaveBeenCalledTimes(count);
    jest.useRealTimers();
  });
});
