import { describe, expect, it } from 'vitest';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { createInMemoryServerGateway } from './inMemoryServerGateway';
import { projectItemApplyPatch } from './projectItemApplyPatch';
import type {
  SyncCursorFullSyncInput,
  SyncCursorFullSyncResult,
} from './syncCursorFullSync';

const item = (id: string) => ({
  projectItemId: id,
  kind: 'Issue' as const,
  number: 1,
  title: id,
  status: null,
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
});
const story = (storyOptionId: string, name = storyOptionId) => ({
  storyOptionId,
  name,
  color: 'BLUE',
  description: `Description ${storyOptionId}`,
  order: 1,
});
const deps = (
  localStore: ReturnType<typeof createInMemoryLocalStore>,
  gateway: ReturnType<typeof createInMemoryServerGateway>,
  syncCursorFullSync = async (
    _input: SyncCursorFullSyncInput,
  ): Promise<SyncCursorFullSyncResult> => ({
    kind: 'synced' as const,
    revision: 2,
    projectItemCount: 0,
  }),
) => ({
  localStore,
  serverGateway: gateway,
  clock: { now: () => new Date('2026-12-24T00:00:00Z') },
  syncCursorFullSync: (input?: SyncCursorFullSyncInput) =>
    syncCursorFullSync(input as SyncCursorFullSyncInput),
});
describe('projectItemApplyPatch', () => {
  it('lets the last change win when a delete is followed by an upsert', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectItemRepository.replaceAll('p', [item('x')]);
    const updatedItem = { ...item('x'), title: 'updated x' };
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 4,
          entries: [
            { revision: 3, change: { kind: 'delete', projectItemId: 'x' } },
            {
              revision: 4,
              change: { kind: 'upsert', projectItem: updatedItem },
            },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 4,
      upsertedCount: 1,
      deletedCount: 1,
    });
    await expect(
      localStore.projectItemRepository.listByProject('p'),
    ).resolves.toEqual([updatedItem]);
  });

  it('keeps an item deleted when an upsert is followed by a delete', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 4,
          entries: [
            {
              revision: 3,
              change: { kind: 'upsert', projectItem: item('x') },
            },
            { revision: 4, change: { kind: 'delete', projectItemId: 'x' } },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 4,
      upsertedCount: 1,
      deletedCount: 1,
    });
    await expect(
      localStore.projectItemRepository.listByProject('p'),
    ).resolves.toEqual([]);
    await expect(localStore.syncCursorRepository.load('p')).resolves.toEqual({
      pjcode: 'p',
      revision: 4,
      lastFullSyncAt: null,
    });
  });

  it('stores the last change for each item in one patch', async () => {
    const localStore = createInMemoryLocalStore();
    const updatedA = { ...item('a'), title: 'updated a' };
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 6,
          entries: [
            { revision: 3, change: { kind: 'upsert', projectItem: item('a') } },
            { revision: 4, change: { kind: 'upsert', projectItem: item('b') } },
            {
              revision: 5,
              change: { kind: 'upsert', projectItem: updatedA },
            },
            { revision: 6, change: { kind: 'delete', projectItemId: 'b' } },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 6,
      upsertedCount: 3,
      deletedCount: 1,
    });
    await expect(
      localStore.projectItemRepository.listByProject('p'),
    ).resolves.toEqual([updatedA]);
  });

  it('applies ordered changes, stores raw values, and saves the latest cursor', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 4,
          entries: [
            { revision: 3, change: { kind: 'upsert', projectItem: item('a') } },
            { revision: 4, change: { kind: 'delete', projectItemId: 'a' } },
          ],
        },
      ],
    });
    expect(await projectItemApplyPatch(deps(localStore, gateway))('p')).toEqual(
      { kind: 'applied', revision: 4, upsertedCount: 1, deletedCount: 1 },
    );
    expect(await localStore.projectItemRepository.listByProject('p')).toEqual(
      [],
    );
    expect(await localStore.syncCursorRepository.load('p')).toEqual({
      pjcode: 'p',
      revision: 4,
      lastFullSyncAt: null,
    });
  });
  it('applies one patch through the sync patch repository', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectItemRepository.replaceAll('p', [item('old')]);
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 4,
          entries: [
            {
              revision: 3,
              change: { kind: 'upsert', projectItem: item('new') },
            },
            { revision: 4, change: { kind: 'delete', projectItemId: 'old' } },
          ],
        },
      ],
    });
    const originalApplySyncPatch =
      localStore.syncPatchRepository.applySyncPatch;
    let applySyncPatchCallCount = 0;
    localStore.syncPatchRepository.applySyncPatch = async (...args) => {
      applySyncPatchCallCount += 1;
      return originalApplySyncPatch(...args);
    };

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 4,
      upsertedCount: 1,
      deletedCount: 1,
    });
    expect(await localStore.projectItemRepository.listByProject('p')).toEqual([
      item('new'),
    ]);
    expect(await localStore.syncCursorRepository.load('p')).toEqual({
      pjcode: 'p',
      revision: 4,
      lastFullSyncAt: null,
    });
    expect(applySyncPatchCallCount).toBe(1);
  });
  it('stores the latest story change and removes a story deleted later in the patch', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 6,
          entries: [
            {
              revision: 3,
              change: { kind: 'upsertStory', story: story('story-a', 'old') },
            },
            {
              revision: 4,
              change: {
                kind: 'upsertStory',
                story: story('story-a', 'latest'),
              },
            },
            {
              revision: 5,
              change: { kind: 'upsertStory', story: story('story-b') },
            },
            {
              revision: 6,
              change: { kind: 'deleteStory', storyOptionId: 'story-b' },
            },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 6,
      upsertedCount: 0,
      deletedCount: 0,
    });
    await expect(
      localStore.storyRepository.listByProject('p'),
    ).resolves.toEqual([story('story-a', 'latest')]);
  });
  it('applies item and story changes together and advances the cursor', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 8,
          entries: [
            { revision: 7, change: { kind: 'upsert', projectItem: item('x') } },
            {
              revision: 8,
              change: { kind: 'upsertStory', story: story('story-a') },
            },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 8,
      upsertedCount: 1,
      deletedCount: 0,
    });
    await expect(
      localStore.projectItemRepository.listByProject('p'),
    ).resolves.toEqual([item('x')]);
    await expect(
      localStore.storyRepository.listByProject('p'),
    ).resolves.toEqual([story('story-a')]);
    await expect(localStore.syncCursorRepository.load('p')).resolves.toEqual({
      pjcode: 'p',
      revision: 8,
      lastFullSyncAt: null,
    });
  });
  it.each([
    {
      name: 'upserts a story by storyOptionId',
      initialStories: [story('existing', 'old')],
      change: {
        kind: 'upsertStory' as const,
        story: story('existing', 'new'),
      },
      expectedStories: [story('existing', 'new')],
    },
    {
      name: 'deletes a story by storyOptionId',
      initialStories: [story('story-to-delete'), story('story-to-keep')],
      change: {
        kind: 'deleteStory' as const,
        storyOptionId: 'story-to-delete',
      },
      expectedStories: [story('story-to-keep')],
    },
  ])(
    '$name without changing project items',
    async ({ initialStories, change, expectedStories }) => {
      const localStore = createInMemoryLocalStore();
      const initialItem = item('item-unchanged');
      await localStore.storyRepository.replaceAll('p', initialStories);
      await localStore.projectItemRepository.replaceAll('p', [initialItem]);
      const gateway = createInMemoryServerGateway({
        changes: [
          {
            kind: 'changes',
            latestRevision: 9,
            entries: [{ revision: 9, change }],
          },
        ],
      });

      await expect(
        projectItemApplyPatch(deps(localStore, gateway))('p'),
      ).resolves.toEqual({
        kind: 'applied',
        revision: 9,
        upsertedCount: 0,
        deletedCount: 0,
      });
      await expect(
        localStore.storyRepository.listByProject('p'),
      ).resolves.toEqual(expectedStories);
      await expect(
        localStore.projectItemRepository.listByProject('p'),
      ).resolves.toEqual([initialItem]);
      await expect(localStore.syncCursorRepository.load('p')).resolves.toEqual({
        pjcode: 'p',
        revision: 9,
        lastFullSyncAt: null,
      });
    },
  );
  it('applies item and story changes for different ids independently', async () => {
    const localStore = createInMemoryLocalStore();
    const initialStory = story('story-keep');
    const initialItem = item('item-delete');
    await localStore.storyRepository.replaceAll('p', [initialStory]);
    await localStore.projectItemRepository.replaceAll('p', [initialItem]);
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 10,
          entries: [
            {
              revision: 9,
              change: {
                kind: 'delete',
                projectItemId: initialItem.projectItemId,
              },
            },
            {
              revision: 10,
              change: {
                kind: 'upsertStory',
                story: story('story-new', 'new values'),
              },
            },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 10,
      upsertedCount: 0,
      deletedCount: 1,
    });
    await expect(
      localStore.projectItemRepository.listByProject('p'),
    ).resolves.toEqual([]);
    await expect(
      localStore.storyRepository.listByProject('p'),
    ).resolves.toEqual([initialStory, story('story-new', 'new values')]);
    await expect(localStore.syncCursorRepository.load('p')).resolves.toEqual({
      pjcode: 'p',
      revision: 10,
      lastFullSyncAt: null,
    });
  });
  it('keeps stories and cursor unchanged when a mixed patch contains a malformed item', async () => {
    const localStore = createInMemoryLocalStore();
    const previousCursor = {
      pjcode: 'p',
      revision: 2,
      lastFullSyncAt: null,
    } as const;
    await localStore.storyRepository.replaceAll('p', [story('existing')]);
    await localStore.syncCursorRepository.save(previousCursor);
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 3,
          entries: [
            {
              revision: 3,
              change: {
                kind: 'upsert',
                projectItem: {
                  ...item('invalid'),
                  updatedAt: new Date('invalid'),
                },
              },
            },
            {
              revision: 3,
              change: { kind: 'upsertStory', story: story('new') },
            },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).rejects.toThrow();
    await expect(
      localStore.storyRepository.listByProject('p'),
    ).resolves.toEqual([story('existing')]);
    await expect(localStore.syncCursorRepository.load('p')).resolves.toEqual(
      previousCursor,
    );
  });
  it('keeps pending device values on top of upserted server items', async () => {
    const localStore = createInMemoryLocalStore();
    const serverItem = {
      ...item('x'),
      title: 'server x',
      status: 'A',
      number: 7,
    };
    const unchangedServerItem = {
      ...item('y'),
      title: 'server y',
      status: 'C',
    };
    await localStore.pendingOperationRepository.save('p', {
      operationId: 'operation-x',
      kind: 'Status',
      projectItemId: 'x',
      value: { statusName: 'B', commentBody: null },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date('2026-12-24T00:00:01Z'),
    });
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 4,
          entries: [
            {
              revision: 3,
              change: { kind: 'upsert', projectItem: serverItem },
            },
            {
              revision: 4,
              change: { kind: 'upsert', projectItem: unchangedServerItem },
            },
          ],
        },
      ],
    });

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).resolves.toEqual({
      kind: 'applied',
      revision: 4,
      upsertedCount: 2,
      deletedCount: 0,
    });
    await expect(
      localStore.projectItemRepository.listByProject('p'),
    ).resolves.toEqual([{ ...serverItem, status: 'B' }, unchangedServerItem]);
  });
  it('keeps the previous cursor when applying a patch fails', async () => {
    const localStore = createInMemoryLocalStore();
    const previousCursor = {
      pjcode: 'p',
      revision: 2,
      lastFullSyncAt: null,
    } as const;
    await localStore.syncCursorRepository.save(previousCursor);
    const gateway = createInMemoryServerGateway({
      changes: [
        {
          kind: 'changes',
          latestRevision: 3,
          entries: [
            {
              revision: 3,
              change: { kind: 'upsert', projectItem: item('new') },
            },
          ],
        },
      ],
    });
    const applyError = new Error('apply failed');
    localStore.syncPatchRepository.applySyncPatch = async () => {
      throw applyError;
    };

    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).rejects.toBe(applyError);
    await expect(localStore.syncCursorRepository.load('p')).resolves.toEqual(
      previousCursor,
    );
  });
  it('returns upToDate with the server revision and saves nothing', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      changes: [{ kind: 'upToDate', latestRevision: 5 }],
    });
    expect(await projectItemApplyPatch(deps(localStore, gateway))('p')).toEqual(
      { kind: 'upToDate', revision: 5 },
    );
    expect(await localStore.syncCursorRepository.load('p')).toBeUndefined();
  });
  it.each([
    { kind: 'unknownProject' as const },
    { kind: 'invalidCursorRevision' as const },
  ])('returns $kind without saving state', async ({ kind }) => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({ changes: [{ kind }] });
    expect(await projectItemApplyPatch(deps(localStore, gateway))('p')).toEqual(
      { kind },
    );
    expect(await localStore.projectItemRepository.listByProject('p')).toEqual(
      [],
    );
    expect(await localStore.syncCursorRepository.load('p')).toBeUndefined();
  });
  it('forces full sync for each fullResyncRequired reason and returns its result', async () => {
    const reasons = [
      'cursorOlderThanRetainedRange',
      'cursorAheadOfLatestRevision',
    ] as const;
    for (const reason of reasons) {
      const localStore = createInMemoryLocalStore();
      const gateway = createInMemoryServerGateway({
        changes: [{ kind: 'fullResyncRequired', latestRevision: 2, reason }],
      });
      const fullSync = async (
        input: SyncCursorFullSyncInput,
      ): Promise<SyncCursorFullSyncResult> => {
        expect(input).toEqual({ pjcode: 'p', trigger: 'forced' });
        return { kind: 'synced' as const, revision: 2, projectItemCount: 1 };
      };
      expect(
        await projectItemApplyPatch(deps(localStore, gateway, fullSync))('p'),
      ).toEqual({
        kind: 'fullSyncRun',
        reason,
        fullSync: { kind: 'synced', revision: 2, projectItemCount: 1 },
      });
    }
  });
  it('propagates a server gateway error', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      changes: [
        () => {
          throw new Error('network');
        },
      ],
    });
    await expect(
      projectItemApplyPatch(deps(localStore, gateway))('p'),
    ).rejects.toThrow('network');
  });
});
