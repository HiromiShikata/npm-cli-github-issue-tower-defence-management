import { describe, expect, it } from 'vitest';
import type { Clock } from './adapter-interface/clock';
import type { LocalPendingOperationRepository } from './adapter-interface/localPendingOperationRepository';
import { projectPreparationLimitUpdate } from './projectPreparationLimitUpdate';

const now = new Date('2026-12-25T01:02:03.000Z');

const createRepository = (): LocalPendingOperationRepository & {
  saved: Array<{
    pjcode: string;
    operation: Parameters<LocalPendingOperationRepository['save']>[1];
  }>;
} => {
  const saved: Array<{
    pjcode: string;
    operation: Parameters<LocalPendingOperationRepository['save']>[1];
  }> = [];
  return {
    saved,
    listByProject: async () => [],
    find: async () => undefined,
    save: async (pjcode, operation) => {
      saved.push({ pjcode, operation });
    },
    delete: async () => undefined,
    claimQueued: async () => false,
    deleteIfQueued: async () => ({ kind: 'notFound' }),
  };
};

describe('projectPreparationLimitUpdate', () => {
  it('creates an operation with a null rejection time and queued state', async () => {
    const repository = createRepository();
    const clock: Clock = { now: () => now };

    await projectPreparationLimitUpdate({
      pendingOperationRepository: repository,
      clock,
    })([
      {
        operationId: 'operation-a',
        pjcode: 'project-a',
        maximumPreparingIssuesCount: 7,
      },
    ]);

    expect(repository.saved[0]?.operation).toMatchObject({
      rejectedAt: null,
      state: 'Queued',
    });
  });

  it('saves one queued project operation per requested project', async () => {
    const repository = createRepository();
    const clock: Clock = { now: () => now };

    await projectPreparationLimitUpdate({
      pendingOperationRepository: repository,
      clock,
    })([
      {
        operationId: 'operation-a',
        pjcode: 'project-a',
        maximumPreparingIssuesCount: 7,
      },
      {
        operationId: 'operation-b',
        pjcode: 'project-b',
        maximumPreparingIssuesCount: 0,
      },
    ]);

    expect(repository.saved).toEqual([
      {
        pjcode: 'project-a',
        operation: {
          operationId: 'operation-a',
          kind: 'ProjectMaximumPreparingIssues',
          projectItemId: null,
          value: { maximumPreparingIssuesCount: 7 },
          state: 'Queued',
          attemptCount: 0,
          rejectedAt: null,
          rejectionReason: null,
          createdAt: now,
        },
      },
      {
        pjcode: 'project-b',
        operation: {
          operationId: 'operation-b',
          kind: 'ProjectMaximumPreparingIssues',
          projectItemId: null,
          value: { maximumPreparingIssuesCount: 0 },
          state: 'Queued',
          attemptCount: 0,
          rejectedAt: null,
          rejectionReason: null,
          createdAt: now,
        },
      },
    ]);
  });

  it('does not require cached projects or write a screen snapshot', async () => {
    const repository = createRepository();
    const clock: Clock = { now: () => now };

    await expect(
      projectPreparationLimitUpdate({
        pendingOperationRepository: repository,
        clock,
      })([]),
    ).resolves.toBeUndefined();
    expect(repository.saved).toEqual([]);
  });

  it('propagates a failing pending operation save', async () => {
    const failure = new Error('save failed');
    const repository: LocalPendingOperationRepository = {
      listByProject: async () => [],
      find: async () => undefined,
      save: async () => {
        throw failure;
      },
      delete: async () => undefined,
      claimQueued: async () => false,
      deleteIfQueued: async () => ({ kind: 'notFound' }),
    };

    await expect(
      projectPreparationLimitUpdate({
        pendingOperationRepository: repository,
        clock: { now: () => now },
      })([
        {
          operationId: 'operation-a',
          pjcode: 'project-a',
          maximumPreparingIssuesCount: 7,
        },
      ]),
    ).rejects.toBe(failure);
  });
});
