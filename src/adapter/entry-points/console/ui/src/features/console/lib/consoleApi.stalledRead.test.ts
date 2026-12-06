import {
  ConsoleNetworkError,
  createConsoleApiClient,
  runWithNetworkTimeout,
} from './consoleApi';
import { CONSOLE_DETAIL_READ_TIMEOUT_MS } from './consoleTimings';
import { ResourceCache } from './resourceCache';

const ITEM_URL = 'https://github.com/o/r/issues/1';

const stalledFetch = (): jest.Mock =>
  jest.fn(
    (_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }),
  );

describe('console item detail reads over a stalled network', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it('turns a request that never answers into a network failure', async () => {
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;
    const outcome = createConsoleApiClient()
      .fetchItemBody(ITEM_URL)
      .then(
        () => 'resolved',
        (cause: unknown) => cause,
      );

    await jest.advanceTimersByTimeAsync(120000);

    expect(await outcome).toBeInstanceOf(ConsoleNetworkError);
  });

  it('turns a response whose body never finishes into a network failure', async () => {
    globalThis.fetch = jest.fn(
      (_url: string, init?: { signal?: AbortSignal }) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise<never>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(
                  Object.assign(new Error('aborted'), { name: 'AbortError' }),
                );
              });
            }),
        }),
    ) as unknown as typeof fetch;
    const outcome = createConsoleApiClient()
      .fetchComments(ITEM_URL)
      .then(
        () => 'resolved',
        (cause: unknown) => cause,
      );

    await jest.advanceTimersByTimeAsync(120000);

    expect(await outcome).toBeInstanceOf(ConsoleNetworkError);
  });

  it('does not hand the timed-out request to a reopened item and starts a new one', async () => {
    const fetchMock = stalledFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const client = createConsoleApiClient();
    const cache = new ResourceCache<string>(client.fetchItemBody);

    const first = cache.load('k', ITEM_URL).then(
      () => 'resolved',
      (cause: unknown) => cause,
    );
    await jest.advanceTimersByTimeAsync(120000);
    await first;
    const second = cache.load('k', ITEM_URL).then(
      () => 'resolved',
      (cause: unknown) => cause,
    );
    await jest.advanceTimersByTimeAsync(120000);
    await second;

    expect(fetchMock.mock.calls.length).toBe(2);
  });
});

describe('console item detail read timeout boundary', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it('fails exactly when the detail read timeout elapses and not before', async () => {
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;
    let settled = false;
    const outcome = createConsoleApiClient()
      .fetchItemBody(ITEM_URL)
      .then(
        () => 'resolved',
        (cause: unknown) => {
          settled = true;
          return cause;
        },
      );

    await jest.advanceTimersByTimeAsync(CONSOLE_DETAIL_READ_TIMEOUT_MS - 1);
    const settledBefore = settled;
    await jest.advanceTimersByTimeAsync(1);

    expect({ settledBefore, settledAt: settled }).toEqual({
      settledBefore: false,
      settledAt: true,
    });
    expect(await outcome).toBeInstanceOf(ConsoleNetworkError);
  });

  it('keeps a caller abort as an abort instead of a network failure', async () => {
    globalThis.fetch = stalledFetch() as unknown as typeof fetch;
    const controller = new AbortController();
    const outcome = createConsoleApiClient()
      .fetchItemBody(ITEM_URL, controller.signal)
      .then(
        () => 'resolved',
        (cause: unknown) => cause,
      );

    controller.abort();

    expect(await outcome).toMatchObject({ name: 'AbortError' });
  });
});

describe('runWithNetworkTimeout', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives up on a task that ignores its abort signal', async () => {
    const outcome = runWithNetworkTimeout(
      () => new Promise<never>(() => undefined),
      1000,
    ).then(
      () => 'resolved',
      (cause: unknown) => cause,
    );

    await jest.advanceTimersByTimeAsync(1000);

    expect(await outcome).toBeInstanceOf(ConsoleNetworkError);
  });

  it('returns the value of a task that finishes in time and leaves no timer behind', async () => {
    const value = await runWithNetworkTimeout(async () => 'done', 1000);

    expect({ value, timers: jest.getTimerCount() }).toEqual({
      value: 'done',
      timers: 0,
    });
  });
});
