import { describe, expect, it } from 'vitest';
import {
  counted,
  type RejectedOperationCountState,
  unavailable,
} from './rejectedOperationCountState';

describe('rejected operation count state', () => {
  it('creates the expected counted and unavailable states', () => {
    const cases: Array<{
      name: string;
      actual: RejectedOperationCountState;
      expected: RejectedOperationCountState;
    }> = [
      {
        name: 'counted zero',
        actual: counted(0),
        expected: { kind: 'counted', count: 0 },
      },
      {
        name: 'counted two',
        actual: counted(2),
        expected: { kind: 'counted', count: 2 },
      },
      {
        name: 'error',
        actual: unavailable(new Error('boom')),
        expected: { kind: 'unavailable', message: 'boom' },
      },
      {
        name: 'plain value',
        actual: unavailable('plain'),
        expected: { kind: 'unavailable', message: 'plain' },
      },
      {
        name: 'undefined value',
        actual: unavailable(undefined),
        expected: { kind: 'unavailable', message: 'undefined' },
      },
    ];

    for (const testCase of cases) {
      expect(testCase.actual, testCase.name).toEqual(testCase.expected);
      if (testCase.expected.kind === 'counted') {
        expect(testCase.actual.kind).toBe('counted');
        expect(testCase.actual.count).toBe(testCase.expected.count);
        expect('count' in testCase.actual).toBe(true);
      } else {
        expect(testCase.actual.kind).toBe('unavailable');
        expect('count' in testCase.actual).toBe(false);
      }
    }
  });
});
