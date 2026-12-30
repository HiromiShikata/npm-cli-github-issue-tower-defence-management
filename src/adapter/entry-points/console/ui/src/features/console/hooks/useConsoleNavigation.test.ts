import { act, renderHook } from '@testing-library/react';
import { navigatePush } from '../lib/navigation';
import type { ConsoleTabName } from '../logic/types';
import {
  parseItemKeyFromHash,
  parseSettingsFromHash,
  parseTabFromPath,
  useConsoleNavigation,
} from './useConsoleNavigation';

const counts = (
  overrides: Partial<Record<ConsoleTabName, number>> = {},
): Record<ConsoleTabName, number> => ({
  'workflow-blocker': 0,
  prs: 0,
  'failed-preparation': 0,
  'todo-by-human': 0,
  queued: 0,
  stories: 0,
  ...overrides,
});

describe('parseTabFromPath', () => {
  it('reads a known tab from the project path', () => {
    expect(parseTabFromPath('/projects/acme/prs')).toBe('prs');
  });

  it('returns null for an unknown tab segment', () => {
    expect(parseTabFromPath('/projects/acme/unknown')).toBeNull();
  });

  it('returns null for the removed triage segment', () => {
    expect(parseTabFromPath('/projects/acme/triage')).toBeNull();
  });

  it('returns null when there is no tab segment', () => {
    expect(parseTabFromPath('/projects/acme')).toBeNull();
  });
});

describe('parseItemKeyFromHash', () => {
  it('decodes the item key from the hash', () => {
    expect(parseItemKeyFromHash('#item/PVTI_lADO%20123')).toBe('PVTI_lADO 123');
  });

  it('returns null when the hash is not an item hash', () => {
    expect(parseItemKeyFromHash('#other')).toBeNull();
  });
});

describe('parseSettingsFromHash', () => {
  it('returns true for the settings hash', () => {
    expect(parseSettingsFromHash('#settings')).toBe(true);
  });

  it('returns false for an item hash', () => {
    expect(parseSettingsFromHash('#item/PVTI_123')).toBe(false);
  });

  it('returns false for an empty hash', () => {
    expect(parseSettingsFromHash('')).toBe(false);
  });

  it('returns false for an unrelated hash', () => {
    expect(parseSettingsFromHash('#other')).toBe(false);
  });
});

describe('useConsoleNavigation', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  it('reads the active tab from the path and no selected item', () => {
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    expect(result.current.activeTab).toBe('prs');
    expect(result.current.selectedItemKey).toBeNull();
  });

  it('builds a project tab href', () => {
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    expect(result.current.tabHref('todo-by-human')).toBe(
      '/projects/acme/todo-by-human',
    );
  });

  it('selects a tab and updates the path', () => {
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    act(() => {
      result.current.selectTab('todo-by-human');
    });
    expect(result.current.activeTab).toBe('todo-by-human');
    expect(window.location.pathname).toBe('/projects/acme/todo-by-human');
  });

  it('opens an item and reflects it in the hash', () => {
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    act(() => {
      result.current.openItem('PVTI_open');
    });
    expect(result.current.selectedItemKey).toBe('PVTI_open');
    expect(window.location.hash).toBe('#item/PVTI_open');
  });

  it('closes an item and clears the hash', () => {
    window.history.replaceState({}, '', '/projects/acme/prs#item/PVTI_open');
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    expect(result.current.selectedItemKey).toBe('PVTI_open');
    act(() => {
      result.current.closeItem();
    });
    expect(result.current.selectedItemKey).toBeNull();
    expect(window.location.hash).toBe('');
  });
});

describe('useConsoleNavigation default tab without a tab segment', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/projects/acme?k=token');
  });

  it('lands on the left-most tab when all tabs are non-empty', () => {
    const { result } = renderHook(() =>
      useConsoleNavigation(
        'acme',
        counts({
          'workflow-blocker': 3,
          prs: 5,
          'failed-preparation': 1,
          'todo-by-human': 4,
        }),
      ),
    );
    expect(result.current.activeTab).toBe('todo-by-human');
  });

  it('skips the empty left-most tab and lands on the next non-empty tab', () => {
    const { result } = renderHook(() =>
      useConsoleNavigation(
        'acme',
        counts({ 'todo-by-human': 0, prs: 0, 'failed-preparation': 8 }),
      ),
    );
    expect(result.current.activeTab).toBe('failed-preparation');
  });

  it('falls back to the first tab when every tab is empty', () => {
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    expect(result.current.activeTab).toBe('todo-by-human');
  });

  it('updates the default tab when counts arrive after the initial render', () => {
    const { result, rerender } = renderHook(
      ({ tabCounts }: { tabCounts: Record<ConsoleTabName, number> }) =>
        useConsoleNavigation('acme', tabCounts),
      { initialProps: { tabCounts: counts() } },
    );
    expect(result.current.activeTab).toBe('todo-by-human');
    rerender({ tabCounts: counts({ 'failed-preparation': 6 }) });
    expect(result.current.activeTab).toBe('failed-preparation');
  });

  it('keeps the tab from the path even when counts are present', () => {
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    const { result } = renderHook(() =>
      useConsoleNavigation('acme', counts({ 'todo-by-human': 6 })),
    );
    expect(result.current.activeTab).toBe('todo-by-human');
  });

  it('does not switch away from the active tab when a higher-priority tab gains a count', () => {
    const { result, rerender } = renderHook(
      ({ tabCounts }: { tabCounts: Record<ConsoleTabName, number> }) =>
        useConsoleNavigation('acme', tabCounts),
      { initialProps: { tabCounts: counts({ 'todo-by-human': 3 }) } },
    );
    expect(result.current.activeTab).toBe('todo-by-human');
    rerender({ tabCounts: counts({ 'todo-by-human': 3, prs: 1 }) });
    expect(result.current.activeTab).toBe('todo-by-human');
  });
});

describe('useConsoleNavigation URL tab fallback when count reaches zero', () => {
  it('stays on url tab when count is greater than zero', () => {
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    const { result } = renderHook(() =>
      useConsoleNavigation('acme', counts({ 'todo-by-human': 5 })),
    );
    expect(result.current.activeTab).toBe('todo-by-human');
  });

  it('stays on the URL tab when its count drops to zero', () => {
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    const { result, rerender } = renderHook(
      ({
        tabCounts,
        loadedTabs,
      }: {
        tabCounts: Record<ConsoleTabName, number>;
        loadedTabs: Set<ConsoleTabName>;
      }) => useConsoleNavigation('acme', tabCounts, loadedTabs),
      {
        initialProps: {
          tabCounts: counts({ 'todo-by-human': 3, 'failed-preparation': 2 }),
          loadedTabs: new Set<ConsoleTabName>([
            'todo-by-human',
            'failed-preparation',
          ]),
        },
      },
    );
    expect(result.current.activeTab).toBe('todo-by-human');
    rerender({
      tabCounts: counts({ 'todo-by-human': 0, 'failed-preparation': 2 }),
      loadedTabs: new Set<ConsoleTabName>([
        'todo-by-human',
        'failed-preparation',
      ]),
    });
    expect(result.current.activeTab).toBe('todo-by-human');
  });

  it('falls back to first navigable tab when url tab count drops to zero and all tabs are empty', () => {
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    const { result, rerender } = renderHook(
      ({
        tabCounts,
        loadedTabs,
      }: {
        tabCounts: Record<ConsoleTabName, number>;
        loadedTabs: Set<ConsoleTabName>;
      }) => useConsoleNavigation('acme', tabCounts, loadedTabs),
      {
        initialProps: {
          tabCounts: counts({ 'todo-by-human': 3 }),
          loadedTabs: new Set<ConsoleTabName>(['todo-by-human']),
        },
      },
    );
    expect(result.current.activeTab).toBe('todo-by-human');
    rerender({
      tabCounts: counts(),
      loadedTabs: new Set<ConsoleTabName>(['todo-by-human']),
    });
    expect(result.current.activeTab).toBe('todo-by-human');
  });

  it('stays on url tab when overlay reduces count to zero but snapshot still has items', () => {
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const loadedTabs = new Set<ConsoleTabName>(['prs', 'todo-by-human']);
    const { result, rerender } = renderHook(
      ({
        tabCounts,
        snapshotCounts,
      }: {
        tabCounts: Record<ConsoleTabName, number>;
        snapshotCounts: Record<ConsoleTabName, number>;
      }) => useConsoleNavigation('acme', tabCounts, loadedTabs, snapshotCounts),
      {
        initialProps: {
          tabCounts: counts({ prs: 1, 'todo-by-human': 1 }),
          snapshotCounts: counts({ prs: 1, 'todo-by-human': 1 }),
        },
      },
    );
    expect(result.current.activeTab).toBe('prs');
    rerender({
      tabCounts: counts({ prs: 0, 'todo-by-human': 1 }),
      snapshotCounts: counts({ prs: 1, 'todo-by-human': 1 }),
    });
    expect(result.current.activeTab).toBe('prs');
  });

  it('stays on an empty non-default URL tab when all tabs are empty', () => {
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const { result, rerender } = renderHook(
      ({
        tabCounts,
        loadedTabs,
      }: {
        tabCounts: Record<ConsoleTabName, number>;
        loadedTabs: Set<ConsoleTabName>;
      }) => useConsoleNavigation('acme', tabCounts, loadedTabs),
      {
        initialProps: {
          tabCounts: counts({ prs: 2 }),
          loadedTabs: new Set<ConsoleTabName>(['prs', 'todo-by-human']),
        },
      },
    );
    expect(result.current.activeTab).toBe('prs');
    rerender({
      tabCounts: counts(),
      loadedTabs: new Set<ConsoleTabName>(['prs', 'todo-by-human']),
    });
    expect(result.current.activeTab).toBe('prs');
  });

  it('keeps the URL tab when a positive count arrives after an all-zeros state', () => {
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const { result, rerender } = renderHook(
      ({
        tabCounts,
        loadedTabs,
      }: {
        tabCounts: Record<ConsoleTabName, number>;
        loadedTabs: Set<ConsoleTabName>;
      }) => useConsoleNavigation('acme', tabCounts, loadedTabs),
      {
        initialProps: {
          tabCounts: counts({ prs: 2 }),
          loadedTabs: new Set<ConsoleTabName>(['prs', 'todo-by-human']),
        },
      },
    );
    expect(result.current.activeTab).toBe('prs');
    rerender({
      tabCounts: counts(),
      loadedTabs: new Set<ConsoleTabName>(['prs', 'todo-by-human']),
    });
    expect(result.current.activeTab).toBe('prs');
    rerender({
      tabCounts: counts({ prs: 1 }),
      loadedTabs: new Set<ConsoleTabName>(['prs', 'todo-by-human']),
    });
    expect(result.current.activeTab).toBe('prs');
  });

  it('does not redirect an empty URL tab to Workflow Blocker', () => {
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const { result, rerender } = renderHook(
      ({
        tabCounts,
        loadedTabs,
      }: {
        tabCounts: Record<ConsoleTabName, number>;
        loadedTabs: Set<ConsoleTabName>;
      }) => useConsoleNavigation('acme', tabCounts, loadedTabs),
      {
        initialProps: {
          tabCounts: counts({ prs: 2, 'workflow-blocker': 1 }),
          loadedTabs: new Set<ConsoleTabName>(['prs', 'workflow-blocker']),
        },
      },
    );
    expect(result.current.activeTab).toBe('prs');
    rerender({
      tabCounts: counts({ prs: 0, 'workflow-blocker': 1 }),
      loadedTabs: new Set<ConsoleTabName>(['prs', 'workflow-blocker']),
    });
    expect(result.current.activeTab).toBe('prs');
  });

  it('preserves an empty URL tab after a timer-off reload', () => {
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const loadedTabs = new Set<ConsoleTabName>(['prs', 'queued']);
    const first = renderHook(() =>
      useConsoleNavigation('acme', counts({ prs: 1, queued: 2 }), loadedTabs),
    );
    first.unmount();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');

    const { result } = renderHook(() =>
      useConsoleNavigation('acme', counts(), loadedTabs),
    );
    expect(result.current.activeTab).toBe('prs');
    expect(window.location.pathname).toBe('/projects/acme/prs');
  });
});

describe('useConsoleNavigation project switch', () => {
  it('resets the active tab to default when navigatePush switches to a new project', () => {
    window.history.replaceState({}, '', '/projects/acme/prs');
    const { result } = renderHook(() =>
      useConsoleNavigation('acme', counts({ 'failed-preparation': 6 })),
    );
    expect(result.current.activeTab).toBe('prs');

    act(() => {
      navigatePush('/projects/beta');
    });

    expect(result.current.activeTab).toBe('failed-preparation');
  });
});

describe('useConsoleNavigation at the start URL', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    window.localStorage.clear();
    jest.restoreAllMocks();
  });

  it('remembers the tab path when a tab is selected', () => {
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    act(() => {
      result.current.selectTab('queued');
    });
    expect(
      window.localStorage.getItem('console-last-opened-project-path'),
    ).toBe('/projects/acme/queued');
  });

  it('opens the default tab at the start URL while online even when a tab was remembered', () => {
    window.localStorage.setItem(
      'console-last-opened-project-path',
      '/projects/acme/queued',
    );
    const { result } = renderHook(() =>
      useConsoleNavigation('acme', counts({ queued: 2, prs: 1 })),
    );
    expect(result.current.activeTab).toBe('prs');
  });

  it('opens the tab remembered from the last session when the URL has no project and the browser is offline', () => {
    jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    window.localStorage.setItem(
      'console-last-opened-project-path',
      '/projects/acme/queued',
    );
    const { result } = renderHook(() =>
      useConsoleNavigation('acme', counts({ queued: 2, prs: 1 })),
    );
    expect(result.current.activeTab).toBe('queued');
  });

  it('opens the default tab at the start URL when no tab was remembered', () => {
    const { result } = renderHook(() =>
      useConsoleNavigation('acme', counts({ prs: 1 })),
    );
    expect(result.current.activeTab).toBe('prs');
  });

  it('keeps the selected tab when the browser refuses to remember it', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useConsoleNavigation('acme', counts()));
    act(() => {
      result.current.selectTab('queued');
    });
    expect(result.current.activeTab).toBe('queued');
  });
});
