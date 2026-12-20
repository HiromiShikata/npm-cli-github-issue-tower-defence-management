import { IDBFactory } from 'fake-indexeddb';
import { createConsoleOfflineStore } from './consoleOfflineStore';

const detail = (comments: readonly unknown[], commentsComplete: boolean) => ({
  projectItemId: 'PVTI_1',
  url: 'https://github.com/acme/app/issues/1',
  isPr: false,
  body: 'body',
  commentCount: comments.length,
  lastCommentId: comments.length,
  lastCommentUpdatedAt: '2026-12-19T06:04:00.000Z',
  comments,
  commentsComplete,
  relatedOpenPullRequestUrls: ['https://github.com/acme/app/pull/2'],
  revision: 1,
});

const payload = (
  syncedAt: string,
  details: readonly Record<string, unknown>[],
) => ({
  schemaVersion: 1 as const,
  pjcode: 'acme',
  syncedAt,
  lists: {},
  details,
  revision: 1,
  sinceRevision: null,
  detailProjectItemIds: ['PVTI_1'],
  completeness: { itemCount: 1, commentsCompleteCount: details.length },
});

describe('consoleOfflineStore comment completeness', () => {
  it('keeps a complete comment copy when an incomplete payload arrives, but replaces it with a complete payload', async () => {
    const store = createConsoleOfflineStore(new IDBFactory());
    const completeComment = {
      id: 1,
      authorLogin: 'alice',
      body: 'complete',
      createdAt: '2026-12-19T06:00:00.000Z',
      updatedAt: '2026-12-19T06:00:00.000Z',
    };
    const partialComment = {
      id: 2,
      authorLogin: 'bob',
      body: 'partial',
      createdAt: '2026-12-19T06:03:00.000Z',
      updatedAt: '2026-12-19T06:03:00.000Z',
    };
    await store.replaceSync(
      payload('2026-12-19T06:04:00.000Z', [detail([completeComment], true)]),
    );

    await store.replaceSync(
      payload('2026-12-19T06:05:00.000Z', [detail([partialComment], false)]),
    );
    await expect(store.readItemDetail('acme', 'PVTI_1')).resolves.toMatchObject(
      { comments: [completeComment], commentsComplete: true },
    );

    await store.replaceSync(
      payload('2026-12-19T06:06:00.000Z', [detail([partialComment], true)]),
    );
    await expect(store.readItemDetail('acme', 'PVTI_1')).resolves.toMatchObject(
      { comments: [partialComment], commentsComplete: true },
    );
  });
});
