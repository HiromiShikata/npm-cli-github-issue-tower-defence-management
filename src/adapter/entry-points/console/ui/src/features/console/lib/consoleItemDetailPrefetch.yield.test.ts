jest.mock('./yieldToMainThread', () => ({
  yieldToMainThread: jest.fn().mockResolvedValue(undefined),
}));

import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';
import { yieldToMainThread } from './yieldToMainThread';

const mockedYieldToMainThread = jest.mocked(yieldToMainThread);

const createTarget = (index: number): ItemDetailPrefetchTarget => ({
  url: `https://github.com/acme/repo/issues/${index}`,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: `signature-${index}`,
});

const createClient = (): ConsoleApiClient => ({
  fetchItemBody: async () => '',
  fetchCrossReferences: async () => [],
  fetchComments: async () => [],
  fetchPrFiles: async () => [],
  fetchPrCommits: async () => [],
  fetchRelatedPrs: async () => [],
  fetchIssueState: async () => ({}) as never,
  fetchPullRequestStatus: async () => ({}) as never,
});

const createSignatureStore = (
  initial: Record<string, string>,
): ItemDetailSignatureStore => ({
  load: () => ({ ...initial }),
  save: jest.fn(),
});

const createLocalPrefetcher = (
  targets: ItemDetailPrefetchTarget[],
): ReturnType<typeof createItemDetailPrefetcher> =>
  createItemDetailPrefetcher({
    client: createClient(),
    signatureStore: createSignatureStore(
      Object.fromEntries(
        targets.map((target) => [target.url, target.signature]),
      ),
    ),
    hasLocalCopy: async () => true,
    concurrency: 25,
    onNetworkFailure: jest.fn(),
  });

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('does not yield when the synchronous slice budget is not exceeded', async () => {
  jest.spyOn(performance, 'now').mockReturnValue(0);
  const targets = Array.from({ length: 120 }, (_value, index) =>
    createTarget(index),
  );
  const prefetcher = createLocalPrefetcher(targets);

  await prefetcher.enqueue(targets);

  expect(mockedYieldToMainThread).toHaveBeenCalledTimes(0);
});

test('yields when the synchronous slice budget is exceeded', async () => {
  let elapsedMilliseconds = 0;
  jest
    .spyOn(performance, 'now')
    .mockImplementation(() => (elapsedMilliseconds += 10));
  const targets = Array.from({ length: 120 }, (_value, index) =>
    createTarget(index),
  );
  const prefetcher = createLocalPrefetcher(targets);

  await prefetcher.enqueue(targets);

  expect(mockedYieldToMainThread.mock.calls.length).toBeGreaterThan(0);
  expect(mockedYieldToMainThread.mock.calls.length).toBeLessThan(120);
  expect(mockedYieldToMainThread.mock.calls.length).toBeGreaterThanOrEqual(
    120 / 5 - 2,
  );
});
