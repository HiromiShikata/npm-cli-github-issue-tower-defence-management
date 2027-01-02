import { describe, expect, it } from 'vitest';
import type { PendingOperationValueOperation } from './adapter-interface/localPendingOperationRepository';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { createInMemoryServerGateway } from './inMemoryServerGateway';
import { pendingOperationSendQueue } from './pendingOperationSendQueue';
import { pendingOperationWithdraw } from './pendingOperationWithdraw';

const deferred = (): {
  promise: Promise<void>;
  resolve: () => void;
} => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const operation: PendingOperationValueOperation = {
  operationId: 'operation-1',
  kind: 'Status',
  projectItemId: 'item-1',
  value: { statusName: 'new', commentBody: null },
  state: 'Queued',
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
};

describe('pendingOperationWithdraw and pendingOperationSendQueue', () => {
  it('does not send an operation withdrawn after the send queue reads it', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', operation);
    const listRead = deferred();
    const allowQueueToProceed = deferred();
    const listByProject = localStore.pendingOperationRepository.listByProject;
    localStore.pendingOperationRepository.listByProject = async (pjcode) => {
      const operations = await listByProject(pjcode);
      listRead.resolve();
      await allowQueueToProceed.promise;
      return operations;
    };
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'applied' }],
    });
    const sendPromise = pendingOperationSendQueue({
      localStore,
      serverGateway: gateway,
      clock: { now: () => new Date('2026-12-24T01:02:03.456Z') },
    })('p');

    await listRead.promise;
    await expect(
      pendingOperationWithdraw({ localStore })({
        pjcode: 'p',
        operationId: operation.operationId,
      }),
    ).resolves.toEqual({ kind: 'withdrawn' });
    allowQueueToProceed.resolve();
    await sendPromise;

    expect(gateway.calls.submitOperation).toEqual([]);
    expect(
      await localStore.pendingOperationRepository.find(
        'p',
        operation.operationId,
      ),
    ).toBeUndefined();
  });
});
