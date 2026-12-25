import { describe, expect, it } from 'vitest';
import type { ConsoleVersion } from '../domain/ConsoleVersion';
import { switchConsoleVersion } from './switchConsoleVersion';

describe('switchConsoleVersion', () => {
  it('writes before navigating for v1 and writes without navigating for v2', () => {
    const cases: Array<{ selected: ConsoleVersion; expectedCalls: string[] }> =
      [
        {
          selected: 'v1',
          expectedCalls: ['write:v1', 'navigate:/projects/acme/queued'],
        },
        { selected: 'v2', expectedCalls: ['write:v2'] },
      ];

    for (const testCase of cases) {
      const calls: string[] = [];
      switchConsoleVersion(
        {
          writeStoredValue: (value) => calls.push(`write:${value}`),
          navigateTo: (path) => calls.push(`navigate:${path}`),
        },
        { selected: testCase.selected, pjcode: 'acme', tabName: 'Queued' },
      );
      expect(calls).toEqual(testCase.expectedCalls);
    }
  });
});
