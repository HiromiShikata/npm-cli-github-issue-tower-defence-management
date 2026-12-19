import {
  buildConsoleSyncPayload,
  selectConsoleSyncDelta,
  type ConsoleSyncDetail,
  type ConsoleSyncPayload,
} from './consoleSyncPayload';

const comment = (id: number) => ({
  id,
  authorLogin: `author-${id}`,
  body: `comment-${id}`,
  createdAt: '2026-12-19T00:00:00.000Z',
  updatedAt: '2026-12-19T00:00:00.000Z',
});

const issue = (url: string, projectItemId: string, commentCount: number) => ({
  projectItemId,
  url,
  isPr: false,
  body: `body-${projectItemId}`,
  commentCount,
  lastCommentId: commentCount === 0 ? null : commentCount,
  lastCommentUpdatedAt: commentCount === 0 ? null : '2026-12-19T00:00:00.000Z',
  relatedOpenPullRequestUrls: [`${url}/pull/9`],
});

describe('buildConsoleSyncPayload', () => {
  it.each([
    {
      name: 'deduplicates items shared by tabs and includes story items',
      lists: {
        prs: {
          items: [
            {
              projectItemId: 'PVTI_1',
              url: 'https://github.com/o/r/issues/1',
              isPr: false,
            },
            {
              projectItemId: 'PVTI_2',
              url: 'https://github.com/o/r/pull/2',
              isPr: true,
            },
          ],
        },
        stories: {
          items: [
            {
              projectItemId: 'PVTI_1',
              url: 'https://github.com/o/r/issues/1',
              isPr: false,
            },
            {
              projectItemId: 'PVTI_3',
              url: 'https://github.com/o/r/issues/3',
              isPr: false,
            },
          ],
        },
      },
      issues: {
        'https://github.com/o/r/issues/1': issue(
          'https://github.com/o/r/issues/1',
          'PVTI_1',
          1,
        ),
        'https://github.com/o/r/pull/2': issue(
          'https://github.com/o/r/pull/2',
          'PVTI_2',
          0,
        ),
        'https://github.com/o/r/issues/3': issue(
          'https://github.com/o/r/issues/3',
          'PVTI_3',
          1,
        ),
      },
      commentsByUrl: {
        'https://github.com/o/r/issues/1': {
          comments: [comment(1)],
          commentCount: 1,
        },
        'https://github.com/o/r/pull/2': { comments: [], commentCount: 0 },
        'https://github.com/o/r/issues/3': {
          comments: [comment(3)],
          commentCount: 1,
        },
      },
      expectedItemCount: 3,
      expectedCompleteCount: 3,
      expectedDetails: [
        {
          projectItemId: 'PVTI_1',
          body: 'body-PVTI_1',
          comments: [comment(1)],
          commentsComplete: true,
          relatedOpenPullRequestUrls: [
            'https://github.com/o/r/issues/1/pull/9',
          ],
        },
        {
          projectItemId: 'PVTI_2',
          body: 'body-PVTI_2',
          comments: [],
          commentsComplete: true,
          relatedOpenPullRequestUrls: ['https://github.com/o/r/pull/2/pull/9'],
        },
        {
          projectItemId: 'PVTI_3',
          body: 'body-PVTI_3',
          comments: [comment(3)],
          commentsComplete: true,
          relatedOpenPullRequestUrls: [
            'https://github.com/o/r/issues/3/pull/9',
          ],
        },
      ],
    },
    {
      name: 'marks a mismatched comment record incomplete and keeps the cached comments',
      lists: {
        prs: {
          items: [
            {
              projectItemId: 'PVTI_4',
              url: 'https://github.com/o/r/issues/4',
              isPr: false,
            },
          ],
        },
      },
      issues: {
        'https://github.com/o/r/issues/4': issue(
          'https://github.com/o/r/issues/4',
          'PVTI_4',
          2,
        ),
      },
      commentsByUrl: {
        'https://github.com/o/r/issues/4': {
          comments: [comment(4)],
          commentCount: 1,
        },
      },
      expectedItemCount: 1,
      expectedCompleteCount: 0,
      expectedDetails: [
        {
          projectItemId: 'PVTI_4',
          body: 'body-PVTI_4',
          comments: [comment(4)],
          commentsComplete: false,
          relatedOpenPullRequestUrls: [
            'https://github.com/o/r/issues/4/pull/9',
          ],
        },
      ],
    },
  ])(
    '$name',
    ({
      lists,
      issues,
      commentsByUrl,
      expectedItemCount,
      expectedCompleteCount,
      expectedDetails,
    }) => {
      const payload = buildConsoleSyncPayload({
        pjcode: 'acme',
        syncedAt: '2026-12-19T00:00:00.000Z',
        lists,
        issues,
        commentsByUrl,
      });

      expect(payload.schemaVersion).toBe(1);
      expect(payload.lists).toEqual(lists);
      expect(payload.details).toHaveLength(expectedItemCount);
      expect(payload.completeness).toEqual({
        itemCount: expectedItemCount,
        commentsCompleteCount: expectedCompleteCount,
      });
      for (const expectedDetail of expectedDetails) {
        expect(
          payload.details.find(
            (detail: ConsoleSyncPayload['details'][number]) =>
              detail.projectItemId === expectedDetail.projectItemId,
          ),
        ).toMatchObject(expectedDetail);
      }
    },
  );

  it('collects nested Stories items and their complete details', () => {
    const storyUrl = 'https://github.com/o/r/issues/10';
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00.000Z',
      lists: {
        stories: {
          stories: [
            {
              items: [
                {
                  projectItemId: 'PVTI_story',
                  url: storyUrl,
                  isPr: false,
                },
              ],
            },
          ],
        },
      },
      issues: {
        [storyUrl]: issue(storyUrl, 'PVTI_story', 2),
      },
      commentsByUrl: {
        [storyUrl]: {
          comments: [comment(1), comment(2)],
          commentCount: 2,
        },
      },
    });

    expect(payload.details).toHaveLength(1);
    expect(payload.details[0]).toMatchObject({
      projectItemId: 'PVTI_story',
      body: 'body-PVTI_story',
      comments: [comment(1), comment(2)],
      commentsComplete: true,
    });
    expect(payload.detailProjectItemIds).toEqual(['PVTI_story']);
    expect(payload.completeness).toEqual({
      itemCount: 1,
      commentsCompleteCount: 1,
    });
  });

  it('counts a listed item with a missing issue record without counting it as a complete detail', () => {
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00.000Z',
      lists: {
        prs: {
          items: [
            {
              projectItemId: 'PVTI_missing',
              url: 'https://github.com/o/r/issues/404',
              isPr: false,
            },
          ],
        },
      },
      issues: {},
      commentsByUrl: {},
    });

    expect(payload.details).toHaveLength(0);
    expect(payload.completeness).toEqual({
      itemCount: 1,
      commentsCompleteCount: 0,
    });
  });

  it('assigns and preserves detail revisions while changing only changed content', () => {
    const first = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00.000Z',
      lists: {
        prs: {
          items: [
            { projectItemId: 'PVTI_same', url: 'https://github.com/o/r/issues/1', isPr: false },
            { projectItemId: 'PVTI_changed', url: 'https://github.com/o/r/issues/2', isPr: false },
          ],
        },
      },
      issues: {
        'https://github.com/o/r/issues/1': issue('https://github.com/o/r/issues/1', 'PVTI_same', 0),
        'https://github.com/o/r/issues/2': issue('https://github.com/o/r/issues/2', 'PVTI_changed', 0),
      },
      commentsByUrl: {},
    });
    const second = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T01:00:00.000Z',
      previousRevision: 5,
      previousDetails: first.details,
      lists: {
        prs: {
          items: [
            { projectItemId: 'PVTI_same', url: 'https://github.com/o/r/issues/1', isPr: false },
            { projectItemId: 'PVTI_changed', url: 'https://github.com/o/r/issues/2', isPr: false },
          ],
        },
      },
      issues: {
        'https://github.com/o/r/issues/1': issue('https://github.com/o/r/issues/1', 'PVTI_same', 0),
        'https://github.com/o/r/issues/2': { ...issue('https://github.com/o/r/issues/2', 'PVTI_changed', 0), body: 'changed-body' },
      },
      commentsByUrl: {},
    });

    expect(first.revision).toBe(1);
    expect(first.details.every((detail) => detail.revision === 1)).toBe(true);
    expect(second.revision).toBe(6);
    expect(second.details.find((detail) => detail.projectItemId === 'PVTI_same')?.revision).toBe(1);
    expect(second.details.find((detail) => detail.projectItemId === 'PVTI_changed')?.revision).toBe(6);
  });

  it('treats a previous detail without a numeric revision as changed', () => {
    const current = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00.000Z',
      previousRevision: 5,
      previousDetails: [
        {
          ...issue('https://github.com/o/r/issues/1', 'PVTI_1', 0),
          revision: 'invalid',
        } as unknown as ConsoleSyncDetail,
      ],
      lists: { prs: { items: [{ projectItemId: 'PVTI_1', url: 'https://github.com/o/r/issues/1', isPr: false }] } },
      issues: { 'https://github.com/o/r/issues/1': issue('https://github.com/o/r/issues/1', 'PVTI_1', 0) },
      commentsByUrl: {},
    });

    expect(current.details[0].revision).toBe(6);
  });
});

describe('selectConsoleSyncDelta', () => {
  const payload = {
    schemaVersion: 1 as const,
    pjcode: 'acme',
    syncedAt: '2026-12-19T00:00:00.000Z',
    revision: 6,
    sinceRevision: null,
    lists: { prs: { items: [] } },
    details: [
      { projectItemId: 'A', revision: 1 },
      { projectItemId: 'B', revision: 4 },
      { projectItemId: 'C', revision: 6 },
    ],
    detailProjectItemIds: ['A', 'B', 'C'],
    completeness: { itemCount: 3, commentsCompleteCount: 3 },
  } as unknown as ConsoleSyncPayload;

  it.each([
    { sinceRevision: null, expectedSince: null, expectedIds: ['A', 'B', 'C'] },
    { sinceRevision: 4, expectedSince: 4, expectedIds: ['C'] },
    { sinceRevision: 6, expectedSince: 6, expectedIds: [] },
    { sinceRevision: 7, expectedSince: null, expectedIds: ['A', 'B', 'C'] },
  ])('selects the expected full or delta payload for sinceRevision $sinceRevision', ({ sinceRevision, expectedSince, expectedIds }) => {
    const selected = selectConsoleSyncDelta(payload, sinceRevision);
    expect(selected.sinceRevision).toBe(expectedSince);
    expect(selected.details.map((detail) => detail.projectItemId)).toEqual(expectedIds);
    expect(selected.revision).toBe(6);
    expect(selected.detailProjectItemIds).toEqual(['A', 'B', 'C']);
    expect(selected.completeness).toBe(payload.completeness);
  });
});
