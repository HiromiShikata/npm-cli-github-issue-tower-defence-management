import { describe, expect, it } from 'vitest';
import type { Comment } from './Comment';
import type {
  CrossReference,
  CrossReferenceAssignment,
} from './CrossReference';
import { assignCrossReferencesToComments } from './CrossReference';

const comment = (commentId: string, createdAt: string): Comment => ({
  commentId,
  projectItemId: 'item-1',
  author: `author-${commentId}`,
  body: `body-${commentId}`,
  createdAt: new Date(createdAt),
});

const crossReference = (
  number: number,
  referencedAt: string,
): CrossReference => ({
  referencedAt: new Date(referencedAt),
  source: {
    kind: 'Issue',
    repositoryNameWithOwner: 'example/project',
    number,
    title: `Issue ${number}`,
    state: 'open',
    stateReason: null,
    url: `https://github.com/example/project/issues/${number}`,
  },
});

const crossReferenceNumbers = (assignment: CrossReferenceAssignment) => ({
  description: assignment.descriptionCrossReferences.map(
    ({ source }) => source.number,
  ),
  comments: assignment.commentCrossReferences.map((references) =>
    references.map(({ source }) => source.number),
  ),
});

describe('assignCrossReferencesToComments', () => {
  it('assigns each reference to the latest preceding comment and sorts buckets', () => {
    const comments = [
      comment('first', '2026-12-01T00:00:00Z'),
      comment('second', '2026-12-03T00:00:00Z'),
    ];
    const crossReferences = [
      crossReference(5, '2026-12-04T00:00:00Z'),
      crossReference(1, '2026-11-30T00:00:00Z'),
      crossReference(4, '2026-12-03T00:00:00Z'),
      crossReference(3, '2026-12-02T00:00:00Z'),
      crossReference(2, '2026-12-01T00:00:00Z'),
    ];
    const cases: Array<{
      comments: Comment[];
      crossReferences: CrossReference[];
      expected: { description: number[]; comments: number[][] };
    }> = [
      {
        comments,
        crossReferences,
        expected: {
          description: [1],
          comments: [
            [2, 3],
            [4, 5],
          ],
        },
      },
      {
        comments: [],
        crossReferences: [
          crossReference(8, '2026-12-02T00:00:00Z'),
          crossReference(7, '2026-12-01T00:00:00Z'),
        ],
        expected: { description: [7, 8], comments: [] },
      },
      {
        comments: [comment('only', '2026-12-03T00:00:00Z')],
        crossReferences: [],
        expected: { description: [], comments: [[]] },
      },
    ];

    for (const testCase of cases) {
      const originalComments = structuredClone(testCase.comments);
      const originalCrossReferences = structuredClone(testCase.crossReferences);
      const result = assignCrossReferencesToComments(
        testCase.comments,
        testCase.crossReferences,
      );

      expect(crossReferenceNumbers(result)).toEqual(testCase.expected);
      expect(testCase.comments).toEqual(originalComments);
      expect(testCase.crossReferences).toEqual(originalCrossReferences);
    }
  });
});
