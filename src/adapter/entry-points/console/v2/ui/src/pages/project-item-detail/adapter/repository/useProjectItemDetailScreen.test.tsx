/** @vitest-environment jsdom */
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

const makeScreen = (body: string | null): ScreenData => ({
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
});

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

const NotFoundAwareHarness = ({
  children,
}: {
  children: (screen: ScreenData | null, notFound: boolean) => ReactNode;
}) => {
  const state = useProjectItemDetailScreen('project', 'item');
  return children(state.screen, state.notFound);
};

import { useProjectItemDetailScreen } from './useProjectItemDetailScreen';

describe('useProjectItemDetailScreen', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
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
      screen: makeScreen('body'),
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
