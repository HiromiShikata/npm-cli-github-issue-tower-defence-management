import { describe, expect, it } from 'vitest';
import { createHttpServerGateway } from '../adapter/repository/httpServerGateway';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { createInMemoryServerGateway } from './inMemoryServerGateway';
import { projectSyncRun } from './projectSyncRun';

const operation = {
  operationId: 'operation-a',
  kind: 'Status' as const,
  projectItemId: 'item-a',
  value: { statusName: 'B', commentBody: null },
  state: 'Queued' as const,
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:01Z'),
};

const snapshot = {
  kind: 'snapshot' as const,
  latestRevision: 4,
  project: { pjcode: 'p', name: 'P', githubProjectUrl: 'u' },
  stories: [],
  projectItems: [],
};

describe('projectSyncRun', () => {
  it('keeps the created task notice when the background sync sends a queued create', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock(new Date('2026-12-24T04:00:00Z'));
    await localStore.pendingOperationRepository.save('p', {
      ...operation,
      operationId: 'operation-create',
      kind: 'CreateTaskStatus' as const,
      projectItemId: 'item-a',
      value: { nameWithOwner: 'owner/repository', title: 'Offline task' },
    } as never);
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: new Date('2026-12-24T01:00:00Z'),
    });
    const createdIssueUrl = 'https://github.com/owner/repository/issues/5';
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'applied', createdIssueUrl }],
      changes: [{ kind: 'upToDate', latestRevision: 3 }],
      snapshots: [snapshot],
    });
    await projectSyncRun({
      localStore,
      serverGateway: gateway,
      clock,
    })('p');
    await expect(
      localStore.createdTaskNoticeRepository.listByProjectItem('p', 'item-a'),
    ).resolves.toEqual([{ projectItemId: 'item-a', createdIssueUrl }]);
  });

  it('runs the send queue, patch, and full sync in order', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock(new Date('2026-12-24T04:00:00Z'));
    await localStore.pendingOperationRepository.save('p', operation);
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: new Date('2026-12-24T01:00:00Z'),
    });
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'notReached' }],
      changes: [{ kind: 'upToDate', latestRevision: 3 }],
      snapshots: [snapshot],
    });
    const result = await projectSyncRun({
      localStore,
      serverGateway: gateway,
      clock,
    })('p');
    expect(result.sendQueue).toEqual({
      kind: 'sent',
      appliedOperationIds: [],
      rejectedOperationIds: [],
      unreachedOperationId: 'operation-a',
    });
    expect(result.patch).toEqual({ kind: 'upToDate', revision: 3 });
    expect(result.fullSync).toEqual({
      kind: 'synced',
      revision: 4,
      projectItemCount: 0,
    });
    expect(gateway.calls.readFullSnapshot).toEqual([['p']]);
    await expect(
      localStore.pendingOperationRepository.find('p', 'operation-a'),
    ).resolves.toMatchObject({
      operationId: 'operation-a',
      projectItemId: operation.projectItemId,
      value: operation.value,
      state: 'Queued',
    });
  });

  it('stores the injected clock time for a rejected send', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock(new Date('2026-12-24T04:00:00Z'));
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: clock.now(),
    });
    await localStore.pendingOperationRepository.save('p', operation);
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'rejected', reason: 'cannot apply' }],
      changes: [{ kind: 'upToDate', latestRevision: 2 }],
    });

    await projectSyncRun({ localStore, serverGateway: gateway, clock })('p');

    await expect(
      localStore.pendingOperationRepository.find('p', operation.operationId),
    ).resolves.toMatchObject({
      state: 'Rejected',
      rejectionReason: 'cannot apply',
      rejectedAt: clock.now(),
    });
  });

  it.each([
    { elapsedMilliseconds: 3_599_999, readsSnapshot: false },
    { elapsedMilliseconds: 3_600_000, readsSnapshot: true },
    { elapsedMilliseconds: 10_800_000, readsSnapshot: true },
  ])(
    'runs full sync according to the due interval at elapsed $elapsedMilliseconds',
    async ({ elapsedMilliseconds, readsSnapshot }) => {
      const localStore = createInMemoryLocalStore();
      const clock = createInMemoryClock(new Date('2026-12-24T04:00:00Z'));
      await localStore.syncCursorRepository.save({
        pjcode: 'p',
        revision: 1,
        lastFullSyncAt: new Date(clock.now().getTime() - elapsedMilliseconds),
      });
      const gateway = createInMemoryServerGateway({
        changes: [{ kind: 'upToDate', latestRevision: 2 }],
        snapshots: readsSnapshot ? [snapshot] : [],
      });
      const result = await projectSyncRun({
        localStore,
        serverGateway: gateway,
        clock,
      })('p');
      expect(result.fullSync.kind).toBe(readsSnapshot ? 'synced' : 'skipped');
      expect(gateway.calls.readFullSnapshot).toEqual(
        readsSnapshot ? [['p']] : [],
      );
      if (readsSnapshot)
        await expect(
          localStore.syncCursorRepository.load('p'),
        ).resolves.toEqual({
          pjcode: 'p',
          revision: 4,
          lastFullSyncAt: clock.now(),
        });
    },
  );

  it('propagates a read changes failure', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: clock.now(),
    });
    const failure = new Error('changes unavailable');
    const gateway = createInMemoryServerGateway({
      changes: [
        () => {
          throw failure;
        },
      ],
    });
    await expect(
      projectSyncRun({ localStore, serverGateway: gateway, clock })('p'),
    ).rejects.toBe(failure);
  });

  it('applies the patch and runs due full sync before rethrowing a send failure', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock(new Date('2026-12-24T04:00:00Z'));
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: new Date('2026-12-24T00:00:00Z'),
    });
    await localStore.pendingOperationRepository.save('p', operation);
    const failure = new Error('send failed');
    const gateway = createInMemoryServerGateway({
      submissions: [
        () => {
          throw failure;
        },
      ],
      changes: [{ kind: 'upToDate', latestRevision: 2 }],
      snapshots: [snapshot],
    });

    await expect(
      projectSyncRun({ localStore, serverGateway: gateway, clock })('p'),
    ).rejects.toBe(failure);
    expect(gateway.calls.readChangesAfter).toEqual([['p', 1]]);
    expect(gateway.calls.readFullSnapshot).toEqual([['p']]);
  });

  it('keeps a 405 operation queued while patch and full reads continue through the HTTP gateway', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock(new Date('2026-12-24T04:00:00Z'));
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: new Date('2026-12-24T00:00:00Z'),
    });
    await localStore.pendingOperationRepository.save('p', operation);
    const gateway = createHttpServerGateway({
      baseUrl: 'https://console.test',
      fetch: async (input) => {
        const url = new URL(input.toString());
        if (url.pathname.endsWith('/operations'))
          return new Response('{}', { status: 405 });
        if (url.pathname.endsWith('/changes'))
          return new Response(
            JSON.stringify({ kind: 'upToDate', latestRevision: 2 }),
            { status: 200 },
          );
        return new Response(JSON.stringify(snapshot), { status: 200 });
      },
    });

    await expect(
      projectSyncRun({ localStore, serverGateway: gateway, clock })('p'),
    ).rejects.toThrow('405');
    expect(
      await localStore.pendingOperationRepository.find(
        'p',
        operation.operationId,
      ),
    ).toMatchObject({ state: 'Queued' });
    await expect(
      localStore.syncCursorRepository.load('p'),
    ).resolves.toMatchObject({
      revision: 4,
    });
  });

  it('throws an AggregateError when sending and patching both fail', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock(new Date('2026-12-24T04:00:00Z'));
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: clock.now(),
    });
    await localStore.pendingOperationRepository.save('p', operation);
    const sendFailure = new Error('send failed');
    const patchFailure = new Error('patch failed');
    const gateway = createInMemoryServerGateway({
      submissions: [
        () => {
          throw sendFailure;
        },
      ],
      changes: [
        () => {
          throw patchFailure;
        },
      ],
    });

    await expect(
      projectSyncRun({ localStore, serverGateway: gateway, clock })('p'),
    ).rejects.toEqual(new AggregateError([sendFailure, patchFailure]));
  });
});
