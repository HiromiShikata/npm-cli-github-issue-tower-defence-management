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

test('yields after every unchanged local target', async () => {
  const targets = Array.from({ length: 120 }, (_value, index) =>
    createTarget(index),
  );
  const prefetcher = createItemDetailPrefetcher({
    client: createClient(),
    signatureStore: createSignatureStore(
      Object.fromEntries(targets.map((target) => [target.url, target.signature])),
    ),
    hasLocalCopy: async () => true,
    concurrency: 25,
    onNetworkFailure: jest.fn(),
  });

  await prefetcher.enqueue(targets);

  expect(yieldToMainThread).toHaveBeenCalledTimes(120);
});
