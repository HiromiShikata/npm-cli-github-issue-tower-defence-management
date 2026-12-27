import { describe, expect, it } from 'vitest';
import { projectCodeFromPathname } from './projectSyncWorkerPath';

describe('projectCodeFromPathname', () => {
  it.each([
    ['/v2/projects/demo', 'demo'],
    ['/v2/projects/demo/items/item-1', 'demo'],
    ['/v2/projects/a%20b/settings', 'a b'],
    ['/v2/projects/', null],
    ['/v2/project/demo', null],
    ['/v2/projects/demo%2', null],
    ['', null],
  ])('maps %s to %s', (pathname, expected) => {
    expect(projectCodeFromPathname(pathname)).toBe(expected);
  });
});
