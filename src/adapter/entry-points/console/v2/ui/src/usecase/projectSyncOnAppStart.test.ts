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
      isOnline: true,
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
});
