import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import {
  hasStatusLabelMismatch,
  statusLabelTargetNameOf,
} from '../../../../../../../domain/usecases/statusLabelMismatch';
import type { ProjectIssuesCacheRepository } from '../../../../../../repositories/ProjectIssuesCacheRepository';
import type { ConsoleProjectItemSource } from '../../usecase/adapter-interface/consoleProjectItemSource';
import type { TdpmConsoleProjectSettingsReader } from './tdpmConsoleProjectSettingsReader';

export const createLocalStorageCacheConsoleProjectItemSource = (input: {
  projectIssuesCacheReader: Pick<ProjectIssuesCacheRepository, 'read'>;
  resolveProjectId: (projectCode: string) => Promise<string | null>;
  settingsReader: Pick<
    TdpmConsoleProjectSettingsReader,
    'readSettings' | 'readMaximumPreparingIssuesCount'
  >;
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
        isClosed: issue.isClosed,
        assigneeLogins: issue.assignees,
        dependedIssueUrls: issue.dependedIssueUrls,
        statusLabelTargetStatus: statusLabelTargetNameOf(
          { status: issue.status, labels: issue.labels },
          cached.project.status.statuses,
        ),
        hasStatusLabelMismatch: hasStatusLabelMismatch({
          status: issue.status,
          labels: issue.labels,
        }),
      };
    });
    const stories = (cached.project.story?.stories ?? []).map(
      (story, order) => ({
        storyOptionId: story.id,
        name: story.name,
        color: story.color,
        description: story.description,
        order,
      }),
    );
    let maximumPreparingIssuesCount: number | null;
    try {
      maximumPreparingIssuesCount =
        await input.settingsReader.readMaximumPreparingIssuesCount(
          projectCode,
          cached.project.url,
        );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.warn(
        `failed to read maximum preparing issues count for ${projectCode}: ${errorMessage}`,
      );
      maximumPreparingIssuesCount = null;
    }
    const { defaultTaskNameWithOwner, ...settingsFields } =
      await input.settingsReader.readSettings(projectCode);
    const firstIssueNameWithOwner = cached.issues.find(
      (issue) => issue.nameWithOwner !== '',
    )?.nameWithOwner;
    const nameWithOwner = defaultTaskNameWithOwner ?? firstIssueNameWithOwner;
    return {
      kind: 'found',
      project: {
        pjcode: projectCode,
        name: cached.project.name,
        githubProjectUrl: cached.project.url,
        statusOptions: cached.project.status.statuses.map(
          ({ name, color }) => ({
            name,
            color,
          }),
        ),
        ...(cached.project.agent === null
          ? {}
          : {
              agentOptions: cached.project.agent.options.map(
                ({ id, name, color }) => ({
                  agentOptionId: id,
                  name,
                  color,
                }),
              ),
            }),
        ...settingsFields,
        ...(nameWithOwner === undefined ? {} : { nameWithOwner }),
        maximumPreparingIssuesCount,
      },
      generatedAt: cached.lastFetchedAt,
      stories,
      projectItems,
    };
  },
});
