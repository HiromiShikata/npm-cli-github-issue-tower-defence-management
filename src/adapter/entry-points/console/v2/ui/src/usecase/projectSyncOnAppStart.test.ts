import { describe, expect, it } from 'vitest';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { createInMemoryServerGateway } from './inMemoryServerGateway';
import { projectSyncOnAppStart } from './projectSyncOnAppStart';

describe('projectSyncOnAppStart', () => {
  it('flushes a queued project preparation limit while the app is online', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('acme', {
      operationId: 'limit-operation',
      kind: 'ProjectMaximumPreparingIssues',
      projectItemId: null,
      value: { maximumPreparingIssuesCount: 8 },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date('2026-12-25T00:00:00Z'),
    });
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'applied' }],
    });

    await projectSyncOnAppStart({
      localStore,
      serverGateway: gateway,
      clock: { now: () => new Date('2026-12-26T00:00:00Z') },
      isOnline: () => true,
    })('acme');

    expect(gateway.calls.submitOperation).toEqual([
      [
        'acme',
        expect.objectContaining({
          value: {
            kind: 'ProjectMaximumPreparingIssues',
            maximumPreparingIssuesCount: 8,
          },
        }),
      ],
    ]);
    await expect(
      localStore.pendingOperationRepository.find('acme', 'limit-operation'),
    ).resolves.toBeUndefined();
  });

  it('keeps the queued limit while offline and sends it on a later sync once online', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('acme', {
      operationId: 'limit-operation',
      kind: 'ProjectMaximumPreparingIssues',
      projectItemId: null,
      value: { maximumPreparingIssuesCount: 3 },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date('2026-12-25T00:00:00Z'),
    });
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'applied' }],
    });
    let online = false;
    const sync = projectSyncOnAppStart({
      localStore,
      serverGateway: gateway,
      clock: { now: () => new Date('2026-12-26T00:00:00Z') },
      isOnline: () => online,
    });

    await sync('acme');
    expect(gateway.calls.submitOperation).toEqual([]);
    await expect(
      localStore.pendingOperationRepository.find('acme', 'limit-operation'),
    ).resolves.toMatchObject({ state: 'Queued' });

    online = true;
    await sync('acme');
    expect(gateway.calls.submitOperation).toHaveLength(1);
    await expect(
      localStore.pendingOperationRepository.find('acme', 'limit-operation'),
    ).resolves.toBeUndefined();
  });
});
