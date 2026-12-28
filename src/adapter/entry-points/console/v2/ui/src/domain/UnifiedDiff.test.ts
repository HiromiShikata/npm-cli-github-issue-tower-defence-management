import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff, reviewCommentTargetOf } from './UnifiedDiff';

describe('parseUnifiedDiff', () => {
  it('parses hunk, context, addition, and deletion rows with line numbers', () => {
    const patch = [
      '@@ -1,3 +1,4 @@ first hunk',
      ' context before',
      '-removed line',
      '+added line',
      ' context after',
      '@@ -10,2 +11,3 @@ second hunk',
      '-old second',
      '+new second',
      ' unchanged second',
      '\\ No newline at end of file',
    ].join('\n');

    expect(parseUnifiedDiff(patch)).toEqual([
      {
        kind: 'hunk',
        text: '@@ -1,3 +1,4 @@ first hunk',
        oldLineNumber: null,
        newLineNumber: null,
      },
      {
        kind: 'ctx',
        text: ' context before',
        oldLineNumber: 1,
        newLineNumber: 1,
      },
      {
        kind: 'del',
        text: 'removed line',
        oldLineNumber: 2,
        newLineNumber: null,
      },
      {
        kind: 'add',
        text: 'added line',
        oldLineNumber: null,
        newLineNumber: 2,
      },
      {
        kind: 'ctx',
        text: ' context after',
        oldLineNumber: 3,
        newLineNumber: 3,
      },
      {
        kind: 'hunk',
        text: '@@ -10,2 +11,3 @@ second hunk',
        oldLineNumber: null,
        newLineNumber: null,
      },
      {
        kind: 'del',
        text: 'old second',
        oldLineNumber: 10,
        newLineNumber: null,
      },
      {
        kind: 'add',
        text: 'new second',
        oldLineNumber: null,
        newLineNumber: 11,
      },
      {
        kind: 'ctx',
        text: ' unchanged second',
        oldLineNumber: 11,
        newLineNumber: 12,
      },
    ]);
  });

  it('keeps backslash-n text in an added line without shifting later line numbers', () => {
    const patch = [
      '@@ -1,2 +1,3 @@',
      ' const a = 1;',
      "+const sep = ['a', 'b'].join('\\n');",
      ' const z = 3;',
    ].join('\n');

    const rows = parseUnifiedDiff(patch);

    expect(rows).toHaveLength(4);
    expect(rows[2]).toMatchObject({
      kind: 'add',
      text: "+const sep = ['a', 'b'].join('\\n');",
      newLineNumber: 2,
    });
    expect(reviewCommentTargetOf(rows[2])).toEqual({ line: 2, side: 'RIGHT' });
    expect(rows[3]).toMatchObject({
      kind: 'ctx',
      text: ' const z = 3;',
      oldLineNumber: 2,
      newLineNumber: 3,
    });
    expect(reviewCommentTargetOf(rows[3])).toEqual({ line: 3, side: 'RIGHT' });
  });

  it.each([
    { patch: null, expected: [] },
    { patch: '', expected: [] },
  ])('returns no rows for a $patch patch', ({ patch, expected }) => {
    expect(parseUnifiedDiff(patch)).toEqual(expected);
  });
});

describe('reviewCommentTargetOf', () => {
  it.each([
    {
      kind: 'hunk' as const,
      oldLineNumber: null,
      newLineNumber: null,
      expected: null,
    },
    {
      kind: 'add' as const,
      oldLineNumber: null,
      newLineNumber: 7,
      expected: { line: 7, side: 'RIGHT' as const },
    },
    {
      kind: 'ctx' as const,
      oldLineNumber: 8,
      newLineNumber: 9,
      expected: { line: 9, side: 'RIGHT' as const },
    },
    {
      kind: 'del' as const,
      oldLineNumber: 10,
      newLineNumber: null,
      expected: { line: 10, side: 'LEFT' as const },
    },
  ])(
    'maps $kind rows to a review target',
    ({ kind, oldLineNumber, newLineNumber, expected }) => {
      expect(
        reviewCommentTargetOf({
          kind,
          text: 'line',
          oldLineNumber,
          newLineNumber,
        }),
      ).toEqual(expected);
    },
  );
});
