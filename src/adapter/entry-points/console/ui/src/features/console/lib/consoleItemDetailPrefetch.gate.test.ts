import { type ConsoleApiClient, ConsoleNetworkError } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  signature: url,
});
const createClient = (release: Array<() => void>): ConsoleApiClient =>
  ({
    fetchItemBody: async () =>
      new Promise((resolve) => release.push(() => resolve('body'))),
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
