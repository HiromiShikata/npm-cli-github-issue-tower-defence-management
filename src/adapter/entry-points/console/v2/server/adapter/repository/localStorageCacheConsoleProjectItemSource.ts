import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ProjectIssuesCacheRepository } from '../../../../../../repositories/ProjectIssuesCacheRepository';
import type { ConsoleProjectItemSource } from '../../usecase/adapter-interface/consoleProjectItemSource';

export const createLocalStorageCacheConsoleProjectItemSource = (input: {
  projectIssuesCacheReader: Pick<ProjectIssuesCacheRepository, 'read'>;
  resolveProjectId: (projectCode: string) => Promise<string | null>;
}): ConsoleProjectItemSource => ({
  readCurrent: async (projectCode) => {
    const projectId = await input.resolveProjectId(projectCode);
    if (projectId === null) return { kind: 'unknownProject' };
    const cached = await input.projectIssuesCacheReader.read(projectId);
    if (cached === null) return { kind: 'unknownProject' };
    const projectItems: ConsoleProjectItem[] = cached.issues.map((issue) => {
      const updatedAt = cached.itemUpdatedAtByItemId[issue.itemId];
      if (updatedAt === undefined) {
        throw new Error(`Missing updatedAt for item ${issue.itemId}`);
      }
      return {
        projectItemId: issue.itemId,
        kind: issue.isPr ? 'PullRequest' : 'Issue',
        number: issue.number,
        title: issue.title,
        status: issue.status ?? '',
        storyOptionId: issue.storyOptionId ?? null,
        agent: issue.agent ?? null,
        nextActionDate:
          issue.nextActionDate === null
            ? null
            : issue.nextActionDate.toISOString().slice(0, 10),
        nextActionHour: issue.nextActionHour,
        updatedAt,
      };
    });
    return { kind: 'found', projectItems };
  },
});
