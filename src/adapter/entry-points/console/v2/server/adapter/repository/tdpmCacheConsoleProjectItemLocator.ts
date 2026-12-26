import type { Issue } from '../../../../../../../domain/entities/Issue';
import type { ProjectIssuesCacheRepository } from '../../../../../../repositories/ProjectIssuesCacheRepository';
import type {
  ConsoleProjectItemLocator,
  ConsoleProjectItemLocateResult,
} from '../../usecase/adapter-interface/consoleProjectItemLocator';

export type TdpmCacheConsoleProjectItemLocatorDependencies = {
  resolveProjectId: (projectCode: string) => Promise<string | null>;
  projectIssuesCacheReader: Pick<ProjectIssuesCacheRepository, 'read'>;
};

export const createTdpmCacheConsoleProjectItemLocator = (
  dependencies: TdpmCacheConsoleProjectItemLocatorDependencies,
): ConsoleProjectItemLocator => ({
  locate: async (
    projectCode,
    projectItemId,
  ): Promise<ConsoleProjectItemLocateResult> => {
    const projectId = await dependencies.resolveProjectId(projectCode);
    if (projectId === null) return { kind: 'unknownProject' };
    const cached = await dependencies.projectIssuesCacheReader.read(projectId);
    if (cached === null) return { kind: 'unknownProject' };
    const issue = cached.issues.find(
      (candidate: Issue) => candidate.itemId === projectItemId,
    );
    if (issue === undefined) return { kind: 'unknownItem' };
    const updatedAt = cached.itemUpdatedAtByItemId[issue.itemId];
    if (updatedAt === undefined) {
      throw new Error(`Missing updatedAt for item ${issue.itemId}`);
    }
    return {
      kind: 'found',
      location: {
        url: issue.url,
        title: issue.title,
        labels: issue.labels,
        isPullRequest: issue.isPr,
        updatedAt: new Date(updatedAt),
      },
    };
  },
});
