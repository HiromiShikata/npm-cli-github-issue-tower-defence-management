import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';

const TASK_URL = 'https://github.com/acme/repo/issues/1';
const RELATED_PR_URL = 'https://github.com/acme/other/pull/7';

const openTask = (): ItemDetailPrefetchTarget => ({
  url: TASK_URL,
  isPr: false,
  loadsRelatedPullRequests: true,
  signature: 'signature-task',
});

const relatedPullRequest = (url: string, body: string | null) => ({
  url,
  branchName: 'feature',
  createdAt: '2026-12-01T00:00:00Z',
  isDraft: false,
  isConflicted: false,
  mergeableStatus: 'MERGEABLE',
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isResolvedAllReviewComments: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
  ciStatusAvailability: 'AVAILABLE',
  summary:
    body === null
      ? null
      : { title: 'title', body, additions: 0, deletions: 0, changedFiles: 0 },
});

const createClient = (
  relatedPullRequests: ReturnType<typeof relatedPullRequest>[],
): ConsoleApiClient =>
  ({
    fetchItemBody: async () => 'task body',
    fetchCrossReferences: async () => [],
    fetchComments: async () => [],
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => relatedPullRequests,
    fetchIssueState: async () => ({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: null,
      stateReason: null,
    }),
    fetchPullRequestStatus: async () => ({ state: null, merged: false }),
  }) as unknown as ConsoleApiClient;

const createSignatureStore = (): ItemDetailSignatureStore => ({
  load: () => ({}),
  save: () => {},
});

const waitForPrefetchToFinish = async (
  prefetcher: ReturnType<typeof createItemDetailPrefetcher>,
): Promise<void> => {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    if (prefetcher.pendingCount() === 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('prefetch did not finish');
};

const IMAGE_IN_RELATED_BODY =
  '![shot](https://github.com/user-attachments/assets/7ce28ec0)';

describe('item detail prefetch delivers related pull request bodies for image prefetch', () => {
  it('passes the open task URL with the body of each related pull request after the task own markdown', async () => {
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client: createClient([
        relatedPullRequest(RELATED_PR_URL, IMAGE_IN_RELATED_BODY),
      ]),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      onMarkdownFetched,
    });

    await prefetcher.enqueue([openTask()]);
    await waitForPrefetchToFinish(prefetcher);

    expect(onMarkdownFetched).toHaveBeenCalledWith(TASK_URL, ['task body']);
    expect(onMarkdownFetched).toHaveBeenCalledWith(TASK_URL, [
      IMAGE_IN_RELATED_BODY,
    ]);
  });

  it('delivers an empty body for a related pull request without a summary so the other related bodies still go out', async () => {
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client: createClient([
        relatedPullRequest(RELATED_PR_URL, null),
        relatedPullRequest(
          'https://github.com/acme/other/pull/8',
          IMAGE_IN_RELATED_BODY,
        ),
      ]),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      onMarkdownFetched,
    });

    await prefetcher.enqueue([openTask()]);
    await waitForPrefetchToFinish(prefetcher);

    expect(onMarkdownFetched).toHaveBeenCalledTimes(2);
    expect(onMarkdownFetched).toHaveBeenLastCalledWith(TASK_URL, [
      '',
      IMAGE_IN_RELATED_BODY,
    ]);
  });

  it('does not deliver related pull request bodies for a target that does not load related pull requests', async () => {
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client: createClient([
        relatedPullRequest(RELATED_PR_URL, IMAGE_IN_RELATED_BODY),
      ]),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      onMarkdownFetched,
    });

    await prefetcher.enqueue([
      { ...openTask(), loadsRelatedPullRequests: false },
    ]);
    await waitForPrefetchToFinish(prefetcher);

    expect(onMarkdownFetched).toHaveBeenCalledTimes(1);
    expect(onMarkdownFetched).toHaveBeenCalledWith(TASK_URL, ['task body']);
  });
});
