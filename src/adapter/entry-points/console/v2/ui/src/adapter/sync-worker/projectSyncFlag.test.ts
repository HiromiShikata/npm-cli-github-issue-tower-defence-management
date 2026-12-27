import { describe, expect, it } from 'vitest';
import { isProjectSyncEnabled } from './projectSyncFlag';

describe('isProjectSyncEnabled', () => {
  it.each([
    ['on', true],
    ['off', false],
    [null, false],
    ['', false],
    ['ON', false],
  ])('maps the stored flag value %j to %s', (storedValue, expected) => {
    const storage = {
      getItem: (key: string) =>
        key === 'tdpm-console-v2-sync' ? storedValue : null,
    };
    expect(isProjectSyncEnabled(storage)).toBe(expected);
  });
});
