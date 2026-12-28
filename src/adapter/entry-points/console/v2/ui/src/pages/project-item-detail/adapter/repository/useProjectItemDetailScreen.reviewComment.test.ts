/** @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PendingOperationDraft } from '../../../../usecase/pendingOperationCreate';
import type { ScreenData } from '../../../../usecase/screenData';

const { openStore, reload, sync, createOperation } = vi.hoisted(() => ({
  openStore: vi.fn(),
  reload: vi.fn(),
  sync: vi.fn(),
  createOperation: vi.fn(),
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
vi.mock('../../../../usecase/pendingOperationCreate', () => ({
  pendingOperationCreate: createOperation,
}));
vi.mock(
  '../../../../adapter/repository/httpServerProjectItemDetailGateway',
  () => ({ createHttpServerProjectItemDetailGateway: vi.fn() }),
);

const makeScreen = (): ScreenData => ({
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
    detail: { projectItemId: 'item', body: 'Body', updatedAt: new Date(0) },
    comments: [],
  },
});

const Harness = ({
  onReady,
  onPendingReviewComments,
}: {
  onReady: (submit: (action: never) => Promise<boolean>) => void;
  onPendingReviewComments: (comments: unknown[]) => void;
}) => {
  const { submit, pendingReviewComments } = useProjectItemDetailScreen(
    'project',
    'item',
  );
  onReady(submit);
  onPendingReviewComments(pendingReviewComments);
  return createElement('output', null, 'ready');
};

import { useProjectItemDetailScreen } from './useProjectItemDetailScreen';

describe('useProjectItemDetailScreen review comments', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('saves exactly one ReviewComment pending operation', async () => {
    const screen = makeScreen();
    let pendingOperations: Array<{
      operationId: string;
      projectItemId: string;
      kind: 'ReviewComment';
      value: {
        path: string;
        line: number;
        side: 'LEFT' | 'RIGHT';
        body: string;
      };
      state: 'Queued';
      attemptCount: number;
      rejectionReason: null;
      createdAt: Date;
    }> = [];
    const pendingOperationRepository = {
      listByProject: vi.fn(async () => pendingOperations),
    };
    openStore.mockResolvedValue({
      close: vi.fn(),
      repositories: { pendingOperationRepository },
    });
    reload.mockReturnValue(async () => ({ kind: 'reloaded', screen }));
    sync.mockReturnValue(async () => 'found');
    const createOperationInner = vi.fn(
      async ({ draft }: { draft: PendingOperationDraft }) => {
        pendingOperations = [
          {
            ...draft,
            state: 'Queued',
            attemptCount: 0,
            rejectionReason: null,
            createdAt: new Date(0),
          },
        ] as typeof pendingOperations;
        return { kind: 'created' as const, screen };
      },
    );
    createOperation.mockReturnValue(createOperationInner);
    let submit: ((action: never) => Promise<boolean>) | undefined;
    let pendingReviewComments: unknown[] = [];
    const root = createRoot(document.body);
    await act(async () => {
      root.render(
        createElement(Harness, {
          onReady: (value) => {
            submit = value;
          },
          onPendingReviewComments: (value) => {
            pendingReviewComments = value;
          },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await submit?.({
        type: 'AddReviewComment',
        path: 'src/example.ts',
        line: 7,
        side: 'LEFT',
        body: 'trimmed body',
      } as never);
    });
    expect(createOperation).toHaveBeenCalledTimes(1);
    expect(createOperationInner).toHaveBeenCalledTimes(1);
    expect(createOperationInner.mock.calls[0][0].draft).toEqual(
      expect.objectContaining({
        kind: 'ReviewComment',
        value: {
          path: 'src/example.ts',
          line: 7,
          side: 'LEFT',
          body: 'trimmed body',
        },
      }),
    );
    expect(pendingReviewComments).toEqual([
      {
        operationId: expect.any(String),
        path: 'src/example.ts',
        line: 7,
        side: 'LEFT',
        body: 'trimmed body',
      },
    ]);
    root.unmount();
  });
});
