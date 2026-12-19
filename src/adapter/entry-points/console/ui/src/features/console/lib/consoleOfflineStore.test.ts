import { IDBFactory } from 'fake-indexeddb';
import { createConsoleOfflineStore } from './consoleOfflineStore';

const payload = (
  pjcode: string,
  syncedAt: string,
  details: readonly Record<string, unknown>[] = [],
) => ({
  schemaVersion: 1 as const,
  pjcode,
  syncedAt,
  lists: {
    prs: {
      items: [
        { projectItemId: 'PVTI_1', url: 'https://github.com/o/r/issues/1' },
      ],
    },
  },
  details,
  completeness: {
    itemCount: details.length,
    commentsCompleteCount: details.length,
  },
});

describe('createConsoleOfflineStore', () => {
  it('replaces a project copy, removes stale rows, and reads lists and details by id or url', async () => {
    const store = createConsoleOfflineStore(new IDBFactory());
    const firstDetail = {
      projectItemId: 'PVTI_1',
      url: 'https://github.com/o/r/issues/1',
      isPr: false,
      body: 'old',
      commentCount: 0,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      comments: [],
      commentsComplete: true,
      relatedOpenPullRequestUrls: [],
    };
    const staleDetail = {
      ...firstDetail,
      projectItemId: 'PVTI_STALE',
      url: 'https://github.com/o/r/issues/9',
    };
    await store.replaceSync(
      payload('acme', '2026-12-18T00:00:00.000Z', [firstDetail, staleDetail]),
    );

    await store.replaceSync(
      payload('acme', '2026-12-19T00:00:00.000Z', [
        { ...firstDetail, body: 'new' },
      ]),
    );

    await expect(
      store.readItemDetail('acme', 'PVTI_STALE'),
    ).resolves.toBeNull();
    await expect(
      store.readItemDetailByUrl('acme', firstDetail.url),
    ).resolves.toMatchObject({ body: 'new' });
    await expect(store.readTabList('acme', 'prs')).resolves.toMatchObject({
      syncedAt: '2026-12-19T00:00:00.000Z',
      list: { items: [{ projectItemId: 'PVTI_1' }] },
    });
    await expect(store.readSyncMeta('acme')).resolves.toEqual({
      syncedAt: '2026-12-19T00:00:00.000Z',
      itemCount: 1,
      commentsCompleteCount: 1,
    });
  });
});
