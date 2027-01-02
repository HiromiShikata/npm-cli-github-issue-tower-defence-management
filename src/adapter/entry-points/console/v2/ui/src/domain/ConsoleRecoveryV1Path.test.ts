import { describe, expect, it } from 'vitest';
import { decideConsoleRecoveryV1Path } from './ConsoleRecoveryV1Path';

describe('decideConsoleRecoveryV1Path', () => {
  it('maps V2 paths to the matching V1 project tab or to the V1 root', () => {
    const cases = [
      {
        pathname: '/v2/projects/demo/stories/',
        expected: '/projects/demo/stories',
      },
      {
        pathname: '/v2/projects/acme%2Fplatform/queued',
        expected: '/projects/acme%2Fplatform/queued',
      },
      { pathname: '/v2/projects/demo/settings', expected: '/' },
      { pathname: '/v2/projects/demo/items/item-1', expected: '/' },
      { pathname: '/v2/', expected: '/' },
      { pathname: '/v2/projects/%E0%A4%A/stories', expected: '/' },
      { pathname: '/v2/projects/demo/not-a-tab', expected: '/' },
    ];

    for (const testCase of cases) {
      expect(decideConsoleRecoveryV1Path(testCase.pathname)).toBe(
        testCase.expected,
      );
    }
  });
});
