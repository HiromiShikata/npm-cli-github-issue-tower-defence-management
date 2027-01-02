import 'fake-indexeddb/auto';
import {
  act,
  renderHook,
  waitFor as waitForRendered,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { navigatePush } from '../lib/navigation';
import { CONSOLE_TABS } from '../logic/types';
import { useConsoleAutomaticProjectNavigation } from './useConsoleAutomaticProjectNavigation';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/navigation', () => ({
  navigatePush: jest.fn(),
}));

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

type ServerProject = { revision: number; items: string[]; todoItems: string[] };

type Props = {
  pjcode: string;
  explicitlySelectedPjcode: string | null;
  awaitingOwnerCounts: Record<string, number>;
};

const PJCODES = ['project-a', 'project-b'];

const waitFor = (assertion: () => void): Promise<void> =>
  waitForRendered(assertion, { timeout: 10000 });

const tabPayload = (items: string[]) => ({
  document: { statusOptions: [] },
  order: items,
  upserts: items.map((id) => ({
    id,
    row: { projectItemId: id, itemId: id, title: id },
  })),
});

const listsBody = (project: ServerProject) => ({
  revision: project.revision,
  mode: 'full',
  tabs: Object.fromEntries(
    CONSOLE_TABS.map((tab) => [
      tab.name,
      tabPayload(
        tab.name === 'prs'
          ? project.items
          : tab.name === 'todo-by-human'
            ? project.todoItems
            : [],
      ),
    ]),
  ),
  removedTabs: [],
});

let server: Record<string, ServerProject>;
let holdNextListsFor: Set<string>;
let releaseHeldLists: Record<string, () => void>;

const listsFetch = (url: string): Promise<unknown> => {
  if (url.includes('/lists/stream')) {
    return Promise.resolve({ ok: false, status: 404 });
  }
  if (!url.includes('/lists')) {
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
  }
  const pjcode = /\/projects\/([^/]+)\//.exec(url)?.[1] ?? '';
  const respond = () => ({
    ok: true,
    status: 200,
    json: async () => listsBody(server[pjcode]),
  });
  if (!holdNextListsFor.has(pjcode)) {
    return Promise.resolve(respond());
  }
  holdNextListsFor.delete(pjcode);
  return new Promise((resolve) => {
    releaseHeldLists[pjcode] = () => resolve(respond());
  });
};

const renderConsoleScreen = (initialProps: Props) =>
  renderHook(
    (props: Props) => {
      const data = useConsoleTabData(props.pjcode);
      const prs = data.snapshots.prs;
      const todo = data.snapshots['todo-by-human'];
      useConsoleAutomaticProjectNavigation(
        true,
        () => true,
        prs?.items.length ?? 0,
        todo?.items.length ?? 0,
        props.pjcode,
        PJCODES,
        {},
        prs !== null,
        todo !== null,
        !data.isServerAnswered,
        !data.isServerAnswered,
        props.explicitlySelectedPjcode,
        0,
        null,
        false,
        {},
        props.awaitingOwnerCounts,
        {},
      );
      return data;
    },
    { initialProps },
  );

const screenProps = (
  pjcode: string,
  awaitingOwnerCounts: Record<string, number>,
  explicitlySelectedPjcode: string | null = null,
): Props => ({ pjcode, explicitlySelectedPjcode, awaitingOwnerCounts });

const counts = (
  projectA: number,
  projectB: number,
): Record<string, number> => ({
  'project-a': projectA,
  'project-b': projectB,
});

const navigatedPaths = (): string[] =>
  (navigatePush as jest.Mock).mock.calls.map((call) => String(call[0]));

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
};

describe('automatic project navigation with a remembered project list', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
    (navigatePush as jest.Mock).mockClear();
    server = {
      'project-a': { revision: 1, items: [], todoItems: [] },
      'project-b': { revision: 1, items: ['b-1'], todoItems: ['b-todo-1'] },
    };
    holdNextListsFor = new Set();
    releaseHeldLists = {};
    global.fetch = jest.fn(listsFetch) as unknown as typeof fetch;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    jest.restoreAllMocks();
  });

  it('does not move on from a remembered empty list while the server answer is pending, and stays once the server list has items', async () => {
    const { result, rerender } = renderConsoleScreen(
      screenProps('project-a', counts(0, 0)),
    );
    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    await settle();

    rerender(screenProps('project-b', counts(0, 1)));
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items).toHaveLength(1),
    );
    await settle();
    expect(navigatedPaths()).toEqual([]);

    server['project-a'] = { revision: 2, items: ['a-1'], todoItems: [] };
    holdNextListsFor.add('project-a');
    rerender(screenProps('project-a', counts(1, 1)));
    await settle();
    expect(navigatedPaths()).toEqual([]);

    releaseHeldLists['project-a']?.();
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items).toHaveLength(1),
    );
    await settle();
    expect(navigatedPaths()).toEqual([]);
  });

  it('moves on only after the server confirms an empty list whose revision has not changed', async () => {
    const { result, rerender } = renderConsoleScreen(
      screenProps('project-a', counts(0, 0)),
    );
    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());

    rerender(screenProps('project-b', counts(0, 1)));
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items).toHaveLength(1),
    );
    await settle();
    expect(navigatedPaths()).toEqual([]);

    holdNextListsFor.add('project-a');
    rerender(screenProps('project-a', counts(0, 1)));
    await settle();
    expect(navigatedPaths()).toEqual([]);

    releaseHeldLists['project-a']?.();
    await waitFor(() =>
      expect(navigatedPaths()).toEqual([
        expect.stringMatching(/^\/projects\/project-b\//),
      ]),
    );
  });

  it('keeps a project the owner opened by hand while its remembered list is empty and the server answer is pending', async () => {
    const { result, rerender } = renderConsoleScreen(
      screenProps('project-a', counts(0, 0)),
    );
    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());

    rerender(screenProps('project-b', counts(0, 1)));
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items).toHaveLength(1),
    );
    await settle();
    expect(navigatedPaths()).toEqual([]);

    server['project-a'] = { revision: 2, items: ['a-1'], todoItems: [] };
    holdNextListsFor.add('project-a');
    rerender(screenProps('project-a', counts(1, 1), 'project-a'));
    await settle();
    expect(navigatedPaths()).toEqual([]);

    releaseHeldLists['project-a']?.();
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items).toHaveLength(1),
    );
    await settle();
    expect(navigatedPaths()).toEqual([]);
  });

  it('shows the remembered list at once when switching to a project, before the server answers', async () => {
    const { result, rerender } = renderConsoleScreen(
      screenProps('project-b', counts(0, 0)),
    );
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items).toHaveLength(1),
    );

    rerender(screenProps('project-a', counts(0, 0)));
    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    await settle();

    holdNextListsFor.add('project-b');
    rerender(screenProps('project-b', counts(0, 0)));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.snapshots.prs?.items).toHaveLength(1);

    releaseHeldLists['project-b']?.();
    await settle();
    expect(result.current.snapshots.prs?.items).toHaveLength(1);
    expect(navigatedPaths()).toEqual([]);
  });
  it('moves on from a device-cached empty list once the server confirms the same revision', async () => {
    const first = renderConsoleScreen(screenProps('project-a', counts(0, 0)));
    await waitFor(() =>
      expect(first.result.current.snapshots.prs).not.toBeNull(),
    );
    await settle();
    first.unmount();
    await settle();

    const second = renderConsoleScreen(screenProps('project-a', counts(0, 1)));
    await waitFor(() =>
      expect(second.result.current.snapshots.prs).not.toBeNull(),
    );
    await waitFor(() =>
      expect(
        navigatedPaths().some((path) =>
          path.startsWith('/projects/project-b/'),
        ),
      ).toBe(true),
    );
  });

  it('keeps a remembered empty list in place while the server request fails', async () => {
    const first = renderConsoleScreen(screenProps('project-a', counts(0, 0)));
    await waitFor(() =>
      expect(first.result.current.snapshots.prs).not.toBeNull(),
    );
    await settle();
    first.unmount();
    await settle();

    global.fetch = jest.fn(async (url: string) =>
      url.includes('/lists/stream')
        ? { ok: false, status: 404 }
        : url.includes('/lists')
          ? { ok: false, status: 500, json: async () => ({}) }
          : listsFetch(url),
    ) as unknown as typeof fetch;
    const second = renderConsoleScreen(screenProps('project-a', counts(0, 1)));
    await waitFor(() =>
      expect(second.result.current.snapshots.prs).not.toBeNull(),
    );
    await settle();
    expect(second.result.current.isServerAnswered).toBe(false);
    expect(navigatedPaths()).toEqual([]);
  });

  it('stays on the destination after its todo-by-human server answer is applied', async () => {
    const { result } = renderConsoleScreen(
      screenProps('project-b', counts(0, 1)),
    );
    await waitFor(() =>
      expect(result.current.snapshots['todo-by-human']?.items).toHaveLength(1),
    );
    expect(navigatedPaths()).toEqual([]);

    await settle();
    expect(navigatedPaths()).toEqual([]);
  });
});
