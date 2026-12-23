import { type ConsoleApiClient, ConsoleNetworkError } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: url,
});
const createClient = (release: Array<() => void>): ConsoleApiClient =>
  ({
    fetchItemBody: async () =>
      new Promise((resolve) => release.push(() => resolve('body'))),
    fetchCrossReferences: async () => [],
    fetchComments: async () => [],
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: null,
      stateReason: null,
    }),
    fetchPullRequestStatus: async () => ({ state: null, merged: false }),
  }) as unknown as ConsoleApiClient;
const store = () => ({ load: () => ({}), save: jest.fn() });

describe('item detail prefetch priority gate integration', () => {
  it('pauses and requeues a target after a network failure', async () => {
    const onNetworkFailure = jest.fn();
    const client = createClient([]);
    client.fetchItemBody = jest
      .fn()
      .mockRejectedValue(new ConsoleNetworkError('offline'));
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure,
    });
    await prefetcher.enqueue([target('item')]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onNetworkFailure).toHaveBeenCalledTimes(1);
    expect(prefetcher.pendingCount()).toBe(1);
  });

  it('aborts in-flight targets, requeues them first, and resumes without network failure', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const started: string[] = [];
    const onNetworkFailure = jest.fn();
    const client = {
      ...createClient([]),
      fetchItemBody: jest.fn((url: string, signal?: AbortSignal) => {
        started.push(url);
        if (url === 'first') {
          return new Promise<string>((_resolveBody, reject) => {
            signal?.addEventListener('abort', () =>
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              ),
            );
            if (signal?.aborted) {
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              );
            }
          });
        }
        return Promise.resolve('body');
      }),
    } as unknown as ConsoleApiClient;
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure,
      gate,
    });

    await prefetcher.enqueue([target('first'), target('second')]);
    await Promise.resolve();
    expect(started).toEqual(['first']);
    let resolveForeground!: () => void;
    const foreground = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveForeground = resolve;
        }),
    );
    expect(prefetcher.pendingCount()).toBe(2);
    expect(onNetworkFailure).not.toHaveBeenCalled();
    resolveForeground();
    await foreground;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(['first', 'first']);
    expect(onNetworkFailure).not.toHaveBeenCalled();
  });

  it('does not warn or duplicate a target requeued after an abort', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const client = createClient([]);
    const fetchItemBody = jest.fn(
      (url: string, signal?: AbortSignal): Promise<string> => {
        if (url !== 'aborted') return Promise.resolve('body');
        if (signal?.aborted) {
          return Promise.reject(
            Object.assign(new Error('aborted'), { name: 'AbortError' }),
          );
        }
        if (fetchItemBody.mock.calls.length === 1) {
          return new Promise<string>((_resolve, reject) => {
            signal?.addEventListener('abort', () =>
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              ),
            );
          });
        }
        return Promise.resolve('body');
      },
    );
    client.fetchItemBody = fetchItemBody;
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      gate,
    });

    try {
      await prefetcher.enqueue([target('aborted')]);
      await Promise.resolve();
      let resolveForeground!: () => void;
      const foreground = gate.runForeground(
        () =>
          new Promise<void>((resolve) => {
            resolveForeground = resolve;
          }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      await prefetcher.enqueue([target('aborted')]);
      resolveForeground();
      await foreground;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(consoleWarn).not.toHaveBeenCalled();
      expect(client.fetchItemBody).toHaveBeenCalledTimes(2);
    } finally {
      consoleWarn.mockRestore();
    }
  });

  it('does not start a target while foreground work is pending and resumes afterwards', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const release: Array<() => void> = [];
    const client = createClient(release);
    const prefetcherOptions = {
      client,
      signatureStore: store(),
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    };
    Object.assign(prefetcherOptions, { gate });
    const prefetcher = createItemDetailPrefetcher(prefetcherOptions);
    let resolveForeground!: () => void;
    const foreground = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveForeground = resolve;
        }),
    );
    await prefetcher.enqueue([target('item')]);
    expect(release).toHaveLength(0);
    resolveForeground();
    await foreground;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(release).toHaveLength(1);
    release[0]();
  });
});

describe('item detail prefetch against a competing background listener', () => {
  it('starts a detail target on the second freed speculative slot when a competing listener registered earlier takes the first', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const heldCompetingReleases: Array<() => void> = [];
    const takeCompetingSlots = (): void => {
      for (
        let release = gate.tryStartBackground();
        release !== null;
        release = gate.tryStartBackground()
      ) {
        heldCompetingReleases.push(release);
      }
    };
    gate.onBackgroundMayStart(takeCompetingSlots);
    takeCompetingSlots();
    const started: string[] = [];
    const client = {
      ...createClient([]),
      fetchItemBody: jest.fn(async (url: string) => {
        started.push(url);
        return 'body';
      }),
    } as unknown as ConsoleApiClient;
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store(),
      hasLocalCopy: async () => false,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
      gate,
    });
    await prefetcher.enqueue([target('item-1'), target('item-2')]);
    expect(started).toEqual([]);
    heldCompetingReleases.shift()?.();
    expect(started).toEqual([]);
    heldCompetingReleases.shift()?.();
    expect(started).toEqual(['item-1']);
  });
});
