import type { ConsoleApiClient } from './consoleApi';
import { syncConsoleProjectDetails } from './consoleDetailSync';
import {
  createItemDetailPrefetcher,
  ITEM_DETAIL_BACKFILL_CONCURRENCY,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

jest.mock('./yieldToMainThread', () => ({
  yieldToMainThread: jest.fn().mockResolvedValue(undefined),
}));

import {
  type ConsoleListsResponse,
  syncConsoleProjectLists,
} from './consoleListSync';
import { yieldToMainThread } from './yieldToMainThread';

const target = (index: number): ItemDetailPrefetchTarget => ({
  url: `https://github.com/example-owner/example-repo/issues/${index}`,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: `signature-${index}`,
});

const clientWithBodyGate = (
  onStart: () => void,
  waitForRelease: () => Promise<void>,
): ConsoleApiClient => ({
  fetchItemBody: async () => {
    onStart();
    await waitForRelease();
    return 'body';
  },
  fetchComments: async () => [],
  fetchCrossReferences: async () => [],
  fetchPrFiles: async () => [],
  fetchPrCommits: async () => [],
  fetchRelatedPrs: async () => [],
  fetchIssueState: async () => ({}) as never,
  fetchPullRequestStatus: async () => ({}) as never,
});

describe('console backfill scheduling budgets', () => {
  it('yields while applying full list rows in batches of at most 50', async () => {
    const rows = Array.from({ length: 120 }, (_value, index) => ({
      projectItemId: `item-${index}`,
    }));
    const response: ConsoleListsResponse = {
      revision: 2,
      mode: 'full',
      removedTabs: [],
      tabs: {
        prs: {
          document: {},
          order: rows.map((row) => row.projectItemId),
          upserts: rows.map((row) => ({ id: row.projectItemId, row })),
        },
      },
    };
    const result = await syncConsoleProjectLists({
      pjcode: 'example-project',
      readStored: async () => null,
      writeStored: async () => undefined,
      fetchLists: async () => response,
      signal: new AbortController().signal,
    });
    expect(Object.keys(result.stored.tabs.prs.rows)).toHaveLength(120);
    expect(
      jest.mocked(yieldToMainThread).mock.calls.length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('keeps detail HTTP backfill at two requests in flight', async () => {
    expect(ITEM_DETAIL_BACKFILL_CONCURRENCY).toBe(2);
    let active = 0;
    let maximum = 0;
    const releases: Array<() => void> = [];
    const prefetcher = createItemDetailPrefetcher({
      client: clientWithBodyGate(
        () => {
          active += 1;
          maximum = Math.max(maximum, active);
        },
        () =>
          new Promise<void>((resolve) => {
            releases.push(() => {
              active -= 1;
              resolve();
            });
          }),
      ),
      signatureStore: { load: () => ({}), save: () => undefined },
      hasLocalCopy: async () => false,
      concurrency: ITEM_DETAIL_BACKFILL_CONCURRENCY,
      onNetworkFailure: () => undefined,
    });
    await prefetcher.enqueue([target(1), target(2), target(3), target(4)]);
    await Promise.resolve();
    expect(maximum).toBeLessThanOrEqual(2);
    releases.forEach((release) => {
      release();
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });

  it('splits detail IndexedDB writes into transactions of at most 25 records', async () => {
    const writeBatches: number[] = [];
    const details = Array.from({ length: 60 }, (_value, index) => ({
      projectItemId: `item-${index}`,
      revision: 2,
      detail: { projectItemId: `item-${index}` },
    }));
    await syncConsoleProjectDetails({
      pjcode: 'example-project',
      readRevision: async () => null,
      writeRevision: async () => undefined,
      replaceAll: async () => undefined,
      writeDetails: async (_pjcode, batch) => {
        writeBatches.push(batch.length);
      },
      deleteDetails: async () => undefined,
      fetchPage: async () => ({
        revision: 2,
        mode: 'full',
        details,
        removedDetails: [],
        nextOffset: null,
      }),
      signal: new AbortController().signal,
    });
    expect(writeBatches).toEqual([25, 25, 10]);
  });
});
