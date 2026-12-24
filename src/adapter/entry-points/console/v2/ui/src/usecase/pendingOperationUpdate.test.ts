import { describe, expect, it } from 'vitest';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { pendingOperationUpdate } from './pendingOperationUpdate';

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
describe('pendingOperationUpdate', () => {
  it('resends Rejected and clears its rejection reason without changing its screen state', async () => {
    const localStore = createInMemoryLocalStore();
    const frozen = {
      snapshot: {
        screenUrl: '/p',
        revision: 1,
        pinnedAt: new Date('2026-12-24T00:00:00Z'),
      },
      project: { pjcode: 'p', name: 'P', githubProjectUrl: 'u' },
      stories: [],
      items: [],
      rejectedOperationCount: 1,
    };
    await localStore.pendingOperationRepository.save(
      'p',
      operation('Rejected'),
    );
    await localStore.screenSnapshotRepository.save(frozen);
    expect(
      await pendingOperationUpdate({ localStore })({
        pjcode: 'p',
        operationId: 'operation-1',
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
  });
  it('returns notFound for a missing operation', async () => {
    const localStore = createInMemoryLocalStore();
    expect(
      await pendingOperationUpdate({ localStore })({
        pjcode: 'p',
        operationId: 'missing',
      }),
    ).toEqual({ kind: 'notFound', operationId: 'missing' });
  });
  it.each(['Queued', 'Sending'] as const)(
    'returns refused from %s for a non-Rejected operation',
    async (state) => {
      const localStore = createInMemoryLocalStore();
      await localStore.pendingOperationRepository.save('p', operation(state));
      expect(
        await pendingOperationUpdate({ localStore })({
          pjcode: 'p',
          operationId: 'operation-1',
        }),
      ).toEqual({ kind: 'refused', from: state });
      expect(
        await localStore.pendingOperationRepository.find('p', 'operation-1'),
      ).toMatchObject({ state });
    },
  );
  it('propagates a repository save error', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('Rejected'),
    );
    localStore.pendingOperationRepository.save = async () => {
      throw new Error('save failed');
    };
    await expect(
      pendingOperationUpdate({ localStore })({
        pjcode: 'p',
        operationId: 'operation-1',
      }),
    ).rejects.toThrow('save failed');
  });
});
