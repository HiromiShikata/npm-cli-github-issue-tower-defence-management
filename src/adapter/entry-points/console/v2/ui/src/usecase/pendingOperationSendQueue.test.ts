import { describe, expect, it } from 'vitest';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { createInMemoryServerGateway } from './inMemoryServerGateway';
import { pendingOperationSendQueue } from './pendingOperationSendQueue';

const operation = (
  operationId: string,
  state: 'Queued' | 'Sending' | 'Rejected' = 'Queued',
) => ({
  operationId,
  kind: 'SetStatus' as const,
  projectItemId: 'item-1',
  change: { field: 'status' as const, status: operationId },
  state,
  attemptCount: 0,
  rejectionReason: state === 'Rejected' ? 'old reason' : null,
  createdAt: new Date(`2026-12-24T00:00:0${operationId === 'a' ? '1' : '2'}Z`),
});
describe('pendingOperationSendQueue', () => {
  it('resends interrupted Sending before queued operations and records gateway calls in order', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('a', 'Sending'),
    );
    await localStore.pendingOperationRepository.save('p', operation('b'));
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'applied' }, { kind: 'rejected', reason: 'bad' }],
    });
    const result = await pendingOperationSendQueue({
      localStore,
      serverGateway: gateway,
    })('p');
    expect(result).toEqual({
      kind: 'sent',
      appliedOperationIds: ['a'],
      rejectedOperationIds: ['b'],
      unreachedOperationId: null,
    });
    expect(
      gateway.calls.submitOperation.map(([, sent]) => sent.operationId),
    ).toEqual(['a', 'b']);
    expect(
      await localStore.pendingOperationRepository.find('p', 'a'),
    ).toBeUndefined();
    expect(
      await localStore.pendingOperationRepository.find('p', 'b'),
    ).toMatchObject({ state: 'Rejected', rejectionReason: 'bad' });
  });
  it('stops at notReached and leaves the current and later operations queued', async () => {
    const localStore = createInMemoryLocalStore();
    for (const id of ['a', 'b'])
      await localStore.pendingOperationRepository.save('p', operation(id));
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'notReached' }],
    });
    const result = await pendingOperationSendQueue({
      localStore,
      serverGateway: gateway,
    })('p');
    expect(result).toEqual({
      kind: 'sent',
      appliedOperationIds: [],
      rejectedOperationIds: [],
      unreachedOperationId: 'a',
    });
    expect(
      gateway.calls.submitOperation.map(([, sent]) => sent.operationId),
    ).toEqual(['a']);
    expect(
      (await localStore.pendingOperationRepository.find('p', 'a'))?.state,
    ).toBe('Queued');
    expect(
      (await localStore.pendingOperationRepository.find('p', 'b'))?.state,
    ).toBe('Queued');
  });
  it('returns a rejected operation to Queued and rethrows a gateway error', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', operation('a'));
    const gateway = createInMemoryServerGateway({
      submissions: [
        () => {
          throw new Error('offline');
        },
      ],
    });
    await expect(
      pendingOperationSendQueue({ localStore, serverGateway: gateway })('p'),
    ).rejects.toThrow('offline');
    expect(
      await localStore.pendingOperationRepository.find('p', 'a'),
    ).toMatchObject({ state: 'Queued' });
  });
  it('skips Rejected operations without submitting them', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('r', 'Rejected'),
    );
    const gateway = createInMemoryServerGateway();
    expect(
      await pendingOperationSendQueue({ localStore, serverGateway: gateway })(
        'p',
      ),
    ).toEqual({
      kind: 'sent',
      appliedOperationIds: [],
      rejectedOperationIds: [],
      unreachedOperationId: null,
    });
    expect(gateway.calls.submitOperation).toEqual([]);
    expect(
      await localStore.pendingOperationRepository.find('p', 'r'),
    ).toMatchObject({ state: 'Rejected', rejectionReason: 'old reason' });
  });
  it('throws an invariant error when Send is refused for an invalid operation state', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', {
      ...operation('a'),
      state: 'Invalid' as never,
    });
    const gateway = createInMemoryServerGateway({ submissions: [] });
    await expect(
      pendingOperationSendQueue({ localStore, serverGateway: gateway })('p'),
    ).rejects.toThrow();
    expect(gateway.calls.submitOperation).toEqual([]);
  });
});
