import {
  findNextNonEmptyTabToRight,
  resolveDefaultActiveTab,
} from './tabAdvance';
import type { ConsoleTabName } from './types';

const counts = (
  overrides: Partial<Record<ConsoleTabName, number>>,
): Record<ConsoleTabName, number> => ({
  'workflow-blocker': 0,
  prs: 0,
  'failed-preparation': 0,
  'todo-by-human': 0,
  queued: 0,
  stories: 0,
  ...overrides,
});

describe('findNextNonEmptyTabToRight', () => {
  it('returns Awaiting Owner when Todo by human becomes empty', () => {
    expect(
      findNextNonEmptyTabToRight('todo-by-human', counts({ prs: 7 })),
    ).toBe('prs');
  });

  it('does not advance from Awaiting Owner to another actionable tab', () => {
    expect(
      findNextNonEmptyTabToRight(
        'prs',
        counts({ 'failed-preparation': 0, 'workflow-blocker': 4, queued: 3 }),
      ),
    ).toBeNull();
  });

  it('does not advance from Todo by human to non-owner tabs', () => {
    expect(
      findNextNonEmptyTabToRight(
        'todo-by-human',
        counts({
          'failed-preparation': 5,
          'workflow-blocker': 4,
          queued: 3,
        }),
      ),
    ).toBeNull();
  });

  it('returns null when the only non-empty tab to the right is Queued', () => {
    expect(
      findNextNonEmptyTabToRight('prs', counts({ queued: 12 })),
    ).toBeNull();
  });

  it('returns null when no tab to the right has any items', () => {
    expect(
      findNextNonEmptyTabToRight('prs', counts({ 'todo-by-human': 35 })),
    ).toBeNull();
  });

  it('returns null when Stories is the only tab to the right with items', () => {
    expect(
      findNextNonEmptyTabToRight('queued', counts({ stories: 5 })),
    ).toBeNull();
  });
});

describe('resolveDefaultActiveTab', () => {
  it('does not navigate to Stories tab even when it is the only non-empty tab', () => {
    expect(resolveDefaultActiveTab(counts({ stories: 5 }))).toBe(
      'todo-by-human',
    );
  });

  it('returns the left-most tab when every tab is non-empty', () => {
    expect(
      resolveDefaultActiveTab(
        counts({
          'workflow-blocker': 3,
          prs: 5,
          'failed-preparation': 1,
          'todo-by-human': 4,
        }),
      ),
    ).toBe('todo-by-human');
  });

  it('skips empty left-most tabs and returns the first non-empty tab', () => {
    expect(
      resolveDefaultActiveTab(
        counts({ 'todo-by-human': 0, prs: 0, 'failed-preparation': 8 }),
      ),
    ).toBe('failed-preparation');
  });

  it('falls back to the first tab when every tab is empty', () => {
    expect(resolveDefaultActiveTab(counts({}))).toBe('todo-by-human');
  });
});
