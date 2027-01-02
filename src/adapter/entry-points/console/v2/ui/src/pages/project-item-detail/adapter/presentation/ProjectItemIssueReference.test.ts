import { describe, expect, it } from 'vitest';
import {
  buildReferenceTitles,
  parseIssueReferenceUrl,
  referenceTitleKey,
  splitIssueReferences,
} from './ProjectItemIssueReference';

describe('parseIssueReferenceUrl', () => {
  it('reads the repository and number of an issue or pull request URL', () => {
    const cases: Array<{ input: string; expected: unknown }> = [
      {
        input: 'https://github.com/o/r/issues/7',
        expected: { nameWithOwner: 'o/r', number: 7 },
      },
      {
        input: 'https://github.com/o/r/pull/8?tab=files',
        expected: { nameWithOwner: 'o/r', number: 8 },
      },
      {
        input: 'https://github.com/o/r/issues/7#issuecomment-1',
        expected: { nameWithOwner: 'o/r', number: 7 },
      },
      { input: 'https://github.com/o/r/issues/x', expected: null },
      { input: 'http://github.com/o/r/issues/7', expected: null },
      { input: 'https://example.com/o/r/issues/7', expected: null },
      { input: 'https://github.com/o/r/blob/main/a.md', expected: null },
    ];
    for (const { input, expected } of cases) {
      expect(parseIssueReferenceUrl(input)).toEqual(expected);
    }
  });
});

describe('splitIssueReferences', () => {
  it('splits text into plain text and issue number references', () => {
    const cases: Array<{
      text: string;
      repositoryNameWithOwner: string | null;
      expected: unknown[];
    }> = [
      {
        text: 'see #12',
        repositoryNameWithOwner: 'o/r',
        expected: [
          { kind: 'text', text: 'see ' },
          { kind: 'reference', label: '#12', nameWithOwner: 'o/r', number: 12 },
        ],
      },
      {
        text: '#12',
        repositoryNameWithOwner: null,
        expected: [{ kind: 'text', text: '#12' }],
      },
      {
        text: 'a/b#3 and #4',
        repositoryNameWithOwner: null,
        expected: [
          {
            kind: 'reference',
            label: 'a/b#3',
            nameWithOwner: 'a/b',
            number: 3,
          },
          { kind: 'text', text: ' and #4' },
        ],
      },
      {
        text: 'x#5 #6a foo/#1',
        repositoryNameWithOwner: 'o/r',
        expected: [{ kind: 'text', text: 'x#5 #6a foo/#1' }],
      },
      {
        text: 'no reference here',
        repositoryNameWithOwner: 'o/r',
        expected: [{ kind: 'text', text: 'no reference here' }],
      },
      {
        text: '',
        repositoryNameWithOwner: 'o/r',
        expected: [],
      },
    ];
    for (const { text, repositoryNameWithOwner, expected } of cases) {
      expect(splitIssueReferences(text, repositoryNameWithOwner)).toEqual(
        expected,
      );
    }
  });
});

describe('buildReferenceTitles', () => {
  it('maps repository and number to a non-blank title, case-insensitively', () => {
    const titles = buildReferenceTitles([
      { repositoryNameWithOwner: 'O/R', number: 5, title: 'Fix login' },
      { repositoryNameWithOwner: 'o/r', number: 6, title: '   ' },
      { repositoryNameWithOwner: undefined, number: 7, title: 'No repo' },
    ]);
    expect(titles.get(referenceTitleKey('o/r', 5))).toBe('Fix login');
    expect(titles.has(referenceTitleKey('o/r', 6))).toBe(false);
    expect(titles.has(referenceTitleKey('o/r', 7))).toBe(false);
  });
});
