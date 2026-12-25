import { describe, expect, it } from 'vitest';
import type { Comment } from './Comment';
import { foldComments } from './CommentFold';
import type { ConsoleCommentFoldSettings } from './ConsoleDeviceSettings';

const comment = (commentId: string, createdAt: string): Comment => ({
  commentId,
  projectItemId: 'item-1',
  author: `author-${commentId}`,
  body: `body-${commentId}`,
  createdAt: new Date(createdAt),
});

describe('foldComments', () => {
  it('folds comments according to the oldest and latest counts', () => {
    const comments = [
      comment('one', '2026-12-01T00:00:00Z'),
      comment('two', '2026-12-02T00:00:00Z'),
      comment('three', '2026-12-03T00:00:00Z'),
      comment('four', '2026-12-04T00:00:00Z'),
      comment('five', '2026-12-05T00:00:00Z'),
    ];
    const cases: Array<{
      foldSettings: ConsoleCommentFoldSettings;
      expected: {
        isFolded: boolean;
        oldestCommentIds: string[];
        foldedCommentIds: string[];
        latestCommentIds: string[];
      };
    }> = [
      {
        foldSettings: { oldestCount: 2, latestCount: 2 },
        expected: {
          isFolded: true,
          oldestCommentIds: ['one', 'two'],
          foldedCommentIds: ['three'],
          latestCommentIds: ['four', 'five'],
        },
      },
      {
        foldSettings: { oldestCount: 0, latestCount: 2 },
        expected: {
          isFolded: true,
          oldestCommentIds: [],
          foldedCommentIds: ['one', 'two', 'three'],
          latestCommentIds: ['four', 'five'],
        },
      },
      {
        foldSettings: { oldestCount: 2, latestCount: 0 },
        expected: {
          isFolded: true,
          oldestCommentIds: ['one', 'two'],
          foldedCommentIds: ['three', 'four', 'five'],
          latestCommentIds: [],
        },
      },
      {
        foldSettings: { oldestCount: 0, latestCount: 0 },
        expected: {
          isFolded: true,
          oldestCommentIds: [],
          foldedCommentIds: ['one', 'two', 'three', 'four', 'five'],
          latestCommentIds: [],
        },
      },
      {
        foldSettings: { oldestCount: 2, latestCount: 3 },
        expected: {
          isFolded: false,
          oldestCommentIds: ['one', 'two', 'three', 'four', 'five'],
          foldedCommentIds: [],
          latestCommentIds: [],
        },
      },
    ];

    for (const testCase of cases) {
      const originalComments = structuredClone(comments);
      const result = foldComments(comments, testCase.foldSettings);

      expect(result.isFolded).toBe(testCase.expected.isFolded);
      expect(result.oldestComments.map(({ commentId }) => commentId)).toEqual(
        testCase.expected.oldestCommentIds,
      );
      expect(result.foldedComments.map(({ commentId }) => commentId)).toEqual(
        testCase.expected.foldedCommentIds,
      );
      expect(result.latestComments.map(({ commentId }) => commentId)).toEqual(
        testCase.expected.latestCommentIds,
      );
      expect(comments).toEqual(originalComments);
    }
  });

  it('keeps an empty comment list unfolded', () => {
    expect(foldComments([], { oldestCount: 0, latestCount: 0 })).toEqual({
      isFolded: false,
      oldestComments: [],
      foldedComments: [],
      latestComments: [],
    });
  });
});
