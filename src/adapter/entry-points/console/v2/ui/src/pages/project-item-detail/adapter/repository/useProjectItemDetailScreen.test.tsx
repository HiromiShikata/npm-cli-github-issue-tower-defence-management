/** @vitest-environment jsdom */
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalStoreRepositories } from '../../../../usecase/adapter-interface/localStoreRepositories';
import type { PendingOperationSendQueueResult } from '../../../../usecase/pendingOperationSendQueue';
import type { ScreenData } from '../../../../usecase/screenData';

const { openStore, reload, sync } = vi.hoisted(() => ({
  openStore: vi.fn(),
  reload: vi.fn(),
  sync: vi.fn(),
}));

vi.mock('../../../../adapter/repository/dexieLocalStore', () => ({
  dexieOpenLocalStore: openStore,
}));
vi.mock('../../../../usecase/screenSnapshotReload', () => ({
  screenSnapshotReload: reload,
}));
vi.mock('../../../../usecase/projectItemDetailSync', () => ({
  projectItemDetailSync: sync,
}));
vi.mock(
  '../../../../adapter/repository/httpServerProjectItemDetailGateway',
  () => ({
    createHttpServerProjectItemDetailGateway: vi.fn(),
  }),
);

const noticeRepositories = {
  createdTaskNoticeRepository: {
    listByProjectItem: async () => [],
    deleteByProjectItem: async () => undefined,
  },
};

function makeScreen(
  body: string | null,
  ...issueOperationsEnabledArguments: [boolean?]
): ScreenData {
  const [issueOperationsEnabled] = issueOperationsEnabledArguments;
  return {
    snapshot: { screenUrl: '/', revision: 1, pinnedAt: new Date(0) },
    project: {
      pjcode: 'project',
      name: 'Project',
      githubProjectUrl: 'https://github.com/example/project',
    },
    stories: [],
    rejectedOperationCount: 0,
    items: [
      {
        projectItemId: 'item',
        kind: 'Issue',
        number: 1,
        title: 'Item',
        status: 'Todo by human',
        storyOptionId: null,
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        updatedAt: new Date(0),
        isClosed: false,
        assigneeLogins: [],
        dependedIssueUrls: [],
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
      },
    ],
    itemDetail: {
      projectItemId: 'item',
      detail:
        body === null
          ? null
          : { projectItemId: 'item', body, updatedAt: new Date(0) },
      comments: [],
    },
    issueOperationsEnabled:
      issueOperationsEnabledArguments.length < 1
        ? false
        : issueOperationsEnabled,
  };
}

const Harness = ({
  children,
}: {
  children: (screen: ScreenData | null) => ReactNode;
}) => {
  const { screen } = useProjectItemDetailScreen('project', 'item');
  return children(screen);
};

const CreatedTaskUrlsHarness = ({
  children,
}: {
  children: (urls: string[]) => ReactNode;
}) => {
  const state = useProjectItemDetailScreen('project', 'item');
  return children(state.createdTaskUrls);
};

const SubmitCapture = ({
  latest,
  sendQueue,
}: {
  latest: { state: ProjectItemDetailScreenState | null };
  sendQueue: () => Promise<never>;
}) => {
  latest.state = useProjectItemDetailScreen('project', 'item', { sendQueue });
  return null;
};

const SubmitCreatedTaskNoticeHarness = ({
  latest,
  sendQueue,
}: {
  latest: { state: ProjectItemDetailScreenState | null };
  sendQueue: (
    repositories: LocalStoreRepositories,
  ) => Promise<PendingOperationSendQueueResult>;
}) => {
  latest.state = useProjectItemDetailScreen('project', 'item', { sendQueue });
  return <output>{latest.state.createdTaskUrls.join(',') || 'none'}</output>;
};

const NotFoundAwareHarness = ({
  children,
}: {
  children: (screen: ScreenData | null, notFound: boolean) => ReactNode;
}) => {
  const state = useProjectItemDetailScreen('project', 'item');
  return children(state.screen, state.notFound);
};

import { createInMemoryLocalStore } from '../../../../usecase/inMemoryLocalStore';
import type { ProjectItemDetailSubmitAction } from '../../domain/projectItemDetailSubmitNotice';
import {
  type ProjectItemDetailScreenState,
  useProjectItemDetailScreen,
} from './useProjectItemDetailScreen';

describe('useProjectItemDetailScreen', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
    reload.mockReset();
  });

  it('keeps the displayed snapshot while background sync stores the missing detail', async () => {
    const displayed = makeScreen(null);
    const synced = makeScreen('Changed server body');
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: noticeRepositories,
    });
    reload
      .mockReturnValueOnce(async () => ({
        kind: 'reloaded',
        screen: displayed,
      }))
      .mockReturnValueOnce(async () => ({ kind: 'reloaded', screen: synced }));
    sync.mockReturnValue(async () => 'found');

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <Harness>
          {(screen) => (
            <output>{screen?.itemDetail?.detail?.body ?? 'empty'}</output>
          )}
        </Harness>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toBe('empty');
    expect(reload).toHaveBeenCalledTimes(1);
    root.unmount();
  });

  it('shows the created task URLs stored by background sync once when the screen loads', async () => {
    const createdIssueUrl = 'https://github.com/example/repository/issues/9';
    const listByProjectItem = vi.fn(async () => [
      { projectItemId: 'item', createdIssueUrl },
    ]);
    const deleteByProjectItem = vi.fn(async () => undefined);
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: {
        createdTaskNoticeRepository: {
          listByProjectItem,
          deleteByProjectItem,
        },
      },
    });
    reload.mockReturnValue(async () => ({
      kind: 'reloaded',
      screen: makeScreen('body', true),
    }));
    sync.mockReturnValue(async () => 'found');

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <CreatedTaskUrlsHarness>
          {(urls) => <output>{urls.join(',') || 'none'}</output>}
        </CreatedTaskUrlsHarness>,
      );
    });

    await vi.waitFor(() => expect(container.textContent).toBe(createdIssueUrl));
    expect(listByProjectItem).toHaveBeenCalledWith('project', 'item');
    expect(deleteByProjectItem).toHaveBeenCalledWith('project', 'item');
    root.unmount();
  });

  it('does not load or expose created task URLs when issue writes are false', async () => {
    const issueOperationsEnabled = false;
    const createdIssueUrl = 'https://github.com/example/repository/issues/9';
    const listByProjectItem = vi.fn(async () => [
      { projectItemId: 'item', createdIssueUrl },
    ]);
    const deleteByProjectItem = vi.fn(async () => undefined);
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: {
        createdTaskNoticeRepository: {
          listByProjectItem,
          deleteByProjectItem,
        },
      },
    });
    reload.mockReturnValue(async () => ({
      kind: 'reloaded',
      screen: makeScreen('body', issueOperationsEnabled),
    }));
    sync.mockReturnValue(async () => 'found');

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <CreatedTaskUrlsHarness>
          {(urls) => <output>{urls.join(',') || 'none'}</output>}
        </CreatedTaskUrlsHarness>,
      );
    });

    await vi.waitFor(() => expect(container.textContent).toBe('none'));
    expect(listByProjectItem).not.toHaveBeenCalled();
    expect(deleteByProjectItem).not.toHaveBeenCalled();
    root.unmount();
  });

  it('resolves a create task submit after one pending operation is stored, without awaiting the server send', async () => {
    const store = createInMemoryLocalStore();
    await store.projectRepository.save({
      pjcode: 'project',
      name: 'Project',
      githubProjectUrl: 'https://example.test/project',
    });
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: store,
    });
    reload.mockReturnValue(async () => ({
      kind: 'reloaded',
      screen: makeScreen('body'),
    }));
    sync.mockReturnValue(async () => 'found');
    const sendQueue = vi.fn(() => new Promise<never>(() => undefined));
    const latest: {
      state: ProjectItemDetailScreenState | null;
    } = { state: null };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<SubmitCapture latest={latest} sendQueue={sendQueue} />);
    });
    await vi.waitFor(() => expect(latest.state?.screen).not.toBeNull());

    expect(
      await store.pendingOperationRepository.listByProject('project'),
    ).toHaveLength(0);
    // The send never settles. Awaiting submit directly therefore only
    // completes when submit does not wait for the send, with no clock involved.
    const result = await latest.state?.submit({
      type: 'CreateTaskStatus',
      nameWithOwner: 'owner/repository',
      title: 'Task from comment',
    } as ProjectItemDetailSubmitAction);

    expect(result).toBe(true);
    expect(sendQueue).toHaveBeenCalledTimes(1);
    expect(
      await store.pendingOperationRepository.listByProject('project'),
    ).toHaveLength(1);
    root.unmount();
  });

  it('keeps the create task submit successful when the background send rejects', async () => {
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: createInMemoryLocalStore(),
    });
    reload.mockReturnValue(async () => ({
      kind: 'reloaded',
      screen: makeScreen('body'),
    }));
    sync.mockReturnValue(async () => 'found');
    const sendQueue = vi.fn(() => Promise.reject(new Error('offline')));
    const latest: {
      state: ProjectItemDetailScreenState | null;
    } = { state: null };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<SubmitCapture latest={latest} sendQueue={sendQueue} />);
    });
    await vi.waitFor(() => expect(latest.state?.screen).not.toBeNull());

    let result: boolean | undefined;
    await act(async () => {
      result = await latest.state?.submit({
        type: 'CreateTaskStatus',
        nameWithOwner: 'owner/repository',
        title: 'Task from comment',
      } as ProjectItemDetailSubmitAction);
    });

    expect(result).toBe(true);
    expect(sendQueue).toHaveBeenCalledTimes(1);
    expect(latest.state?.error).toBeNull();
    root.unmount();
  });

  it('keeps the created task notice off the screen until the next load or submit', async () => {
    const createdIssueUrl = 'https://github.com/example/repository/issues/9';
    let noticeAvailable = false;
    const listByProjectItem = vi.fn(async () =>
      noticeAvailable ? [{ projectItemId: 'item', createdIssueUrl }] : [],
    );
    const deleteByProjectItem = vi.fn(async () => undefined);
    const repositories = createInMemoryLocalStore();
    repositories.createdTaskNoticeRepository = {
      listByProjectItem,
      deleteByProjectItem,
      save: vi.fn(async () => undefined),
    };
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories,
    });
    reload.mockReturnValue(async () => ({
      kind: 'reloaded',
      screen: makeScreen('body'),
    }));
    sync.mockReturnValue(async () => 'found');
    let resolveSend!: (result: PendingOperationSendQueueResult) => void;
    const sendQueue = vi.fn(
      () =>
        new Promise<PendingOperationSendQueueResult>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const latest: {
      state: ProjectItemDetailScreenState | null;
    } = { state: null };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <SubmitCreatedTaskNoticeHarness
          latest={latest}
          sendQueue={sendQueue}
        />,
      );
    });
    await vi.waitFor(() => expect(latest.state?.screen).not.toBeNull());

    await act(async () => {
      await latest.state?.submit({
        type: 'CreateTaskStatus',
        nameWithOwner: 'owner/repository',
        title: 'Task from comment',
      } as ProjectItemDetailSubmitAction);
    });

    expect(container.textContent).toBe('none');

    await act(async () => {
      noticeAvailable = true;
      resolveSend({
        kind: 'sent',
        appliedOperationIds: [],
        rejectedOperationIds: [],
        unreachedOperationId: null,
      });
      await Promise.resolve();
    });

    expect(container.textContent).toBe('none');
    root.unmount();
  });

  it('keeps the stored detail on screen when background sync reports not found', async () => {
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: noticeRepositories,
    });
    reload.mockReset();
    reload.mockReturnValue(async () => ({
      kind: 'reloaded',
      screen: makeScreen('Stored detail'),
    }));
    sync.mockReturnValue(async () => 'notFound');

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <NotFoundAwareHarness>
          {(screen, notFound) => (
            <output>
              {screen?.itemDetail?.detail?.body ?? 'empty'}
              {notFound ? 'Item not found' : ''}
            </output>
          )}
        </NotFoundAwareHarness>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Stored detail');
    expect(container.textContent).not.toContain('Item not found');
    root.unmount();
  });

  it('sets not found when background sync reports an uncached item is missing', async () => {
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: noticeRepositories,
    });
    reload.mockReset();
    reload.mockReturnValue(async () => ({
      kind: 'reloaded',
      screen: makeScreen(null),
    }));
    sync.mockReturnValue(async () => 'notFound');

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <NotFoundAwareHarness>
          {(screen, notFound) => (
            <output>
              {screen?.itemDetail?.detail?.body ?? 'empty'}
              {notFound ? 'Item not found' : ''}
            </output>
          )}
        </NotFoundAwareHarness>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Item not found');
    root.unmount();
  });
});
