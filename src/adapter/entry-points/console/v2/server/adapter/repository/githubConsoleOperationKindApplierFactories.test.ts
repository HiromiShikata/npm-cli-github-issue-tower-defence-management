import { mock } from 'jest-mock-extended';
import type { Project } from '../../../../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperation } from '../../domain/consoleOperation';
import { githubConsoleOperationKindApplierFactories } from './githubConsoleOperationKindApplierFactories';

describe('githubConsoleOperationKindApplierFactories', () => {
  it('executes the operation applier factory with the repository name', () => {
    const applier = githubConsoleOperationKindApplierFactories[0]({
      resolveProject: async () => null,
      repositoryNameWithOwner: 'owner/name',
      writeLogLine: () => undefined,
      runStoryWriteExclusively: async (task) =>
        task(
          async (write) => write(),
          () => false,
        ),
      logError: () => undefined,
      now: () => new Date('2026-12-28T00:00:00Z'),
      resolveContentRepository: () => mock<IssueRepository>(),
      resolveProjectRepository: () => mock<ProjectRepository>(),
      projectItemLocator: {
        locate: async () => ({ kind: 'unknownProject' }),
      },
    });

    expect(applier.kinds).toContain('TimerSettings');
  });

  it('rejects timer settings when no data output directory is configured', async () => {
    const operation: ConsoleOperation = {
      operationId: 'operation-TimerSettings',
      kind: 'TimerSettings',
      projectItemId: null,
      value: {
        kind: 'TimerSettings',
        timerMode: true,
        projectMinutes: { acme: 30 },
      },
    };
    const applier = githubConsoleOperationKindApplierFactories[0]({
      resolveProject: async () =>
        ({
          id: 'project-id',
          url: 'https://github.com/orgs/acme/projects/1',
          databaseId: 1,
          name: 'Acme',
          status: { name: 'Status', fieldId: 'status-field', statuses: [] },
          nextActionDate: null,
          nextActionHour: null,
          remainingEstimationMinutes: null,
          dependedIssueUrlSeparatedByComma: null,
          completionDate50PercentConfidence: null,
          agent: null,
          story: null,
        }) satisfies Project,
      repositoryNameWithOwner: 'owner/name',
      writeLogLine: () => undefined,
      runStoryWriteExclusively: async (task) =>
        task(
          async (write) => write(),
          () => false,
        ),
      logError: () => undefined,
      now: () => new Date('2026-12-28T00:00:00Z'),
      resolveContentRepository: () => mock<IssueRepository>(),
      resolveProjectRepository: () => mock<ProjectRepository>(),
      projectItemLocator: {
        locate: async () => ({ kind: 'unknownProject' }),
      },
    });

    const outcome = await applier.apply('acme', operation);

    expect(outcome).toEqual({
      kind: 'rejected',
      reason: 'dataOutputDirNotConfigured',
    });
    expect(outcome).not.toEqual({ kind: 'applied' });
  });
});
