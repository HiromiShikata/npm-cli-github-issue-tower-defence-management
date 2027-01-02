import { describe, expect, it } from 'vitest';
import type { ProjectPreparationLimitList } from '../domain/ProjectPreparationLimit';
import type {
  LocalPendingOperationRepository,
  PendingOperationValueOperation,
} from './adapter-interface/localPendingOperationRepository';
import type { LocalProjectPreparationLimitRepository } from './adapter-interface/localProjectPreparationLimitRepository';
import { projectPreparationLimitListRead } from './projectPreparationLimitListRead';

const cases: { heldList: ProjectPreparationLimitList | null }[] = [
  { heldList: null },
  {
    heldList: {
      projects: [{ pjcode: 'project-a', maximumPreparingIssuesCount: null }],
      syncedAt: new Date('2026-12-24T03:00:00Z'),
    },
  },
];

describe('projectPreparationLimitListRead', () => {
  it.each(cases)('returns the held list: $heldList', async ({ heldList }) => {
    const repository: LocalProjectPreparationLimitRepository = {
      load: async () => heldList,
      save: async () => undefined,
    };

    const pendingOperationRepository: LocalPendingOperationRepository = {
      listByProject: async () => [],
      find: async () => undefined,
      save: async () => undefined,
      delete: async () => undefined,
      claimQueued: async () => false,
      deleteIfQueued: async () => ({ kind: 'notFound' }),
    };

    await expect(
      projectPreparationLimitListRead({
        projectPreparationLimitRepository: repository,
        pendingOperationRepository,
      })(),
    ).resolves.toEqual(heldList);
  });

  it('overlays each cached project with its pending project operation', async () => {
    const heldList: ProjectPreparationLimitList = {
      projects: [
        {
          pjcode: 'project-a',
          repositoryNameWithOwner: 'owner/repository',
          maximumPreparingIssuesCount: 2,
        },
        { pjcode: 'project-b', maximumPreparingIssuesCount: null },
      ],
      syncedAt: new Date('2026-12-24T03:00:00Z'),
    };
    const operation: PendingOperationValueOperation = {
      operationId: 'operation-a',
      kind: 'ProjectMaximumPreparingIssues',
      projectItemId: null,
      value: { maximumPreparingIssuesCount: 7 },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date('2026-12-24T03:01:00Z'),
    };
    const projectCodes: string[] = [];

    await expect(
      projectPreparationLimitListRead({
        projectPreparationLimitRepository: {
          load: async () => heldList,
          save: async () => undefined,
        },
        pendingOperationRepository: {
          listByProject: async (pjcode) => {
            projectCodes.push(pjcode);
            return pjcode === 'project-a' ? [operation] : [];
          },
          find: async () => undefined,
          save: async () => undefined,
          delete: async () => undefined,
          claimQueued: async () => false,
          deleteIfQueued: async () => ({ kind: 'notFound' }),
        },
      })(),
    ).resolves.toEqual({
      projects: [
        {
          pjcode: 'project-a',
          repositoryNameWithOwner: 'owner/repository',
          maximumPreparingIssuesCount: 7,
        },
        { pjcode: 'project-b', maximumPreparingIssuesCount: null },
      ],
      syncedAt: heldList.syncedAt,
    });
    expect(projectCodes).toEqual(['project-a', 'project-b']);
  });

  it('propagates a pending operation repository failure', async () => {
    const failure = new Error('pending operation read failed');

    await expect(
      projectPreparationLimitListRead({
        projectPreparationLimitRepository: {
          load: async () => ({
            projects: [{ pjcode: 'project-a', maximumPreparingIssuesCount: 2 }],
            syncedAt: new Date('2026-12-24T03:00:00Z'),
          }),
          save: async () => undefined,
        },
        pendingOperationRepository: {
          listByProject: async () => {
            throw failure;
          },
          find: async () => undefined,
          save: async () => undefined,
          delete: async () => undefined,
          claimQueued: async () => false,
          deleteIfQueued: async () => ({ kind: 'notFound' }),
        },
      })(),
    ).rejects.toBe(failure);
  });
});
