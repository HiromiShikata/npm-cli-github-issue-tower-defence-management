import {
  buildConsoleSyncPayload,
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
});
