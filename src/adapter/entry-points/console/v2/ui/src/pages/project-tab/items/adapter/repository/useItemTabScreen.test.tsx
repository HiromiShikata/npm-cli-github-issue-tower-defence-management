/** @vitest-environment jsdom */
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../../../../domain/Project';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { Story } from '../../../../../domain/Story';
import { createInMemoryLocalStore } from '../../../../../usecase/inMemoryLocalStore';
import { screenDataReadLatest } from '../../../../../usecase/screenDataReadLatest';
import { useItemTabScreen } from './useItemTabScreen';

const { openStore } = vi.hoisted(() => ({
  openStore: vi.fn(),
}));

vi.mock('../../../../../adapter/repository/dexieLocalStore', () => ({
  dexieOpenLocalStore: openStore,
}));

const project: Project = {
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

let currentState: ReturnType<typeof useItemTabScreen> | undefined;

const Harness = (): ReactNode => {
  currentState = useItemTabScreen({
    pjcode: 'project-a',
    screenUrl: '/projects/project-a/prs',
    tabName: 'Awaiting Owner',
  });
  return <output>{currentState.error ?? currentState.saveError ?? ''}</output>;
};

const renderHarness = async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Harness />);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return { container, root };
};

describe('useItemTabScreen', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    currentState = undefined;
    vi.clearAllMocks();
  });

  it('sets an error when the project is not cached', async () => {
    const localStore = createInMemoryLocalStore();
    openStore.mockResolvedValue({ repositories: localStore });

    const { root } = await renderHarness();

    expect(currentState?.error).toBe('Project project-a is not cached');
    root.unmount();
  });

  it('sets the local store rejection message when opening the store fails', async () => {
    openStore.mockRejectedValue(new Error('local store unavailable'));

    const { root } = await renderHarness();

    expect(currentState?.error).toBe('local store unavailable');
    root.unmount();
  });

  it('shows a stored screen before a slow local refresh completes', async () => {
    const localStore = await prepareLocalStore();
    const stored = await screenDataReadLatest({
      localStore,
      clock: { now: () => new Date('2026-12-24T00:00:00Z') },
    })({ pjcode: 'project-a', screenUrl: '/projects/project-a/prs' });
    if (stored.kind !== 'read') throw new Error('Expected stored screen');
    localStore.projectRepository.load = () => new Promise(() => undefined);
    openStore.mockResolvedValue({ repositories: localStore });

    const { root } = await renderHarness();

    expect(currentState?.screen?.items[0]?.title).toBe(item.title);
    root.unmount();
  });

  it('keeps the stored screen when the fresh load has a different title', async () => {
    const localStore = await prepareLocalStore();
    const stored = await screenDataReadLatest({
      localStore,
      clock: { now: () => new Date('2026-12-24T00:00:00Z') },
    })({ pjcode: 'project-a', screenUrl: '/projects/project-a/prs' });
    if (stored.kind !== 'read') throw new Error('Expected stored screen');
    await localStore.screenSnapshotRepository.save({
      ...stored.screen,
      items: stored.screen.items.map((storedItem) => ({
        ...storedItem,
        title: 'Stored title',
      })),
    });
    await localStore.projectItemRepository.replaceAll('project-a', [
      { ...item, title: 'Fresh title' },
    ]);
    openStore.mockResolvedValue({ repositories: localStore });

    const { root } = await renderHarness();

    expect(currentState?.screen?.items[0]?.title).toBe('Stored title');
    root.unmount();
  });

  it('sets saveError when undo rejects through the returned undo function', async () => {
    const localStore = await prepareLocalStore();
    openStore.mockResolvedValue({ repositories: localStore });
    const { root } = await renderHarness();
    localStore.pendingOperationRepository.delete = async () => {
      throw new Error('undo storage unavailable');
    };

    await act(async () => {
      await currentState?.submit(item.projectItemId);
    });
    await act(async () => {
      await currentState?.undo();
    });

    expect(currentState?.saveError).toBe('undo storage unavailable');
    root.unmount();
  });

  it('sets saveError to the operation kind when undo returns without a screen', async () => {
    const localStore = await prepareLocalStore();
    openStore.mockResolvedValue({ repositories: localStore });
    const { root } = await renderHarness();

    await act(async () => {
      await currentState?.submit(item.projectItemId);
    });
    localStore.projectRepository.load = async () => undefined;
    await act(async () => {
      await currentState?.undo();
    });

    expect(currentState?.saveError).toBe('operation projectNotCached');
    root.unmount();
  });
});
