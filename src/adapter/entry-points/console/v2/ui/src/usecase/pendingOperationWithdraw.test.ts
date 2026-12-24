import { describe, expect, it } from 'vitest';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { pendingOperationWithdraw } from './pendingOperationWithdraw';

const operation = (state: 'Rejected' | 'Queued' | 'Sending') => ({
  operationId: 'operation-1',
  kind: 'SetStatus' as const,
  projectItemId: 'item-1',
  change: { field: 'status' as const, status: 'new' },
  state,
  attemptCount: 1,
  rejectionReason: 'bad',
  createdAt: new Date('2026-12-24T00:00:00Z'),
});

describe('pendingOperationWithdraw', () => {
  it('withdraws Queued and deletes the operation', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', operation('Queued'));
    expect(
      await pendingOperationWithdraw({ localStore })({
        pjcode: 'p',
        operationId: 'operation-1',
      }),
    ).toEqual({ kind: 'withdrawn' });
    expect(
      await localStore.pendingOperationRepository.find('p', 'operation-1'),
    ).toBeUndefined();
  });
  it('returns notFound for a missing operation', async () => {
    const localStore = createInMemoryLocalStore();
    expect(
      await pendingOperationWithdraw({ localStore })({
        pjcode: 'p',
        operationId: 'missing',
      }),
    ).toEqual({ kind: 'notFound', operationId: 'missing' });
  });
  it.each(['Sending', 'Rejected'] as const)(
    'returns refused from %s and keeps the operation',
    async (state) => {
      const localStore = createInMemoryLocalStore();
      await localStore.pendingOperationRepository.save('p', operation(state));
      expect(
        await pendingOperationWithdraw({ localStore })({
          pjcode: 'p',
          operationId: 'operation-1',
        }),
      ).toEqual({ kind: 'refused', from: state });
      expect(
        await localStore.pendingOperationRepository.find('p', 'operation-1'),
      ).toMatchObject({ state });
    },
  );
  it('propagates a repository delete error', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', operation('Queued'));
    localStore.pendingOperationRepository.delete = async () => {
      throw new Error('delete failed');
    };
    await expect(
      pendingOperationWithdraw({ localStore })({
        pjcode: 'p',
        operationId: 'operation-1',
      }),
    ).rejects.toThrow('delete failed');
  });
});
