import { describe, expect, it } from 'vitest';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { createInMemoryServerGateway } from './inMemoryServerGateway';
import { syncCursorFullSync } from './syncCursorFullSync';

const snapshot = {
  kind: 'snapshot' as const,
  latestRevision: 9,
  project: { pjcode: 'p', name: 'P', githubProjectUrl: 'u' },
  stories: [],
  projectItems: [],
};
describe('syncCursorFullSync', () => {
  it.each([
    { elapsed: 3_600_000, expected: 'synced' },
    { elapsed: 3_599_999, expected: 'skipped' },
    { elapsed: null, expected: 'synced' },
  ])(
    'evaluates due boundary with elapsed $elapsed',
    async ({ elapsed, expected }) => {
      const localStore = createInMemoryLocalStore();
      const clock = createInMemoryClock(new Date('2026-12-24T02:00:00Z'));
      if (elapsed !== null)
        await localStore.syncCursorRepository.save({
          pjcode: 'p',
          revision: 1,
          lastFullSyncAt: new Date(clock.now().getTime() - elapsed),
        });
      const gateway = createInMemoryServerGateway({ snapshots: [snapshot] });
      const result = await syncCursorFullSync({
        localStore,
        serverGateway: gateway,
        clock,
      })({ pjcode: 'p', trigger: 'whenDue' });
      expect(result.kind).toBe(expected);
      expect(gateway.calls.readFullSnapshot).toEqual(
        expected === 'synced' ? [['p']] : [],
      );
    },
  );
  it('saves project, stories, raw items, and cursor from a snapshot', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    const gateway = createInMemoryServerGateway({ snapshots: [snapshot] });
    expect(
      await syncCursorFullSync({ localStore, serverGateway: gateway, clock })({
        pjcode: 'p',
        trigger: 'forced',
      }),
    ).toEqual({ kind: 'synced', revision: 9, projectItemCount: 0 });
    expect(await localStore.projectRepository.load('p')).toEqual(
      snapshot.project,
    );
    expect(await localStore.storyRepository.listByProject('p')).toEqual(
      snapshot.stories,
    );
    expect(await localStore.projectItemRepository.listByProject('p')).toEqual(
      snapshot.projectItems,
    );
    expect(await localStore.syncCursorRepository.load('p')).toEqual({
      pjcode: 'p',
      revision: 9,
      lastFullSyncAt: clock.now(),
    });
  });
  it('overlays queued pending operations on the server snapshot', async () => {
    const localStore = createInMemoryLocalStore();
    const serverItem = {
      projectItemId: 'item-x',
      kind: 'Issue' as const,
      number: 7,
      title: 'X',
      status: 'A',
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
    };
    await localStore.pendingOperationRepository.save('p', {
      operationId: 'operation-x',
      kind: 'Status',
      projectItemId: 'item-x',
      value: { statusName: 'B', commentBody: null },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date('2026-12-24T00:00:01Z'),
    });
    const gateway = createInMemoryServerGateway({
      snapshots: [
        {
          ...snapshot,
          projectItems: [serverItem],
        },
      ],
    });
    await syncCursorFullSync({
      localStore,
      serverGateway: gateway,
      clock: createInMemoryClock(),
    })({ pjcode: 'p', trigger: 'forced' });
    await expect(
      localStore.projectItemRepository.listByProject('p'),
    ).resolves.toEqual([{ ...serverItem, status: 'B' }]);
  });
  it('returns unknownProject without saving state', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      snapshots: [{ kind: 'unknownProject' }],
    });
    expect(
      await syncCursorFullSync({
        localStore,
        serverGateway: gateway,
        clock: createInMemoryClock(),
      })({ pjcode: 'p', trigger: 'forced' }),
    ).toEqual({ kind: 'unknownProject' });
    expect(await localStore.projectRepository.load('p')).toBeUndefined();
  });
  it('propagates a gateway error', async () => {
    const localStore = createInMemoryLocalStore();
    const gateway = createInMemoryServerGateway({
      snapshots: [
        () => {
          throw new Error('boom');
        },
      ],
    });
    await expect(
      syncCursorFullSync({
        localStore,
        serverGateway: gateway,
        clock: createInMemoryClock(),
      })({ pjcode: 'p', trigger: 'forced' }),
    ).rejects.toThrow('boom');
  });
});
