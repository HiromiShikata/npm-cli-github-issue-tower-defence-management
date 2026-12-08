import {
  assignCrossReferencesToComments,
  formatCrossReferenceLabel,
} from './commentCrossReferences';
import type { ConsoleComment, ConsoleCrossReference } from './types';

const comment = (id: number, createdAt: string): ConsoleComment => ({
  id,
  author: 'example-user',
  body: `comment ${id}`,
  createdAt,
});

const reference = (
  number: number,
  referencedAt: string,
  repositoryNameWithOwner = 'owner/example-repo',
): ConsoleCrossReference => ({
  referencedAt,
  source: {
    kind: 'issue',
    repositoryNameWithOwner,
    number,
    title: `Example issue ${number}`,
    state: 'open',
    stateReason: null,
    url: `https://github.com/${repositoryNameWithOwner}/issues/${number}`,
  },
});

const numbersOf = (references: ConsoleCrossReference[]): number[] =>
  references.map((item) => item.source.number);

describe('assignCrossReferencesToComments', () => {
  const comments = [
    comment(1, '2026-01-01T00:01:00Z'),
    comment(2, '2026-01-01T00:02:00Z'),
    comment(3, '2026-01-01T00:03:00Z'),
  ];

  it.each([
    {
      name: 'no comments: every reference belongs to the Description',
      comments: [] as ConsoleComment[],
      references: [
        reference(10, '2026-01-01T00:00:30Z'),
        reference(11, '2026-01-01T00:05:00Z'),
      ],
      expectedCommentNumbers: [] as number[][],
      expectedDescriptionNumbers: [10, 11],
    },
    {
      name: 'no references: every list is empty and index-aligned',
      comments,
      references: [] as ConsoleCrossReference[],
      expectedCommentNumbers: [[], [], []],
      expectedDescriptionNumbers: [],
    },
    {
      name: 'reference before the first comment goes to the Description',
      comments,
      references: [reference(10, '2026-01-01T00:00:59Z')],
      expectedCommentNumbers: [[], [], []],
      expectedDescriptionNumbers: [10],
    },
    {
      name: 'reference at exactly a comment time belongs to that comment',
      comments,
      references: [reference(10, '2026-01-01T00:02:00Z')],
      expectedCommentNumbers: [[], [10], []],
      expectedDescriptionNumbers: [],
    },
    {
      name: 'reference between two comments belongs to the earlier one',
      comments,
      references: [reference(10, '2026-01-01T00:01:30Z')],
      expectedCommentNumbers: [[10], [], []],
      expectedDescriptionNumbers: [],
    },
    {
      name: 'references after the last comment belong to the last comment',
      comments,
      references: [
        reference(10, '2026-01-01T00:03:00Z'),
        reference(11, '2026-01-01T09:00:00Z'),
      ],
      expectedCommentNumbers: [[], [], [10, 11]],
      expectedDescriptionNumbers: [],
    },
    {
      name: 'several references to one comment are sorted oldest first even when given unordered',
      comments,
      references: [
        reference(12, '2026-01-01T00:02:40Z'),
        reference(10, '2026-01-01T00:02:10Z'),
        reference(11, '2026-01-01T00:02:20Z'),
      ],
      expectedCommentNumbers: [[], [10, 11, 12], []],
      expectedDescriptionNumbers: [],
    },
    {
      name: 'mixed case: Description, middle comment and last comment',
      comments,
      references: [
        reference(10, '2026-01-01T00:00:10Z'),
        reference(11, '2026-01-01T00:02:30Z'),
        reference(12, '2026-01-01T00:07:00Z'),
      ],
      expectedCommentNumbers: [[], [11], [12]],
      expectedDescriptionNumbers: [10],
    },
    {
      name: 'a single comment takes every reference at or after it',
      comments: [comment(1, '2026-01-01T00:01:00Z')],
      references: [
        reference(10, '2026-01-01T00:00:00Z'),
        reference(11, '2026-01-01T00:04:00Z'),
      ],
      expectedCommentNumbers: [[11]],
      expectedDescriptionNumbers: [10],
    },
  ])(
    '$name',
    ({
      comments: inputComments,
      references,
      expectedCommentNumbers,
      expectedDescriptionNumbers,
    }) => {
      const result = assignCrossReferencesToComments(inputComments, references);

      expect(result.commentCrossReferences).toHaveLength(inputComments.length);
      expect(result.commentCrossReferences.map(numbersOf)).toEqual(
        expectedCommentNumbers,
      );
      expect(numbersOf(result.descriptionCrossReferences)).toEqual(
        expectedDescriptionNumbers,
      );
    },
  );
});

describe('formatCrossReferenceLabel', () => {
  it.each([
    {
      name: 'same repository uses the bare number',
      source: reference(7, '2026-01-01T00:00:00Z', 'owner/example-repo').source,
      currentNameWithOwner: 'owner/example-repo',
      expected: '#7',
    },
    {
      name: 'other repository prefixes the repository name',
      source: reference(7, '2026-01-01T00:00:00Z', 'other-owner/other-repo')
        .source,
      currentNameWithOwner: 'owner/example-repo',
      expected: 'other-repo#7',
    },
    {
      name: 'same owner and different repository still prefixes',
      source: reference(8, '2026-01-01T00:00:00Z', 'owner/another-repo').source,
      currentNameWithOwner: 'owner/example-repo',
      expected: 'another-repo#8',
    },
    {
      name: 'a pull request in the same repository uses the bare number',
      source: {
        kind: 'pull_request' as const,
        repositoryNameWithOwner: 'owner/example-repo',
        number: 21,
        title: 'Example pull request 21',
        state: 'merged' as const,
        stateReason: null,
        url: 'https://github.com/owner/example-repo/pull/21',
      },
      currentNameWithOwner: 'owner/example-repo',
      expected: '#21',
    },
  ])('$name', ({ source, currentNameWithOwner, expected }) => {
    expect(formatCrossReferenceLabel(source, currentNameWithOwner)).toBe(
      expected,
    );
  });
});
