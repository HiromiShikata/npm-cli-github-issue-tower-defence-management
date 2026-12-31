import type { ConsoleOperationKindApplierFactory } from './githubConsoleOperationApplierContext';
import { createGitHubConsoleIssueOperationKindApplier } from './githubConsoleIssueOperationKindApplier';
import { createGithubConsoleProjectOperationApplier } from './githubConsoleProjectOperationApplier';
import type { ConsoleOperation } from '../../domain/consoleOperation';

export const githubConsoleIssueOperationKindApplierFactories: readonly ConsoleOperationKindApplierFactory[] =
  [createGitHubConsoleIssueOperationKindApplier];

export const githubConsoleProjectOperationKindApplierFactories: readonly ConsoleOperationKindApplierFactory[] =
  [
    (context) => {
      const applier = createGithubConsoleProjectOperationApplier({
        resolveProject: context.resolveProject,
        isProjectCodeConfigured:
          context.isProjectCodeConfigured ?? (() => true),
        resolveProjectRepository: (projectUrl) => {
          if (context.resolveProjectRepository === null)
            throw new Error('project repository is unavailable');
          return context.resolveProjectRepository(projectUrl);
        },
        resolveContentRepository: context.resolveContentRepository,
        repositoryNameWithOwner: (() => {
          if (context.repositoryNameWithOwner === undefined)
            throw new Error('repository name with owner is required');
          return context.repositoryNameWithOwner;
        })(),
        projectReadmeGateway: context.projectReadmeGateway ?? {
          fetchReadme: async () => {
            throw new Error('project README gateway is unavailable');
          },
          updateReadme: async () => {
            throw new Error('project README gateway is unavailable');
          },
        },
        timerSettingsStore: context.timerSettingsStore ?? {
          read: () => null,
          write: () => undefined,
        },
        runStoryWriteExclusively: context.runStoryWriteExclusively,
        onProjectStoriesChanged:
          context.onProjectStoriesChanged ?? (async () => undefined),
      });
      if (context.timerSettingsStore !== undefined) return applier;
      return {
        ...applier,
        apply: async (projectCode: string, operation: ConsoleOperation) =>
          operation.kind === 'TimerSettings'
            ? { kind: 'rejected', reason: 'dataOutputDirNotConfigured' }
            : applier.apply(projectCode, operation),
      };
    },
  ];

export const githubConsoleOperationKindApplierFactories: readonly ConsoleOperationKindApplierFactory[] =
  [
    ...githubConsoleProjectOperationKindApplierFactories,
    ...githubConsoleIssueOperationKindApplierFactories,
  ];
