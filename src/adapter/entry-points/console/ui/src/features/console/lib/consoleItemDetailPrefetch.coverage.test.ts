import type { ConsoleApiClient } from './consoleApi';
import {
  CONSOLE_ITEM_DETAIL_PREFETCH_CONCURRENCY,
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';
import {
  CONSOLE_BACKGROUND_REQUEST_LIMIT,
  createConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';

const SIMULATED_LATENCY_MS = 100;
const ITEM_COUNT = 70;
const COVERAGE_BUDGET_MS = 4000;

type RecordedCall = {
  resource: string;
  url: string;
  requestedAtMs: number;
};

const createRecordingClient = (calls: RecordedCall[], startedAtMs: number) => {
  const record =
    <T>(resource: string, value: T) =>
    (url: string): Promise<T> => {
      calls.push({ resource, url, requestedAtMs: Date.now() - startedAtMs });
      return new Promise<T>((resolve) => {
        setTimeout(() => resolve(value), SIMULATED_LATENCY_MS);
      });
    };
  return {
    fetchItemBody: record('body', 'body'),
    fetchCrossReferences: async () => [],
    fetchComments: record('comments', []),
    fetchIssueState: record('state', {
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: null,
      stateReason: null,
    }),
    fetchPrFiles: record('files', []),
    fetchPrCommits: record('commits', []),
    fetchPullRequestStatus: record('status', {
      found: true,
      isConflicted: false,
    }),
    fetchRelatedPrs: record('relatedPrs', []),
  } as unknown as ConsoleApiClient;
};

const targetAt = (
  index: number,
  signature = 'v1',
): ItemDetailPrefetchTarget => ({
  url: `https://github.com/o/r/${index % 5 === 0 ? 'pull' : 'issues'}/${index}`,
  isPr: index % 5 === 0,
  loadsRelatedPullRequests: false,
  signature,
});

const createSignatureStore = () => {
  let stored: Record<string, string> = {};
  return {
    load: () => ({ ...stored }),
    save: jest.fn((signatures: Record<string, string>) => {
      stored = { ...signatures };
    }),
  };
};

const createPrefetcherUnderTest = (
  calls: RecordedCall[],
  store = createSignatureStore(),
  hasLocalCopy: () => Promise<boolean> = async () => false,
) => {
  const startedAtMs = Date.now();
  const gate = createConsoleRequestPriorityGate({
    backgroundLimit: CONSOLE_BACKGROUND_REQUEST_LIMIT,
  });
  const prefetcher = createItemDetailPrefetcher({
    client: createRecordingClient(calls, startedAtMs),
    signatureStore: store,
    hasLocalCopy,
    concurrency: CONSOLE_ITEM_DETAIL_PREFETCH_CONCURRENCY,
    onNetworkFailure: jest.fn(),
    gate,
  });
  return { prefetcher, store };
};

const drain = async (prefetcher: { pendingCount: () => number }) => {
  for (let step = 0; step < 400 && prefetcher.pendingCount() > 0; step += 1) {
    await jest.advanceTimersByTimeAsync(SIMULATED_LATENCY_MS);
  }
};

describe('item detail prefetch comment coverage of a full tab', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('requests the comments and body of all 70 items before the state and pull request resources of the later items', async () => {
    const calls: RecordedCall[] = [];
    const { prefetcher } = createPrefetcherUnderTest(calls);
    await prefetcher.enqueue(
      Array.from({ length: ITEM_COUNT }, (_, index) => targetAt(index)),
    );
    await drain(prefetcher);

    const indexOfLast = (resource: string) =>
      calls.reduce(
        (last, call, index) => (call.resource === resource ? index : last),
        -1,
      );
    const laterItemUrls = new Set(
      Array.from(
        { length: ITEM_COUNT - 10 },
        (_, offset) => targetAt(offset + 10).url,
      ),
    );
    const firstLaterItemOtherResource = calls.findIndex(
      (call) =>
        laterItemUrls.has(call.url) &&
        call.resource !== 'comments' &&
        call.resource !== 'body',
    );
    expect(indexOfLast('comments')).toBeGreaterThanOrEqual(0);
    expect(indexOfLast('comments')).toBeLessThan(firstLaterItemOtherResource);
    expect(indexOfLast('body')).toBeLessThan(firstLaterItemOtherResource);
  });

  it('has requested the comments and body of all 70 items within 4000 ms of simulated time when every call takes 100 ms', async () => {
    const calls: RecordedCall[] = [];
    const { prefetcher } = createPrefetcherUnderTest(calls);
    await prefetcher.enqueue(
      Array.from({ length: ITEM_COUNT }, (_, index) => targetAt(index)),
    );
    await jest.advanceTimersByTimeAsync(COVERAGE_BUDGET_MS);

    const commentsRequestedUrls = new Set(
      calls
        .filter((call) => call.resource === 'comments')
        .map((call) => call.url),
    );
    const bodyRequestedUrls = new Set(
      calls.filter((call) => call.resource === 'body').map((call) => call.url),
    );
    const lastCommentsRequestAtMs = Math.max(
      ...calls
        .filter((call) => call.resource === 'comments')
        .map((call) => call.requestedAtMs),
    );
    expect({
      itemsWithRequestedComments: commentsRequestedUrls.size,
      itemsWithRequestedBody: bodyRequestedUrls.size,
    }).toEqual({
      itemsWithRequestedComments: ITEM_COUNT,
      itemsWithRequestedBody: ITEM_COUNT,
    });
    expect(lastCommentsRequestAtMs).toBeLessThanOrEqual(COVERAGE_BUDGET_MS);
  });

  it('still fetches every other resource of every item after the comments, and saves each signature only after the full set finished', async () => {
    const calls: RecordedCall[] = [];
    const { prefetcher, store } = createPrefetcherUnderTest(calls);
    const targets = Array.from({ length: 12 }, (_, index) => targetAt(index));
    await prefetcher.enqueue(targets);
    await drain(prefetcher);

    const resourcesOf = (url: string) =>
      calls
        .filter((call) => call.url === url)
        .map((call) => call.resource)
        .sort();
    for (const target of targets) {
      expect(resourcesOf(target.url)).toEqual(
        target.isPr
          ? ['body', 'comments', 'commits', 'files', 'state', 'status']
          : ['body', 'comments', 'state'],
      );
    }
    const finalSignatures = store.load();
    expect(
      Object.keys(finalSignatures)
        .filter((key) => !key.startsWith('essentials:'))
        .sort(),
    ).toEqual(targets.map((target) => target.url).sort());
    expect(
      Object.keys(finalSignatures)
        .filter((key) => key.startsWith('essentials:'))
        .map((key) => key.slice('essentials:'.length))
        .sort(),
    ).toEqual(targets.map((target) => target.url).sort());
  });

  it('does not save the signature of an item while one of its resources is still being fetched', async () => {
    const calls: RecordedCall[] = [];
    const { prefetcher, store } = createPrefetcherUnderTest(calls);
    const only = targetAt(5);
    await prefetcher.enqueue([only]);
    await jest.advanceTimersByTimeAsync(SIMULATED_LATENCY_MS);
    expect(store.save).not.toHaveBeenCalled();
    await drain(prefetcher);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(store.load()[only.url]).toBe('v1');
  });

  it('fetches the comments again for an item whose signature changed after a completed prefetch and skips an unchanged one with a stored copy', async () => {
    const calls: RecordedCall[] = [];
    const { prefetcher } = createPrefetcherUnderTest(
      calls,
      createSignatureStore(),
      async () => true,
    );
    const changed = targetAt(1);
    const unchanged = targetAt(2);
    await prefetcher.enqueue([changed, unchanged]);
    await drain(prefetcher);
    const commentsRequestsAfterFirstRun = calls.filter(
      (call) => call.resource === 'comments',
    ).length;

    await prefetcher.enqueue([{ ...changed, signature: 'v2' }, unchanged]);
    await drain(prefetcher);

    const commentsRequestsAfterSecondRun = calls.filter(
      (call) => call.resource === 'comments',
    );
    expect(commentsRequestsAfterFirstRun).toBe(2);
    expect(commentsRequestsAfterSecondRun.length).toBe(3);
    expect(commentsRequestsAfterSecondRun[2].url).toBe(changed.url);
  });
});
