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
  revision: 1,
  sinceRevision: null,
  detailProjectItemIds: details.map((detail) => String(detail.projectItemId)),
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
      revision: 1,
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
      revision: 1,
    });
  });

  it('applies a delta without deleting unchanged details and removes ids outside the complete id set', async () => {
    const store = createConsoleOfflineStore(new IDBFactory());
    const detail = (projectItemId: string, body: string) => ({
      projectItemId,
      url: `https://github.com/o/r/issues/${projectItemId}`,
      isPr: false,
      body,
      commentCount: 0,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      comments: [],
      commentsComplete: true,
      relatedOpenPullRequestUrls: [],
      revision: 6,
    });
    const full = {
      ...payload('acme', '2026-12-19T00:00:00.000Z', [
        detail('A', 'a'),
        detail('B', 'b'),
        detail('C', 'c'),
      ]),
      revision: 6,
      detailProjectItemIds: ['A', 'B', 'C'],
    };
    await store.replaceSync(full);
    await store.replaceSync({
      ...full,
      syncedAt: '2026-12-19T00:01:00.000Z',
      revision: 7,
      sinceRevision: 6,
      details: [detail('B', 'updated')],
      detailProjectItemIds: ['A', 'B', 'C'],
      completeness: { itemCount: 3, commentsCompleteCount: 3 },
    });

    await expect(store.readItemDetail('acme', 'A')).resolves.toMatchObject({
      body: 'a',
    });
    await expect(store.readItemDetail('acme', 'B')).resolves.toMatchObject({
      body: 'updated',
    });
    await expect(store.readItemDetail('acme', 'C')).resolves.toMatchObject({
      body: 'c',
    });
    await expect(store.readSyncMeta('acme')).resolves.toMatchObject({
      revision: 7,
    });

    await store.replaceSync({
      ...full,
      syncedAt: '2026-12-19T00:02:00.000Z',
      revision: 8,
      sinceRevision: 7,
      details: [],
      detailProjectItemIds: ['A', 'B'],
      completeness: { itemCount: 2, commentsCompleteCount: 2 },
    });
    await expect(store.readItemDetail('acme', 'C')).resolves.toBeNull();
  });

  it('does not modify details belonging to another project during replacement', async () => {
    const store = createConsoleOfflineStore(new IDBFactory());
    const detail = (projectItemId: string) => ({
      projectItemId,
      url: `https://github.com/o/r/issues/${projectItemId}`,
      isPr: false,
      body: projectItemId,
      commentCount: 0,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      comments: [],
      commentsComplete: true,
      relatedOpenPullRequestUrls: [],
      revision: 1,
    });
    await store.replaceSync({
      ...payload('other', '2026-12-19T00:00:00.000Z', [detail('OTHER')]),
      revision: 1,
      detailProjectItemIds: ['OTHER'],
    });
    await store.replaceSync({
      ...payload('acme', '2026-12-19T00:00:00.000Z', [detail('ACME')]),
      revision: 1,
      detailProjectItemIds: ['ACME'],
    });
    await expect(store.readItemDetail('other', 'OTHER')).resolves.toMatchObject(
      { body: 'OTHER' },
    );
  });
});

describe('console offline sync tags', () => {
  it('stores and reads a syncTag and omits it when the payload has none', async () => {
    const store = createConsoleOfflineStore(new IDBFactory());
    await store.replaceSync({
      ...payload('acme', '2026-12-19T00:00:00.000Z'),
      syncTag: 'X',
    });
    await expect(store.readSyncMeta('acme')).resolves.toMatchObject({
      syncTag: 'X',
    });
    await store.replaceSync(payload('acme', '2026-12-19T00:01:00.000Z'));
    const meta = await store.readSyncMeta('acme');
    expect(meta).not.toBeNull();
    expect(meta?.syncTag).toBeUndefined();
  });
});

describe('console offline incomplete comments', () => {
  const completeDetail = {
    projectItemId: 'PVTI_1',
    url: 'https://github.com/o/r/issues/1',
    isPr: false,
    body: 'old body',
    commentCount: 1,
    lastCommentId: 11,
    lastCommentUpdatedAt: '2026-12-18T00:00:00.000Z',
    comments: [
      {
        id: 11,
        authorLogin: 'a',
        body: 'first',
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      },
    ],
    commentsComplete: true,
    revision: 1,
    relatedOpenPullRequestUrls: [],
  };

  it('keeps the stored complete comments but takes the new body when the incoming comments are incomplete', async () => {
    const store = createConsoleOfflineStore(new IDBFactory());
    await store.replaceSync(
      payload('acme', '2026-12-18T00:00:00.000Z', [completeDetail]),
    );
    await store.replaceSync({
      ...payload('acme', '2026-12-19T00:00:00.000Z', [
        {
          ...completeDetail,
          body: 'new body',
          commentCount: 2,
          comments: [],
          lastCommentId: null,
          lastCommentUpdatedAt: null,
          commentsComplete: false,
          revision: 2,
        },
      ]),
      revision: 2,
    });
    await expect(store.readItemDetail('acme', 'PVTI_1')).resolves.toMatchObject(
      {
        body: 'new body',
        comments: completeDetail.comments,
        commentsComplete: true,
        revision: 2,
      },
    );
  });

  it('stores an incomplete detail as it arrives when no complete copy exists yet', async () => {
    const store = createConsoleOfflineStore(new IDBFactory());
    await store.replaceSync(
      payload('acme', '2026-12-19T00:00:00.000Z', [
        { ...completeDetail, comments: [], commentsComplete: false },
      ]),
    );
    await expect(store.readItemDetail('acme', 'PVTI_1')).resolves.toMatchObject(
      { body: 'old body', comments: [], commentsComplete: false },
    );
  });
});
