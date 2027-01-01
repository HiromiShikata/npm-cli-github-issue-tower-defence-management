import {
  type ConsoleApiClient,
  storeFetchedItemDetailCopies,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

jest.mock('./consoleApi', () => ({
  ...jest.requireActual('./consoleApi'),
  storeFetchedItemDetailCopies: jest.fn(),
}));

const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: url,
});
const client = (
  body: (url: string, signal?: AbortSignal) => Promise<string>,
): ConsoleApiClient => ({
  fetchItemBody: body,
  fetchCrossReferences: async () => [],
  fetchComments: async () => [],
  fetchPrFiles: async () => [],
  fetchPrCommits: async () => [],
  fetchRelatedPrs: async () => [],
  fetchIssueState: async () => ({}) as never,
  fetchPullRequestStatus: async () => ({}) as never,
});
describe('console item detail prefetch pause behavior', () => {
  afterEach(() => jest.mocked(storeFetchedItemDetailCopies).mockReset());

  it('pausing preserves queued work and resume processes every queued target', async () => {
    let releaseBody!: () => void;
    let releaseSecondBody!: () => void;
    let releaseStore!: () => void;
    const fetchedBodies: string[] = [];
    const abortedBodies: string[] = [];
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const body = new Promise<string>((resolve) => {
      releaseBody = () => resolve('body');
    });
    const secondBody = new Promise<string>((resolve) => {
      releaseSecondBody = () => resolve('body-two');
    });
    jest.mocked(storeFetchedItemDetailCopies).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseStore = resolve;
        }),
    );
    const prefetcher = createItemDetailPrefetcher({
      client: client(async (url, signal) => {
        fetchedBodies.push(url);
        signal?.addEventListener('abort', () => {
          abortedBodies.push(url);
        });
        return url === 'one' ? body : secondBody;
      }),
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      gate,
    });
    await prefetcher.enqueue([target('one'), target('two')]);
    releaseBody();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (
      let tick = 0;
      tick < 300 &&
      jest.mocked(storeFetchedItemDetailCopies).mock.calls.length < 1;
      tick += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    prefetcher.pause();
    expect(prefetcher.pendingCount()).toBeGreaterThanOrEqual(0);
    expect(abortedBodies).not.toContain('one');
    expect(jest.mocked(storeFetchedItemDetailCopies)).toHaveBeenCalledTimes(1);
    releaseStore();
    prefetcher.resume();
    releaseSecondBody();
    await prefetcher.enqueue([]);
    for (
      let tick = 0;
      tick < 300 && prefetcher.pendingCount() !== 0;
      tick += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(prefetcher.pendingCount()).toBe(0);
    expect(fetchedBodies).toContain('two');
  });
});
