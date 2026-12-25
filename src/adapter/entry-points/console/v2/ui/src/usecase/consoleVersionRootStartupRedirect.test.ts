import { describe, expect, it } from 'vitest';
import { decideConsoleVersionRootStartupRedirect } from './consoleVersionRootStartupRedirect';

describe('decideConsoleVersionRootStartupRedirect', () => {
  it('redirects the V2 root according to the stored console version', () => {
    const cases: Array<[string | null, string | null]> = [
      [null, '/'],
      ['v1', '/'],
      ['v2', null],
      ['', '/'],
      ['V2', '/'],
    ];

    for (const [storedValue, expectedRedirect] of cases) {
      expect(decideConsoleVersionRootStartupRedirect(storedValue)).toBe(
        expectedRedirect,
      );
    }
  });
});
