import { consoleV2CursorParse } from './consoleV2Cursor';

describe('consoleV2CursorParse', () => {
  it('parses only canonical safe non-negative decimal integers', () => {
    const cases = [
      { input: '0', expected: { kind: 'parsed', revision: 0 } },
      { input: '7', expected: { kind: 'parsed', revision: 7 } },
      {
        input: String(Number.MAX_SAFE_INTEGER),
        expected: { kind: 'parsed', revision: Number.MAX_SAFE_INTEGER },
      },
      { input: null, expected: { kind: 'invalid' } },
      { input: undefined, expected: { kind: 'invalid' } },
      { input: '', expected: { kind: 'invalid' } },
      { input: '00', expected: { kind: 'invalid' } },
      { input: '01', expected: { kind: 'invalid' } },
      { input: '-1', expected: { kind: 'invalid' } },
      { input: '1.0', expected: { kind: 'invalid' } },
      { input: ' 1', expected: { kind: 'invalid' } },
      { input: '1 ', expected: { kind: 'invalid' } },
      { input: '1a', expected: { kind: 'invalid' } },
      {
        input: String(Number.MAX_SAFE_INTEGER + 1),
        expected: { kind: 'invalid' },
      },
    ];

    for (const testCase of cases) {
      expect(consoleV2CursorParse(testCase.input)).toEqual(testCase.expected);
    }
  });
});
