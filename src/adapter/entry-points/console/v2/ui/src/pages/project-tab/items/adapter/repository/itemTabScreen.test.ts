import { describe, expect, it, vi } from 'vitest';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { Story } from '../../../../../domain/Story';
import { createInMemoryClock } from '../../../../../usecase/inMemoryClock';
import { createInMemoryLocalStore } from '../../../../../usecase/inMemoryLocalStore';
import { screenDataReadLatest } from '../../../../../usecase/screenDataReadLatest';
import {
  itemTabScreenLoad,
  itemTabScreenOk,
  itemTabScreenUndo,
} from './itemTabScreen';

const project = {
  pjcode: 'project-a',
  name: 'Project A',
  githubProjectUrl: 'https://github.com/example/project-a',
  assigneeLogin: 'owner',
  visibleAssigneeLogins: ['owner'],
  statusOptions: [
    { name: 'Awaiting Owner', color: 'YELLOW' },
    { name: 'Awaiting Workspace', color: 'GREEN' },
  ],
};
const story: Story = {
  storyOptionId: 'story-a',
  name: 'Alpha story',
  color: 'BLUE',
  description: '',
  order: 1,
};
const item: ProjectItem = {
  projectItemId: 'item-a',
  kind: 'PullRequest',
  number: 42,
  title: 'Review the project item screen',
  status: 'Awaiting Owner',
  storyOptionId: 'story-a',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
  repositoryNameWithOwner: 'example/project-a',
  createdAt: new Date('2026-12-23T00:00:00Z'),
  boardPosition: 1,
};

const prepareLocalStore = async () => {
  const localStore = createInMemoryLocalStore();
  await localStore.projectRepository.save(project);
  await localStore.storyRepository.replaceAll('project-a', [story]);
  await localStore.projectItemRepository.replaceAll('project-a', [item]);
  await localStore.syncCursorRepository.save({
    pjcode: 'project-a',
    revision: 1,
    lastFullSyncAt: new Date('2026-12-24T00:00:00Z'),
  });
  return localStore;
};

describe('item tab screen repository functions', () => {
  it('loads screen data with the stored item row', async () => {
    const localStore = await prepareLocalStore();
    const clock = createInMemoryClock();
    const result = await itemTabScreenLoad({
      localStore,
      clock,
      readLatest: screenDataReadLatest({ localStore, clock }),
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
    });

    expect(result.kind).toBe('read');
    if (!('screen' in result)) throw new Error('Expected screen data');
    expect(result.screen.items).toEqual([item]);
  });

  it('creates an OkAndAwaitingWorkspace operation and removes the row from the returned screen', async () => {
    const localStore = await prepareLocalStore();
    const clock = createInMemoryClock();
    const result = await itemTabScreenOk({
      localStore,
      clock,
      randomUUID: () => 'operation-a',
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
      projectItemId: item.projectItemId,
      projectItemKind: item.kind,
      repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
      number: item.number,
    });

    const operation = await localStore.pendingOperationRepository.find(
      'project-a',
      'operation-a',
    );
    expect(operation).toMatchObject({
      operationId: 'operation-a',
      kind: 'Status',
      projectItemId: item.projectItemId,
      state: 'Queued',
      value: {
        statusName: 'Awaiting Workspace',
        commentBody: 'ok',
      },
    });
    expect(result.kind).toBe('created');
    if (!('screen' in result)) throw new Error('Expected submitted screen');
    expect(result.screen.items).toEqual([
      expect.objectContaining({
        projectItemId: item.projectItemId,
        status: 'Awaiting Workspace',
      }),
    ]);
    expect(
      result.screen.items.filter(({ status }) => status === 'Awaiting Owner'),
    ).toEqual([]);
  });

  it('uses the project status option name when creating the awaiting workspace operation', async () => {
    const localStore = await prepareLocalStore();
    await localStore.projectRepository.save({
      ...project,
      statusOptions: [
        { name: 'Awaiting Owner', color: 'YELLOW' },
        { name: 'aWaItInG wOrKsPaCe', color: 'GREEN' },
      ],
    });

    await itemTabScreenOk({
      localStore,
      clock: createInMemoryClock(),
      randomUUID: () => 'operation-case-insensitive',
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
      projectItemId: item.projectItemId,
      projectItemKind: item.kind,
      repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
      number: item.number,
      awaitingWorkspaceStatus: 'aWaItInG wOrKsPaCe',
    });

    await expect(
      localStore.pendingOperationRepository.find(
        'project-a',
        'operation-case-insensitive',
      ),
    ).resolves.toMatchObject({
      value: {
        statusName: 'aWaItInG wOrKsPaCe',
        commentBody: 'ok',
      },
    });
  });

  it('does not create an operation when the project has no awaiting workspace status option', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectRepository.save({
      ...project,
      statusOptions: [{ name: 'Awaiting Owner', color: 'YELLOW' }],
    });
    await localStore.storyRepository.replaceAll('project-a', [story]);
    await localStore.projectItemRepository.replaceAll('project-a', [item]);
    await localStore.syncCursorRepository.save({
      pjcode: 'project-a',
      revision: 1,
      lastFullSyncAt: new Date('2026-12-24T00:00:00Z'),
    });

    await expect(
      itemTabScreenOk({
        localStore,
        clock: createInMemoryClock(),
        randomUUID: () => 'operation-without-status-option',
      })({
        pjcode: 'project-a',
        screenUrl: '/projects/project-a/prs',
        tabName: 'Awaiting Owner',
        agentFilter: null,
        projectItemId: item.projectItemId,
        projectItemKind: item.kind,
        repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
        number: item.number,
      }),
    ).rejects.toThrow('Awaiting Workspace status option not found');
    await expect(
      localStore.pendingOperationRepository.find(
        'project-a',
        'operation-without-status-option',
      ),
    ).resolves.toBeUndefined();
  });

  it('rejects when saving the pending operation fails', async () => {
    const localStore = await prepareLocalStore();
    localStore.pendingOperationRepository.save = async () => {
      throw new Error('pending operation storage unavailable');
    };

    await expect(
      itemTabScreenOk({
        localStore,
        clock: createInMemoryClock(),
        randomUUID: () => 'operation-failed',
      })({
        pjcode: 'project-a',
        screenUrl: '/projects/project-a/prs',
        tabName: 'Awaiting Owner',
        agentFilter: null,
        projectItemId: item.projectItemId,
        projectItemKind: item.kind,
        repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
        number: item.number,
      }),
    ).rejects.toThrow('pending operation storage unavailable');
  });

  it('deletes the operation on undo and restores the row in the returned screen', async () => {
    const localStore = await prepareLocalStore();
    const clock = createInMemoryClock();
    await itemTabScreenOk({
      localStore,
      clock,
      randomUUID: () => 'operation-a',
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
      projectItemId: item.projectItemId,
      projectItemKind: item.kind,
      repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
      number: item.number,
    });

    const result = await itemTabScreenUndo({ localStore, clock })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
      operationId: 'operation-a',
    });

    expect(
      await localStore.pendingOperationRepository.find(
        'project-a',
        'operation-a',
      ),
    ).toBeUndefined();
    expect(result.kind).toBe('reloaded');
    if (!('screen' in result)) throw new Error('Expected undo screen');
    expect(result.screen.items).toEqual([item]);
  });

  it('refuses undo for a Sending operation and returns the latest screen', async () => {
    const localStore = await prepareLocalStore();
    const clock = createInMemoryClock();
    await itemTabScreenOk({
      localStore,
      clock,
      randomUUID: () => 'operation-a',
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
      projectItemId: item.projectItemId,
      projectItemKind: item.kind,
      repositoryNameWithOwner: item.repositoryNameWithOwner ?? null,
      number: item.number,
    });
    const operation = await localStore.pendingOperationRepository.find(
      'project-a',
      'operation-a',
    );
    if (!operation) throw new Error('Expected pending operation');
    await localStore.pendingOperationRepository.save('project-a', {
      ...operation,
      state: 'Sending',
    });

    const result = await itemTabScreenUndo({ localStore, clock })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
      operationId: 'operation-a',
    });

    expect(result).toMatchObject({ kind: 'refused', from: 'Sending' });
    if (!('screen' in result)) throw new Error('Expected latest screen');
    expect(result.screen.items).toEqual([
      expect.objectContaining({
        projectItemId: item.projectItemId,
        status: 'Awaiting Workspace',
      }),
    ]);
    expect(
      await localStore.pendingOperationRepository.find(
        'project-a',
        'operation-a',
      ),
    ).toMatchObject({ state: 'Sending' });
  });

  it('replaces the screen with the reloaded screen when undo of a Sending operation is refused', async () => {
    const staleScreen = {
      project: { ...project },
      stories: [story],
      items: [{ ...item, status: 'Awaiting Workspace' }],
    };
    const reloadedScreen = {
      project: { ...project },
      stories: [story],
      items: [item],
    };
    const hooks: Array<{ value: unknown } | undefined> = [];
    let hookIndex = 0;
    const fakeStateHook = <State>(initialState: State) => {
      const index = hookIndex++;
      let entry = hooks[index];
      if (!entry) {
        entry = {
          value:
            typeof initialState === 'function'
              ? (initialState as () => State)()
              : initialState,
        };
        hooks[index] = entry;
      }
      const setState = (nextState: State | ((current: State) => State)) => {
        entry.value =
          typeof nextState === 'function'
            ? (nextState as (current: State) => State)(entry.value as State)
            : nextState;
      };
      return [entry.value as State, setState] as const;
    };
    hooks[0] = { value: staleScreen };
    hooks[2] = { value: { repositories: {} } };
    hooks[3] = {
      value: {
        operationId: 'operation-a',
        message: 'ok',
        remainingSeconds: 5,
      },
    };
    hooks[6] = { value: { current: 0 } };
    hooks[7] = { value: { current: new Map([['operation-a', 'item-a']]) } };

    vi.resetModules();
    vi.doMock('react', () => ({
      useCallback: (callback: unknown) => callback,
      useEffect: () => undefined,
      useMemo: (factory: () => unknown) => factory(),
      useRef: <Value>(initialValue: Value) => {
        const index = hookIndex++;
        let entry = hooks[index];
        if (!entry) {
          entry = { value: { current: initialValue } };
          hooks[index] = entry;
        }
        return entry.value as { current: Value };
      },
      useState: fakeStateHook,
    }));
    vi.doMock('./itemTabScreen', () => ({
      itemTabScreenLoad: vi.fn(),
      itemTabScreenOk: vi.fn(),
      itemTabScreenUndo: vi.fn(() => async () => ({
        kind: 'refused',
        from: 'Sending',
        screen: reloadedScreen,
      })),
    }));

    vi.stubGlobal('localStorage', { getItem: () => null });
    try {
      const { useItemTabScreen } = await import('./useItemTabScreen');
      const renderHook = () => {
        hookIndex = 0;
        return Reflect.apply(useItemTabScreen, null, [
          {
            pjcode: 'project-a',
            screenUrl: '/projects/project-a/prs',
            tabName: 'Awaiting Owner',
          },
        ]);
      };

      const rendered = renderHook();
      await rendered.undo();
      const afterUndo = renderHook();

      expect(afterUndo.screen).toBe(reloadedScreen);
      expect(afterUndo.saveError).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock('react');
      vi.doUnmock('./itemTabScreen');
      vi.resetModules();
    }
  });
});
