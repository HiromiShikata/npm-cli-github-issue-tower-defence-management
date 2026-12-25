import { describe, expect, it } from 'vitest';
import { parseConsoleVersionPreference } from './ConsoleVersion';

describe('parseConsoleVersionPreference', () => {
  it('accepts only the stored v2 value and defaults every other value to v1', () => {
    const cases: Array<{ raw: string | null; expected: 'v1' | 'v2' }> = [
      { raw: null, expected: 'v1' },
      { raw: 'v2', expected: 'v2' },
      { raw: 'v1', expected: 'v1' },
      { raw: '', expected: 'v1' },
      { raw: 'V2', expected: 'v1' },
      { raw: 'v3', expected: 'v1' },
    ];

    for (const testCase of cases) {
      expect(parseConsoleVersionPreference(testCase.raw)).toBe(
        testCase.expected,
      );
    }
  });
});
