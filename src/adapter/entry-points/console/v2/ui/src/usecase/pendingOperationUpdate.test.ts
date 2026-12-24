import { describe, expect, it } from 'vitest';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { pendingOperationUpdate } from './pendingOperationUpdate';

const project = {
  pjcode: 'p',
  name: 'P',
  githubProjectUrl: 'u',
};

const operation = (state: 'Rejected' | 'Queued' | 'Sending') => ({
  operationId: 'operation-1',
  kind: 'SetStatus' as const,
  projectItemId: 'item-1',
  change: { field: 'status' as const, status: 'new' },
  state,
  attemptCount: 2,
  rejectionReason: 'bad',
  createdAt: new Date('2026-12-24T00:00:00Z'),
});

const frozen = {
  snapshot: {
    screenUrl: '/p',
    revision: 1,
    pinnedAt: new Date('2026-12-24T00:00:00Z'),
  },
  project: { pjcode: 'p', name: 'P', githubProjectUrl: 'u' },
  stories: [],
  items: [],
  rejectedOperationCount: 0,
};

describe('pendingOperationUpdate', () => {
  it('resends Rejected and redraws its screen with the new count', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('Rejected'),
    );
    await localStore.projectRepository.save(project);
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 1,
      lastFullSyncAt: null,
    });
    await localStore.screenSnapshotRepository.save({
      ...frozen,
      rejectedOperationCount: 1,
    });
    expect(
      await pendingOperationUpdate({ localStore, clock })({
        pjcode: 'p',
        operationId: 'operation-1',
        screenUrl: '/p',
      }),
    ).toEqual({ kind: 'resent' });
    expect(
      await localStore.pendingOperationRepository.find('p', 'operation-1'),
    ).toMatchObject({
      state: 'Queued',
      rejectionReason: null,
      attemptCount: 2,
    });
    expect(await localStore.screenSnapshotRepository.load('/p')).toEqual(
      frozen,
    );
    expect(
      (await localStore.screenSnapshotRepository.load('/p'))
        ?.rejectedOperationCount,
    ).toBe(0);
  });

  it('returns notFound without saving a screen', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.screenSnapshotRepository.save(frozen);
    expect(
      await pendingOperationUpdate({
        localStore,
        clock: createInMemoryClock(),
      })({
        pjcode: 'p',
        operationId: 'missing',
        screenUrl: '/p',
      }),
    ).toEqual({ kind: 'notFound', operationId: 'missing' });
    expect(await localStore.screenSnapshotRepository.load('/p')).toEqual(
      frozen,
    );
  });

  it('returns projectNotCached without writing the operation or screen', async () => {
    const localStore = createInMemoryLocalStore();
    const original = operation('Rejected');
    await localStore.pendingOperationRepository.save('p', original);

    const result = await pendingOperationUpdate({
      localStore,
      clock: createInMemoryClock(),
    })({
      pjcode: 'p',
      operationId: 'operation-1',
      screenUrl: '/p',
    });

    expect(result).toEqual({ kind: 'projectNotCached', pjcode: 'p' });
    expect(
      await localStore.pendingOperationRepository.find('p', 'operation-1'),
    ).toEqual(original);
    expect(
      await localStore.screenSnapshotRepository.load('/p'),
    ).toBeUndefined();
  });

  it.each(['Queued', 'Sending'] as const)(
    'returns refused from %s without saving a screen',
    async (state) => {
      const localStore = createInMemoryLocalStore();
      await localStore.pendingOperationRepository.save('p', operation(state));
      await localStore.screenSnapshotRepository.save(frozen);
      expect(
        await pendingOperationUpdate({
          localStore,
          clock: createInMemoryClock(),
        })({
          pjcode: 'p',
          operationId: 'operation-1',
          screenUrl: '/p',
        }),
      ).toEqual({ kind: 'refused', from: state });
      expect(
        await localStore.pendingOperationRepository.find('p', 'operation-1'),
      ).toMatchObject({ state });
      expect(await localStore.screenSnapshotRepository.load('/p')).toEqual(
        frozen,
      );
    },
  );

  it('propagates a repository save error', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('Rejected'),
    );
    await localStore.projectRepository.save(project);
    localStore.pendingOperationRepository.save = async () => {
      throw new Error('save failed');
    };
    await expect(
      pendingOperationUpdate({ localStore, clock: createInMemoryClock() })({
        pjcode: 'p',
        operationId: 'operation-1',
        screenUrl: '/p',
      }),
    ).rejects.toThrow('save failed');
  });
});
