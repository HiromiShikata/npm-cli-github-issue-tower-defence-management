import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Comment } from '../../domain/Comment';
import type { Project } from '../../domain/Project';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';
import type { Story } from '../../domain/Story';
import type { SyncCursor } from '../../domain/SyncCursor';
import type { PendingOperationValueOperation } from '../../usecase/adapter-interface/localPendingOperationRepository';
import type {
  ServerGateway,
  ServerOperationSubmitResult,
} from '../../usecase/adapter-interface/serverGateway';
import { createInMemoryClock } from '../../usecase/inMemoryClock';
import { pendingOperationCreate } from '../../usecase/pendingOperationCreate';
import { pendingOperationSendQueue } from '../../usecase/pendingOperationSendQueue';
import type { ScreenData } from '../../usecase/screenData';
import { screenSnapshotRead } from '../../usecase/screenSnapshotRead';
import { screenSnapshotReload } from '../../usecase/screenSnapshotReload';
import { dexieOpenLocalStore } from './dexieLocalStore';
import { DexieLocalStoreDatabase } from './dexieLocalStoreDatabase';

type LocalStore = Awaited<ReturnType<typeof dexieOpenLocalStore>>;
const date = (value: string) => new Date(value);
const project = (pjcode: string): Project => ({
  pjcode,
  name: `Project ${pjcode}`,
  githubProjectUrl: `https://github.com/example/${pjcode}`,
});
const story = (storyOptionId: string): Story => ({
  storyOptionId,
  name: `Story ${storyOptionId}`,
  color: 'BLUE',
  description: 'Description',
  order: 1,
});
const item = (projectItemId: string, pjcode = 'project-a'): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 42,
  title: `Title ${projectItemId}`,
  status: 'Preparation',
  storyOptionId: 'story-a',
  agent: 'agent-a',
  nextActionDate: date('2026-12-25T00:00:00Z'),
  nextActionHour: 10,
  updatedAt: date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: [],
  statusLabelTargetStatus: 'Preparation',
  hasStatusLabelMismatch: false,
  ...(pjcode === 'project-b' ? { storyOptionId: 'story-b' } : {}),
});
const detail = (projectItemId: string): ProjectItemDetail => ({
  projectItemId,
  body: `Body ${projectItemId}`,
  updatedAt: date('2026-12-24T00:00:00Z'),
});
const comment = (commentId: string, projectItemId: string): Comment => ({
  commentId,
  projectItemId,
  author: 'owner',
  body: `Comment ${commentId}`,
  createdAt: date('2026-12-24T00:00:00Z'),
});
const operation = (
  operationId: string,
  createdAt: string,
): PendingOperationValueOperation => ({
  operationId,
  kind: 'Status',
  projectItemId: 'item-a',
  value: { statusName: 'Preparation', commentBody: null },
  state: 'Queued',
  attemptCount: 0,
  rejectionReason: null,
  createdAt: date(createdAt),
});
const cursor = (pjcode: string): SyncCursor => ({
  pjcode,
  revision: 7,
  lastFullSyncAt: date('2026-12-24T00:00:00Z'),
});
const screen = (): ScreenData => ({
  snapshot: {
    screenUrl: '/projects/project-a/TodoByHuman',
    revision: 7,
    pinnedAt: date('2026-12-24T00:00:00Z'),
  },
  project: project('project-a'),
  stories: [story('story-a')],
  items: [item('item-a')],
  rejectedOperationCount: 0,
});
const ids = <T extends { projectItemId: string }>(values: T[]) =>
  values.map(({ projectItemId }) => projectItemId).sort();
const storyIds = (values: Story[]) =>
  values.map(({ storyOptionId }) => storyOptionId).sort();

let store: LocalStore;

type ServerCallResolver = (result: ServerOperationSubmitResult) => void;

describe('dexieLocalStore', () => {
  beforeEach(async () => {
    store = await dexieOpenLocalStore({ indexedDB: new IDBFactory() });
  });
  afterEach(() => store.close());

  it('treats a screen snapshot row saved before the rejected count as not cached', async () => {
    store.close();
    const indexedDB = new IDBFactory();
    const database = new DexieLocalStoreDatabase(indexedDB);
    await database.open();
    await database.projects.put(project('project-a'));
    await database.table('screenSnapshots').put({
      screenUrl: '/project-a/queued',
      snapshot: {
        screenUrl: '/project-a/queued',
        revision: 1,
        pinnedAt: '2026-12-24T00:00:00.000Z',
      },
      project: project('project-a'),
      stories: [],
      items: [],
    });
    database.close();

    store = await dexieOpenLocalStore({ indexedDB });
    await expect(
      screenSnapshotRead({ localStore: store.repositories })(
        '/project-a/queued',
      ),
    ).resolves.toEqual({ kind: 'notPinned', screenUrl: '/project-a/queued' });
    await expect(
      screenSnapshotReload({
        localStore: store.repositories,
        clock: createInMemoryClock(),
      })({ pjcode: 'project-a', screenUrl: '/project-a/queued' }),
    ).resolves.toMatchObject({ kind: 'reloaded' });
  });

  it('saves, lists per project item, and deletes created task notices', async () => {
    const notices = store.repositories.createdTaskNoticeRepository;
    await notices.save('project-a', {
      projectItemId: 'item-1',
      createdIssueUrl: 'https://github.com/example/repository/issues/1',
    });
    await notices.save('project-a', {
      projectItemId: 'item-1',
      createdIssueUrl: 'https://github.com/example/repository/issues/2',
    });
    await notices.save('project-a', {
      projectItemId: 'item-2',
      createdIssueUrl: 'https://github.com/example/repository/issues/3',
    });
    await expect(
      notices.listByProjectItem('project-a', 'item-1'),
    ).resolves.toEqual([
      {
        projectItemId: 'item-1',
        createdIssueUrl: 'https://github.com/example/repository/issues/1',
      },
      {
        projectItemId: 'item-1',
        createdIssueUrl: 'https://github.com/example/repository/issues/2',
      },
    ]);
    await notices.deleteByProjectItem('project-a', 'item-1');
    await expect(
      notices.listByProjectItem('project-a', 'item-1'),
    ).resolves.toEqual([]);
    await expect(
      notices.listByProjectItem('project-a', 'item-2'),
    ).resolves.toEqual([
      {
        projectItemId: 'item-2',
        createdIssueUrl: 'https://github.com/example/repository/issues/3',
      },
    ]);
  });

  it('loads and saves projects', async () => {
    expect(
      await store.repositories.projectRepository.load('project-a'),
    ).toBeUndefined();
    await store.repositories.projectRepository.save(project('project-a'));
    await store.repositories.projectRepository.save({
      ...project('project-a'),
      name: 'Updated',
    });
    await expect(
      store.repositories.projectRepository.load('project-a'),
    ).resolves.toEqual({ ...project('project-a'), name: 'Updated' });
  });

  it('lists and replaces stories within a project', async () => {
    await store.repositories.storyRepository.replaceAll('project-a', [
      story('old'),
    ]);
    await store.repositories.storyRepository.replaceAll('project-b', [
      story('other'),
    ]);
    await store.repositories.storyRepository.replaceAll('project-a', [
      story('new'),
    ]);
    expect(
      storyIds(
        await store.repositories.storyRepository.listByProject('project-a'),
      ),
    ).toEqual(['new']);
    expect(
      storyIds(
        await store.repositories.storyRepository.listByProject('project-b'),
      ),
    ).toEqual(['other']);
  });

  it('lists, replaces, upserts, and deletes project items within a project', async () => {
    await store.repositories.projectItemRepository.replaceAll('project-a', [
      item('a1'),
      item('a2'),
    ]);
    await store.repositories.projectItemRepository.replaceAll('project-b', [
      item('b1', 'project-b'),
    ]);
    await store.repositories.projectItemRepository.upsertMany('project-a', [
      { ...item('a1'), title: 'Updated' },
      item('a3'),
    ]);
    await store.repositories.projectItemRepository.deleteMany('project-a', [
      'a2',
      'missing',
    ]);
    expect(
      ids(
        await store.repositories.projectItemRepository.listByProject(
          'project-a',
        ),
      ),
    ).toEqual(['a1', 'a3']);
    await expect(
      store.repositories.projectItemRepository.listByProject('project-b'),
    ).resolves.toEqual([item('b1', 'project-b')]);
    await expect(
      store.repositories.projectItemRepository.listByProject('project-a'),
    ).resolves.toContainEqual({ ...item('a1'), title: 'Updated' });
  });
  it('applies a sync patch to items and its project cursor atomically', async () => {
    await store.repositories.projectItemRepository.replaceAll('project-a', [
      item('a1'),
      item('a2'),
    ]);
    await store.repositories.projectItemRepository.replaceAll('project-b', [
      item('a2', 'project-b'),
    ]);
    const patchCursor = {
      pjcode: 'project-a',
      revision: 8,
      lastFullSyncAt: date('2026-12-25T00:00:00Z'),
    };
    await store.repositories.syncPatchRepository.applySyncPatch('project-a', {
      upserts: [{ ...item('a1'), title: 'Updated' }, item('a3')],
      deletedProjectItemIds: ['a2', 'missing'],
      storyUpserts: [],
      deletedStoryOptionIds: [],
      cursor: patchCursor,
    });

    await expect(
      store.repositories.projectItemRepository.listByProject('project-a'),
    ).resolves.toEqual([{ ...item('a1'), title: 'Updated' }, item('a3')]);
    await expect(
      store.repositories.projectItemRepository.listByProject('project-b'),
    ).resolves.toEqual([item('a2', 'project-b')]);
    await expect(
      store.repositories.syncCursorRepository.load('project-a'),
    ).resolves.toEqual(patchCursor);
  });
  it('saves the project included in a sync patch', async () => {
    const patchCursor = {
      pjcode: 'project-a',
      revision: 8,
      lastFullSyncAt: null,
    };
    const updatedProject = { ...project('project-a'), name: 'Updated' };

    await store.repositories.syncPatchRepository.applySyncPatch('project-a', {
      upserts: [],
      deletedProjectItemIds: [],
      storyUpserts: [],
      deletedStoryOptionIds: [],
      project: updatedProject,
      cursor: patchCursor,
    });

    await expect(
      store.repositories.projectRepository.load('project-a'),
    ).resolves.toEqual(updatedProject);
  });
  it('keeps items and cursor unchanged when a sync patch item cannot be mapped', async () => {
    const previousItems = [item('original')];
    const previousCursor = cursor('project-a');
    await store.repositories.projectItemRepository.replaceAll(
      'project-a',
      previousItems,
    );
    await store.repositories.syncCursorRepository.save(previousCursor);
    await expect(
      store.repositories.syncPatchRepository.applySyncPatch('project-a', {
        upserts: [
          item('replacement'),
          { ...item('invalid'), updatedAt: new Date('invalid') },
        ],
        deletedProjectItemIds: ['original'],
        storyUpserts: [],
        deletedStoryOptionIds: [],
        cursor: { ...previousCursor, revision: 8 },
      }),
    ).rejects.toThrow();

    await expect(
      store.repositories.projectItemRepository.listByProject('project-a'),
    ).resolves.toEqual(previousItems);
    await expect(
      store.repositories.syncCursorRepository.load('project-a'),
    ).resolves.toEqual(previousCursor);
  });
  it('stores the cursor for an empty sync patch', async () => {
    const patchCursor = {
      pjcode: 'project-a',
      revision: 8,
      lastFullSyncAt: null,
    };
    await store.repositories.syncPatchRepository.applySyncPatch('project-a', {
      upserts: [],
      deletedProjectItemIds: [],
      storyUpserts: [],
      deletedStoryOptionIds: [],
      cursor: patchCursor,
    });

    await expect(
      store.repositories.syncCursorRepository.load('project-a'),
    ).resolves.toEqual(patchCursor);
  });
  it('applies story changes atomically for one project without touching another project', async () => {
    await store.repositories.storyRepository.replaceAll('project-a', [
      story('old-a'),
      story('keep-a'),
    ]);
    await store.repositories.storyRepository.replaceAll('project-b', [
      story('keep-b'),
    ]);
    const patchCursor = {
      pjcode: 'project-a',
      revision: 9,
      lastFullSyncAt: null,
    };

    await store.repositories.syncPatchRepository.applySyncPatch('project-a', {
      upserts: [],
      deletedProjectItemIds: [],
      storyUpserts: [story('new-a')],
      deletedStoryOptionIds: ['old-a'],
      cursor: patchCursor,
    });

    await expect(
      store.repositories.storyRepository.listByProject('project-a'),
    ).resolves.toEqual([story('keep-a'), story('new-a')]);
    await expect(
      store.repositories.storyRepository.listByProject('project-b'),
    ).resolves.toEqual([story('keep-b')]);
    await expect(
      store.repositories.syncCursorRepository.load('project-a'),
    ).resolves.toEqual(patchCursor);
  });

  it('finds and saves project item details', async () => {
    expect(
      await store.repositories.projectItemDetailRepository.find('item-a'),
    ).toBeUndefined();
    await store.repositories.projectItemDetailRepository.save(detail('item-a'));
    await store.repositories.projectItemDetailRepository.save({
      ...detail('item-a'),
      body: 'Updated',
    });
    await expect(
      store.repositories.projectItemDetailRepository.find('item-a'),
    ).resolves.toEqual({ ...detail('item-a'), body: 'Updated' });
  });

  it('persists every optional project item detail field and restores absent fields', async () => {
    const richDetail = {
      ...detail('item-rich'),
      url: 'https://github.com/example/repository/issues/7',
      title: 'Issue title',
      labels: ['bug'],
      state: 'closed',
      stateReason: 'not_planned',
      crossReferences: [
        {
          referencedAt: date('2026-12-23T00:00:00Z'),
          source: {
            kind: 'Issue',
            repositoryNameWithOwner: 'example/other',
            number: 8,
            title: 'Other issue',
            state: 'open',
            stateReason: null,
            url: 'https://github.com/example/other/issues/8',
          },
        },
      ],
      pullRequest: {
        mergeStatus: null,
        files: [
          {
            path: 'src/example.ts',
            additions: 2,
            deletions: 1,
            status: 'modified',
            patch: '@@',
            rawUrl:
              'https://github.com/example/repository/raw/main/src/example.ts',
          },
        ],
        commits: [
          {
            sha: 'abc123',
            message: 'Update',
            author: 'owner',
            authoredAt: date('2026-12-22T00:00:00Z'),
          },
        ],
      },
      relatedPullRequests: [
        {
          url: 'https://github.com/example/repository/pull/9',
          branchName: 'feature/detail',
          createdAt: date('2026-12-21T00:00:00Z'),
          isDraft: false,
          isResolvedAllReviewComments: true,
          isCiStatusAvailable: true,
          mergeStatus: {
            isConflicted: false,
            mergeableStatus: 'MERGEABLE',
            isPassedAllCiJob: true,
            isCiStateSuccess: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
          },
          summary: null,
          files: [],
          commits: [],
        },
      ],
    } satisfies ProjectItemDetail;
    await store.repositories.projectItemDetailRepository.save(richDetail);
    await expect(
      store.repositories.projectItemDetailRepository.find('item-rich'),
    ).resolves.toEqual(richDetail);
    await store.repositories.projectItemDetailRepository.save(
      detail('item-legacy'),
    );
    await expect(
      store.repositories.projectItemDetailRepository.find('item-legacy'),
    ).resolves.toEqual(detail('item-legacy'));
  });

  it('lists and replaces comments for a project item', async () => {
    await store.repositories.commentRepository.replaceForProjectItem('item-a', [
      comment('c1', 'item-a'),
      comment('c2', 'item-a'),
    ]);
    await store.repositories.commentRepository.replaceForProjectItem('item-b', [
      comment('other', 'item-b'),
    ]);
    await store.repositories.commentRepository.replaceForProjectItem('item-a', [
      comment('c3', 'item-a'),
    ]);
    await expect(
      store.repositories.commentRepository.listByProjectItem('item-a'),
    ).resolves.toEqual([comment('c3', 'item-a')]);
    await expect(
      store.repositories.commentRepository.listByProjectItem('item-b'),
    ).resolves.toEqual([comment('other', 'item-b')]);
  });

  it('lists pending operations in createdAt and operationId order and upserts, finds, and deletes them', async () => {
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('z', '2026-12-24T00:00:01Z'),
    );
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('a', '2026-12-24T00:00:00Z'),
    );
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('m', '2026-12-24T00:00:00Z'),
    );
    await store.repositories.pendingOperationRepository.save(
      'project-b',
      operation('other', '2026-12-24T00:00:00Z'),
    );
    expect(
      (
        await store.repositories.pendingOperationRepository.listByProject(
          'project-a',
        )
      ).map(({ operationId }) => operationId),
    ).toEqual(['a', 'm', 'z']);
    await store.repositories.pendingOperationRepository.save('project-a', {
      ...operation('a', '2026-12-24T00:00:00Z'),
      attemptCount: 9,
    });
    await expect(
      store.repositories.pendingOperationRepository.find('project-a', 'a'),
    ).resolves.toEqual({
      ...operation('a', '2026-12-24T00:00:00Z'),
      attemptCount: 9,
    });
    await store.repositories.pendingOperationRepository.delete(
      'project-a',
      'missing',
    );
    await store.repositories.pendingOperationRepository.delete(
      'project-a',
      'a',
    );
    await expect(
      store.repositories.pendingOperationRepository.find('project-a', 'a'),
    ).resolves.toBeUndefined();
    await expect(
      store.repositories.pendingOperationRepository.listByProject('project-b'),
    ).resolves.toEqual([operation('other', '2026-12-24T00:00:00Z')]);
  });

  it('stores and loads a project-targeted pending operation with a null item id', async () => {
    const projectOperation: PendingOperationValueOperation = {
      operationId: 'project-limit',
      kind: 'ProjectMaximumPreparingIssues',
      projectItemId: null,
      value: { maximumPreparingIssuesCount: 4 },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: date('2026-12-24T00:00:00Z'),
    };

    await store.repositories.pendingOperationRepository.save(
      'project-a',
      projectOperation,
    );

    await expect(
      store.repositories.pendingOperationRepository.find(
        'project-a',
        'project-limit',
      ),
    ).resolves.toEqual(projectOperation);
  });

  it('loads and saves sync cursors', async () => {
    expect(
      await store.repositories.syncCursorRepository.load('project-a'),
    ).toBeUndefined();
    await store.repositories.syncCursorRepository.save(cursor('project-a'));
    await store.repositories.syncCursorRepository.save({
      ...cursor('project-a'),
      revision: 8,
    });
    await expect(
      store.repositories.syncCursorRepository.load('project-a'),
    ).resolves.toEqual({ ...cursor('project-a'), revision: 8 });
  });

  it('loads and saves complete screen data and returns undefined for an unknown URL', async () => {
    await expect(
      store.repositories.screenSnapshotRepository.load('/unknown'),
    ).resolves.toBeUndefined();
    await store.repositories.screenSnapshotRepository.save(screen());
    await expect(
      store.repositories.screenSnapshotRepository.load(
        '/projects/project-a/TodoByHuman',
      ),
    ).resolves.toEqual(screen());
  });

  it('persists in-place item edits when saving a screen snapshot', async () => {
    await store.repositories.projectItemRepository.replaceAll('project-a', [
      item('item-a'),
    ]);
    const items =
      await store.repositories.projectItemRepository.listByProject('project-a');
    items[0].status = 'Done';

    await store.repositories.screenSnapshotRepository.save({
      ...screen(),
      items,
    });

    await expect(
      store.repositories.screenSnapshotRepository.load(
        '/projects/project-a/TodoByHuman',
      ),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ status: 'Done' })],
    });
  });

  it('keeps stories unchanged when replaceAll receives an invalid date row', async () => {
    await store.repositories.storyRepository.replaceAll('project-a', [
      story('original'),
    ]);
    const invalidStory = Object.fromEntries(
      Object.entries(story('invalid')).filter(([key]) => key !== 'name'),
    ) as unknown as Story;
    await expect(
      store.repositories.storyRepository.replaceAll('project-a', [
        story('replacement'),
        invalidStory,
      ]),
    ).rejects.toThrow();
    expect(
      storyIds(
        await store.repositories.storyRepository.listByProject('project-a'),
      ),
    ).toEqual(['original']);
  });

  it('keeps items unchanged when replaceAll, upsertMany, or replaceForProjectItem maps a later row unsuccessfully', async () => {
    await store.repositories.projectItemRepository.replaceAll('project-a', [
      item('original'),
    ]);
    const invalidItem = { ...item('invalid'), updatedAt: new Date('invalid') };
    await expect(
      store.repositories.projectItemRepository.replaceAll('project-a', [
        item('replacement'),
        invalidItem,
      ]),
    ).rejects.toThrow();
    await expect(
      store.repositories.projectItemRepository.listByProject('project-a'),
    ).resolves.toEqual([item('original')]);
    await expect(
      store.repositories.projectItemRepository.upsertMany('project-a', [
        item('replacement'),
        invalidItem,
      ]),
    ).rejects.toThrow();
    await expect(
      store.repositories.projectItemRepository.listByProject('project-a'),
    ).resolves.toEqual([item('original')]);
    await store.repositories.commentRepository.replaceForProjectItem('item-a', [
      comment('original', 'item-a'),
    ]);
    const invalidComment = {
      ...comment('invalid', 'item-a'),
      createdAt: new Date('invalid'),
    };
    await expect(
      store.repositories.commentRepository.replaceForProjectItem('item-a', [
        comment('replacement', 'item-a'),
        invalidComment,
      ]),
    ).rejects.toThrow();
    await expect(
      store.repositories.commentRepository.listByProjectItem('item-a'),
    ).resolves.toEqual([comment('original', 'item-a')]);
  });

  it('rejects with the open error when opening IndexedDB fails', async () => {
    const openError = new Error('open failed');
    const failingFactory = {
      open: () => {
        const request = {
          error: openError,
          onerror: null as (() => void) | null,
        };
        queueMicrotask(() => request.onerror?.());
        return request;
      },
    } as unknown as IDBFactory;
    await expect(
      dexieOpenLocalStore({ indexedDB: failingFactory }),
    ).rejects.toBe(openError);
  });

  it('rejects every repository method after close', async () => {
    store.close();
    const calls = [
      store.repositories.projectRepository.load('project-a'),
      store.repositories.projectRepository.save(project('project-a')),
      store.repositories.storyRepository.listByProject('project-a'),
      store.repositories.storyRepository.replaceAll('project-a', []),
      store.repositories.projectItemRepository.listByProject('project-a'),
      store.repositories.projectItemRepository.replaceAll('project-a', []),
      store.repositories.projectItemRepository.upsertMany('project-a', []),
      store.repositories.projectItemRepository.deleteMany('project-a', []),
      store.repositories.projectItemDetailRepository.find('item-a'),
      store.repositories.projectItemDetailRepository.save(detail('item-a')),
      store.repositories.commentRepository.listByProjectItem('item-a'),
      store.repositories.commentRepository.replaceForProjectItem('item-a', []),
      store.repositories.pendingOperationRepository.listByProject('project-a'),
      store.repositories.pendingOperationRepository.find(
        'project-a',
        'operation-a',
      ),
      store.repositories.pendingOperationRepository.save(
        'project-a',
        operation('operation-a', '2026-12-24T00:00:00Z'),
      ),
      store.repositories.pendingOperationRepository.delete(
        'project-a',
        'operation-a',
      ),
      store.repositories.syncCursorRepository.load('project-a'),
      store.repositories.syncCursorRepository.save(cursor('project-a')),
      store.repositories.screenSnapshotRepository.load('/screen'),
      store.repositories.screenSnapshotRepository.save(screen()),
    ];
    for (const call of calls) await expect(call).rejects.toThrow();
  });

  it('rejects an invalid pending operation and stores nothing', async () => {
    const invalidOperation = {
      ...operation('invalid', '2026-12-24T00:00:00Z'),
      createdAt: new Date('invalid'),
    };
    await expect(
      store.repositories.pendingOperationRepository.save(
        'project-a',
        invalidOperation,
      ),
    ).rejects.toThrow();
    await expect(
      store.repositories.pendingOperationRepository.find(
        'project-a',
        'invalid',
      ),
    ).resolves.toBeUndefined();
  });

  it('returns after saving the local submit state while the server send remains pending', async () => {
    await store.repositories.projectRepository.save(project('project-a'));
    await store.repositories.projectItemRepository.replaceAll('project-a', [
      item('item-a'),
    ]);
    await store.repositories.screenSnapshotRepository.save(screen());

    let serverCallResolved = false;
    let resolveServerCallStarted: (() => void) | null = null;
    const serverCallStarted = new Promise<void>((resolve) => {
      resolveServerCallStarted = resolve;
    });
    let resolveServerCall: ServerCallResolver | undefined;
    const serverCall = new Promise<ServerOperationSubmitResult>((resolve) => {
      resolveServerCall = resolve;
    });
    const serverGateway: ServerGateway = {
      readChangesAfter: vi.fn(),
      readFullSnapshot: vi.fn(),
      submitOperation: vi.fn(async () => {
        resolveServerCallStarted?.();
        const result = await serverCall;
        serverCallResolved = true;
        return result;
      }),
    };
    const clock = createInMemoryClock(date('2026-12-24T00:00:09Z'));
    const submitResult = await pendingOperationCreate({
      localStore: store.repositories,
      clock,
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/TodoByHuman',
      itemDetailProjectItemId: 'item-a',
      draft: {
        operationId: 'submit-operation',
        projectItemId: 'item-a',
        kind: 'CreateTaskStatus',
        value: {
          nameWithOwner: 'example/repository',
          title: 'Task from comment',
        },
      },
    });

    expect(submitResult.kind).toBe('created');
    const savedScreen = await store.repositories.screenSnapshotRepository.load(
      '/projects/project-a/TodoByHuman',
    );
    expect(savedScreen?.snapshot).toMatchObject({
      screenUrl: '/projects/project-a/TodoByHuman',
    });
    expect(savedScreen?.items).toEqual([item('item-a')]);
    expect(
      await store.repositories.pendingOperationRepository.find(
        'project-a',
        'submit-operation',
      ),
    ).toMatchObject({ state: 'Queued' });

    const sendPromise = pendingOperationSendQueue({
      localStore: store.repositories,
      serverGateway,
      clock,
    })('project-a');
    await serverCallStarted;
    expect(serverGateway.submitOperation).toHaveBeenCalledTimes(1);
    expect(serverCallResolved).toBe(false);
    expect(
      await store.repositories.pendingOperationRepository.find(
        'project-a',
        'submit-operation',
      ),
    ).toMatchObject({ state: 'Sending' });

    resolveServerCall?.({ kind: 'applied' });
    await sendPromise;
  });
});
