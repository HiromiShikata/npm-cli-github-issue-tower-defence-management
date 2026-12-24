import { describe, expect, it } from 'vitest';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { pendingOperationRejectedCountRead } from './pendingOperationRejectedCountRead';

const operation = (operationId: string, state: 'Rejected' | 'Queued') => ({
  operationId,
  kind: 'SetStatus' as const,
  projectItemId: 'item-1',
  change: { field: 'status' as const, status: operationId },
  state,
  attemptCount: 0,
  rejectionReason: state === 'Rejected' ? 'bad' : null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
});
describe('pendingOperationRejectedCountRead', () => {
  it('counts Rejected operations and excludes Queued operations', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('rejected-1', 'Rejected'),
    );
    await localStore.pendingOperationRepository.save(
      'p',
      operation('rejected-2', 'Rejected'),
    );
    await localStore.pendingOperationRepository.save(
      'p',
      operation('queued', 'Queued'),
    );
    expect(await pendingOperationRejectedCountRead({ localStore })('p')).toBe(
      2,
    );
  });
});
