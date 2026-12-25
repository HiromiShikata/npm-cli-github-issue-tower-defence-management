import {
  buildStoryListWithNew,
  FIELD_OPTION_COLORS,
  type FieldOption,
  type Project,
  type StoryListEntry,
} from '../../../../../../../domain/entities/Project';
import { sortFieldOptionsByColor } from '../../../../../../../domain/entities/FieldOptionColorOrder';
import { buildStoryObjectMap } from '../../../../../../../domain/entities/StoryObjectMap';
import type { ConsoleTimeTrackingSettings } from '../../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import {
  fetchProjectReadme,
  parseProjectReadmeConfig,
  setProjectReadmeMaxPreparingIssuesCount,
  updateProjectV2Readme,
} from '../../../../../cli/projectConfig';
import { runStoryWriteExclusively } from '../../../../../cli/storyWriteQueue';
import type { ConsoleOperationApplier } from '../../usecase/adapter-interface/consoleOperationApplier';
import type {
  ConsoleOperation,
  ConsoleOperationOutcome,
} from '../../domain/consoleOperation';

type ProjectWithStory = Project & { story: NonNullable<Project['story']> };
type OperationOfKind<K extends ConsoleOperation['kind']> = Omit<
  ConsoleOperation,
  'kind' | 'value'
> & { kind: K; value: Extract<ConsoleOperation['value'], { kind: K }> };
type StoryOperationKind =
  | 'StoryAdd'
  | 'StoryRename'
  | 'StoryColor'
  | 'StoryDescription'
  | 'StoryReorder'
  | 'DeleteStory'
  | 'StorySortByColor';
type RejectionReason = Extract<
  ConsoleOperationOutcome,
  { kind: 'rejected' }
>['reason'];

export type ConsoleProjectOperationApplierDependencies = {
  resolveProject: (projectCode: string) => Promise<Project | null>;
  isProjectCodeConfigured: (projectCode: string) => boolean;
  resolveProjectRepository: (
    projectUrl: string,
  ) => Pick<ProjectRepository, 'getProject' | 'updateStoryList'>;
  resolveIssueRepository: (
    issueUrl: string,
  ) => Pick<
    IssueRepository,
    | 'updateStoryOptionColor'
    | 'getStoryObjectMap'
    | 'getAllIssues'
    | 'updateIssue'
    | 'closeIssueByUrl'
    | 'clearProjectField'
  >;
  projectReadmeGateway: {
    fetchReadme: (project: Project) => Promise<string | null>;
    updateReadme: (project: Project, readme: string) => Promise<void>;
  };
  timerSettingsStore: {
    read: () => ConsoleTimeTrackingSettings | null;
    write: (settings: ConsoleTimeTrackingSettings) => void;
  };
  onProjectStoriesChanged: (
    projectCode: string,
    project: Project,
  ) => Promise<void>;
};

export type ConsoleOperationAppliedJudgement =
  | { kind: 'applied' }
  | { kind: 'notApplied' }
  | { kind: 'indeterminate' }
  | { kind: 'retryable'; reason: 'githubRequestFailed' };

const rejected = (reason: RejectionReason): ConsoleOperationOutcome => ({
  kind: 'rejected',
  reason,
});
const retryable = (): ConsoleOperationAppliedJudgement => ({
  kind: 'retryable',
  reason: 'githubRequestFailed',
});
const retryableOutcome = (): ConsoleOperationOutcome => ({
  kind: 'retryable',
  reason: 'githubRequestFailed',
});
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;
const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isStoryColor = (value: unknown): value is FieldOption['color'] =>
  FIELD_OPTION_COLORS.some((color) => color === value);
const isProjectWithStory = (
  project: Project | null,
): project is ProjectWithStory => project !== null && project.story !== null;
const isStoryKind = (
  kind: ConsoleOperation['kind'],
): kind is StoryOperationKind =>
  kind === 'StoryAdd' ||
  kind === 'StoryRename' ||
  kind === 'StoryColor' ||
  kind === 'StoryDescription' ||
  kind === 'StoryReorder' ||
  kind === 'DeleteStory' ||
  kind === 'StorySortByColor';
const hasValueKind = <K extends ConsoleOperation['kind']>(
  operation: ConsoleOperation,
  kind: K,
): operation is OperationOfKind<K> => operation.value?.kind === kind;
const projectOwner = (projectUrl: string): string | null =>
  /^https:\/\/github\.com\/(?:orgs|users)\/([^/]+)\/projects\//.exec(
    projectUrl,
  )?.[1] ?? null;
const issueProxyUrl = (project: Project): string => {
  const owner = projectOwner(project.url) ?? '';
  return `https://github.com/${owner}/${owner}/issues/0`;
};
const sameList = (left: FieldOption[], right: FieldOption[]): boolean =>
  left.every((story, index) => story === right[index]);
const changedProject = (
  project: ProjectWithStory,
  stories: FieldOption[],
): Project => ({ ...project, story: { ...project.story, stories } });

const readLiveProject = async (
  dependencies: ConsoleProjectOperationApplierDependencies,
  project: Project,
): Promise<ProjectWithStory | null> => {
  const liveProject = await dependencies
    .resolveProjectRepository(project.url)
    .getProject(project.id);
  return isProjectWithStory(liveProject) ? liveProject : null;
};
const updateStoryList = async (
  dependencies: ConsoleProjectOperationApplierDependencies,
  project: ProjectWithStory,
  stories: StoryListEntry[],
): Promise<Project> => {
  const savedStories = await dependencies
    .resolveProjectRepository(project.url)
    .updateStoryList(project, stories);
  return changedProject(project, savedStories);
};
const notifyStoriesChanged = async (
  dependencies: ConsoleProjectOperationApplierDependencies,
  projectCode: string,
  project: Project,
): Promise<void> => {
  try {
    await dependencies.onProjectStoriesChanged(projectCode, project);
  } catch (error) {
    console.error('Failed to notify the console after a story write:', error);
  }
};

const applyStoryOperation = async (
  dependencies: ConsoleProjectOperationApplierDependencies,
  projectCode: string,
  project: Project,
  operation: ConsoleOperation,
): Promise<ConsoleOperationOutcome> => {
  try {
    const live = await readLiveProject(dependencies, project);
    if (live === null) return retryableOutcome();
    let updated: Project = live;
    switch (operation.kind) {
      case 'StoryAdd': {
        if (!hasValueKind(operation, 'StoryAdd'))
          return rejected('operationValueInvalid');
        const storyAddValue = operation.value;
        if (
          !isNonEmptyString(storyAddValue.storyName) ||
          !isStoryColor(storyAddValue.color)
        )
          return rejected('operationValueInvalid');
        updated = await updateStoryList(
          dependencies,
          live,
          buildStoryListWithNew(
            live.story.stories,
            storyAddValue.storyName,
            storyAddValue.color,
          ),
        );
        break;
      }
      case 'StorySortByColor': {
        if (!hasValueKind(operation, 'StorySortByColor'))
          return rejected('operationValueInvalid');
        const sorted = sortFieldOptionsByColor(live.story.stories);
        if (sameList(sorted, live.story.stories)) return { kind: 'applied' };
        updated = await updateStoryList(dependencies, live, sorted);
        break;
      }
      case 'StoryReorder': {
        if (!hasValueKind(operation, 'StoryReorder'))
          return rejected('operationValueInvalid');
        const storyReorderValue = operation.value;
        if (
          !isNonEmptyString(storyReorderValue.storyOptionId) ||
          (storyReorderValue.direction !== 'up' &&
            storyReorderValue.direction !== 'down') ||
          (storyReorderValue.targetStoryOptionId !== null &&
            !isNonEmptyString(storyReorderValue.targetStoryOptionId))
        )
          return rejected('operationValueInvalid');
        const index = live.story.stories.findIndex(
          (story) => story.id === storyReorderValue.storyOptionId,
        );
        if (index < 0) return rejected('storyOptionNotFound');
        const targetIndex =
          storyReorderValue.targetStoryOptionId === null
            ? index + (storyReorderValue.direction === 'up' ? -1 : 1)
            : live.story.stories.findIndex(
                (story) => story.id === storyReorderValue.targetStoryOptionId,
              );
        if (storyReorderValue.targetStoryOptionId !== null && targetIndex < 0)
          return rejected('storyOptionNotFound');
        if (targetIndex < 0 || targetIndex >= live.story.stories.length)
          return rejected('storyMoveNotPossible');
        const stories = [...live.story.stories];
        const moved = stories.splice(index, 1)[0];
        const adjusted = targetIndex - (targetIndex > index ? 1 : 0);
        const insertion =
          storyReorderValue.targetStoryOptionId === null
            ? targetIndex
            : storyReorderValue.direction === 'up'
              ? adjusted
              : adjusted + 1;
        stories.splice(insertion, 0, moved);
        updated = await updateStoryList(dependencies, live, stories);
        break;
      }
      case 'DeleteStory': {
        if (!hasValueKind(operation, 'DeleteStory'))
          return rejected('operationValueInvalid');
        const deleteStoryValue = operation.value;
        if (!isNonEmptyString(deleteStoryValue.storyOptionId))
          return rejected('operationValueInvalid');
        if (
          live.story.workflowManagementStory.id ===
          deleteStoryValue.storyOptionId
        )
          return rejected('workflowManagementStoryNotDeletable');
        if (
          !live.story.stories.some(
            (story) => story.id === deleteStoryValue.storyOptionId,
          )
        )
          return rejected('storyOptionNotFound');
        const issueRepository = dependencies.resolveIssueRepository(
          issueProxyUrl(live),
        );
        const [cachedMap, allIssues] = await Promise.all([
          issueRepository.getStoryObjectMap(project),
          issueRepository.getAllIssues(live.id, { refresh: true }),
        ]);
        const freshMap = buildStoryObjectMap({
          project: live,
          issues: allIssues.issues,
        });
        const object = freshMap.get(deleteStoryValue.storyOptionId);
        const storyIssue =
          cachedMap.get(deleteStoryValue.storyOptionId)?.storyIssue ?? null;
        updated = await updateStoryList(
          dependencies,
          live,
          live.story.stories.filter(
            (story) => story.id !== deleteStoryValue.storyOptionId,
          ),
        );
        if (storyIssue !== null) {
          try {
            await issueRepository.closeIssueByUrl(storyIssue.url, 'completed');
          } catch (error) {
            console.error('Failed to close story issue after deletion:', error);
          }
        }
        for (const task of object?.issues ?? []) {
          if (!task.isClosed && !task.isPr) {
            try {
              await issueRepository.clearProjectField(
                live,
                live.story.fieldId,
                task,
              );
            } catch (error) {
              console.error(
                'Failed to clear story field after deletion:',
                error,
              );
            }
          }
        }
        break;
      }
      case 'StoryRename': {
        if (!hasValueKind(operation, 'StoryRename'))
          return rejected('operationValueInvalid');
        const storyRenameValue = operation.value;
        if (
          !isNonEmptyString(storyRenameValue.storyOptionId) ||
          !isNonEmptyString(storyRenameValue.newName)
        )
          return rejected('operationValueInvalid');
        if (
          !live.story.stories.some(
            (story) => story.id === storyRenameValue.storyOptionId,
          )
        )
          return rejected('storyOptionNotFound');
        updated = await updateStoryList(
          dependencies,
          live,
          live.story.stories.map((story) =>
            story.id === storyRenameValue.storyOptionId
              ? { ...story, name: storyRenameValue.newName }
              : story,
          ),
        );
        try {
          const object = (
            await dependencies
              .resolveIssueRepository(issueProxyUrl(live))
              .getStoryObjectMap(live)
          ).get(storyRenameValue.storyOptionId);
          if (object?.storyIssue !== null && object?.storyIssue !== undefined)
            await dependencies
              .resolveIssueRepository(issueProxyUrl(live))
              .updateIssue({
                ...object.storyIssue,
                title: storyRenameValue.newName,
              });
        } catch (error) {
          console.error('Failed to rename story issue:', error);
        }
        break;
      }
      case 'StoryColor': {
        if (!hasValueKind(operation, 'StoryColor'))
          return rejected('operationValueInvalid');
        const storyColorValue = operation.value;
        if (
          !isNonEmptyString(storyColorValue.storyOptionId) ||
          !isStoryColor(storyColorValue.newColor)
        )
          return rejected('operationValueInvalid');
        const newColor = storyColorValue.newColor;
        if (
          !live.story.stories.some(
            (story) => story.id === storyColorValue.storyOptionId,
          )
        )
          return rejected('storyOptionNotFound');
        await dependencies
          .resolveIssueRepository(issueProxyUrl(live))
          .updateStoryOptionColor(
            live,
            storyColorValue.storyOptionId,
            storyColorValue.newColor,
          );
        updated = changedProject(
          live,
          live.story.stories.map((story) =>
            story.id === storyColorValue.storyOptionId
              ? { ...story, color: newColor }
              : story,
          ),
        );
        break;
      }
      case 'StoryDescription': {
        if (!hasValueKind(operation, 'StoryDescription'))
          return rejected('operationValueInvalid');
        const storyDescriptionValue = operation.value;
        if (
          !isNonEmptyString(storyDescriptionValue.storyOptionId) ||
          typeof storyDescriptionValue.description !== 'string'
        )
          return rejected('operationValueInvalid');
        if (
          !live.story.stories.some(
            (story) => story.id === storyDescriptionValue.storyOptionId,
          )
        )
          return rejected('storyOptionNotFound');
        updated = await updateStoryList(
          dependencies,
          live,
          live.story.stories.map((story) =>
            story.id === storyDescriptionValue.storyOptionId
              ? { ...story, description: storyDescriptionValue.description }
              : story,
          ),
        );
        break;
      }
    }
    await notifyStoriesChanged(dependencies, projectCode, updated);
    return { kind: 'applied' };
  } catch (error) {
    console.error('GitHub story operation failed:', error);
    return retryableOutcome();
  }
};

const equalTimerSettings = (
  current: ConsoleTimeTrackingSettings | null,
  requested: ConsoleTimeTrackingSettings,
): boolean =>
  current?.timerMode === requested.timerMode &&
  Object.keys(current?.projectMinutes ?? {}).length ===
    Object.keys(requested.projectMinutes).length &&
  Object.entries(requested.projectMinutes).every(
    ([projectCode, minutes]) =>
      current?.projectMinutes[projectCode] === minutes,
  );

export const createGithubConsoleProjectOperationApplier = (
  dependencies: ConsoleProjectOperationApplierDependencies,
): ConsoleOperationApplier & {
  judgeApplied: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationAppliedJudgement>;
} => {
  const apply = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationOutcome> => {
    switch (operation.kind) {
      case 'TimerSettings':
        if (
          !hasValueKind(operation, 'TimerSettings') ||
          Object.entries(operation.value.projectMinutes).some(
            ([code, minutes]) =>
              !dependencies.isProjectCodeConfigured(code) ||
              !isNonNegativeInteger(minutes),
          )
        )
          return rejected('operationValueInvalid');
        try {
          const project = await dependencies.resolveProject(projectCode);
          if (project === null) return rejected('projectNotConfigured');
          dependencies.timerSettingsStore.write({
            timerMode: operation.value.timerMode,
            projectMinutes: operation.value.projectMinutes,
          });
          return { kind: 'applied' };
        } catch (error) {
          console.error('Failed to save console timer settings:', error);
          return retryableOutcome();
        }
      case 'ProjectMaximumPreparingIssues':
        if (
          !hasValueKind(operation, 'ProjectMaximumPreparingIssues') ||
          !isNonNegativeInteger(operation.value.maximumPreparingIssuesCount)
        )
          return rejected('operationValueInvalid');
        try {
          const project = await dependencies.resolveProject(projectCode);
          if (project === null) return rejected('projectNotConfigured');
          const readme =
            await dependencies.projectReadmeGateway.fetchReadme(project);
          await dependencies.projectReadmeGateway.updateReadme(
            project,
            setProjectReadmeMaxPreparingIssuesCount(
              readme ?? '',
              operation.value.maximumPreparingIssuesCount,
            ),
          );
          return { kind: 'applied' };
        } catch (error) {
          console.error('Failed to update the project README:', error);
          return retryableOutcome();
        }
      default:
        if (!isStoryKind(operation.kind))
          return { kind: 'unsupportedKind', operationKind: operation.kind };
        try {
          const project = await dependencies.resolveProject(projectCode);
          if (project === null) return rejected('projectNotConfigured');
          if (project.story === null) return rejected('storyFieldMissing');
          return runStoryWriteExclusively(() =>
            applyStoryOperation(dependencies, projectCode, project, operation),
          );
        } catch (error) {
          console.error('GitHub story operation queue failed:', error);
          return retryableOutcome();
        }
    }
  };

  const judgeApplied = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationAppliedJudgement> => {
    switch (operation.kind) {
      case 'TimerSettings':
        if (!hasValueKind(operation, 'TimerSettings'))
          return { kind: 'indeterminate' };
        try {
          return equalTimerSettings(
            dependencies.timerSettingsStore.read(),
            operation.value,
          )
            ? { kind: 'applied' }
            : { kind: 'notApplied' };
        } catch (error) {
          console.error('Failed to read console timer settings:', error);
          return retryable();
        }
      case 'ProjectMaximumPreparingIssues':
        if (!hasValueKind(operation, 'ProjectMaximumPreparingIssues'))
          return { kind: 'indeterminate' };
        try {
          const project = await dependencies.resolveProject(projectCode);
          if (project === null) return { kind: 'indeterminate' };
          const readme =
            await dependencies.projectReadmeGateway.fetchReadme(project);
          return parseProjectReadmeConfig(readme ?? '')
            .maximumPreparingIssuesCount ===
            operation.value.maximumPreparingIssuesCount
            ? { kind: 'applied' }
            : { kind: 'notApplied' };
        } catch (error) {
          console.error('Failed to judge the project README operation:', error);
          return retryable();
        }
      default:
        if (!isStoryKind(operation.kind)) return { kind: 'indeterminate' };
        try {
          const project = await dependencies.resolveProject(projectCode);
          if (project === null || project.story === null)
            return { kind: 'indeterminate' };
          const live = await readLiveProject(dependencies, project);
          if (live === null) return retryable();
          switch (operation.kind) {
            case 'StoryAdd': {
              if (!hasValueKind(operation, 'StoryAdd'))
                return { kind: 'indeterminate' };
              const storyAddValue = operation.value;
              return live.story.stories.some(
                (story) => story.name === storyAddValue.storyName,
              )
                ? { kind: 'applied' }
                : { kind: 'notApplied' };
            }
            case 'StorySortByColor': {
              if (!hasValueKind(operation, 'StorySortByColor'))
                return { kind: 'indeterminate' };
              return sameList(
                sortFieldOptionsByColor(live.story.stories),
                live.story.stories,
              )
                ? { kind: 'applied' }
                : { kind: 'notApplied' };
            }
            case 'DeleteStory': {
              if (!hasValueKind(operation, 'DeleteStory'))
                return { kind: 'indeterminate' };
              const deleteStoryValue = operation.value;
              return live.story.stories.some(
                (story) => story.id === deleteStoryValue.storyOptionId,
              )
                ? { kind: 'notApplied' }
                : { kind: 'applied' };
            }
            case 'StoryRename': {
              if (!hasValueKind(operation, 'StoryRename'))
                return { kind: 'indeterminate' };
              const storyRenameValue = operation.value;
              const option = live.story.stories.find(
                (story) => story.id === storyRenameValue.storyOptionId,
              );
              return option === undefined
                ? { kind: 'notApplied' }
                : option.name === storyRenameValue.newName
                  ? { kind: 'applied' }
                  : { kind: 'notApplied' };
            }
            case 'StoryColor': {
              if (!hasValueKind(operation, 'StoryColor'))
                return { kind: 'indeterminate' };
              const storyColorValue = operation.value;
              const option = live.story.stories.find(
                (story) => story.id === storyColorValue.storyOptionId,
              );
              return option === undefined
                ? { kind: 'notApplied' }
                : option.color === storyColorValue.newColor
                  ? { kind: 'applied' }
                  : { kind: 'notApplied' };
            }
            case 'StoryDescription': {
              if (!hasValueKind(operation, 'StoryDescription'))
                return { kind: 'indeterminate' };
              const storyDescriptionValue = operation.value;
              const option = live.story.stories.find(
                (story) => story.id === storyDescriptionValue.storyOptionId,
              );
              return option === undefined
                ? { kind: 'notApplied' }
                : option.description === storyDescriptionValue.description
                  ? { kind: 'applied' }
                  : { kind: 'notApplied' };
            }
            case 'StoryReorder': {
              if (!hasValueKind(operation, 'StoryReorder'))
                return { kind: 'indeterminate' };
              if (operation.value.targetStoryOptionId === null)
                return { kind: 'indeterminate' };
              const storyReorderValue = operation.value;
              const movedIndex = live.story.stories.findIndex(
                (story) => story.id === storyReorderValue.storyOptionId,
              );
              const targetIndex = live.story.stories.findIndex(
                (story) => story.id === storyReorderValue.targetStoryOptionId,
              );
              return movedIndex < 0 || targetIndex < 0
                ? { kind: 'notApplied' }
                : movedIndex ===
                    targetIndex +
                      (storyReorderValue.direction === 'up' ? -1 : 1)
                  ? { kind: 'applied' }
                  : { kind: 'notApplied' };
            }
          }
        } catch (error) {
          console.error('Failed to judge the GitHub operation state:', error);
          return retryable();
        }
    }
  };
  return { apply, judgeApplied };
};

export const createGithubProjectReadmeGateway = (
  resolveGithubToken: (owner: string) => string,
  functions: {
    fetchProjectReadme: typeof fetchProjectReadme;
    updateProjectV2Readme: typeof updateProjectV2Readme;
  } = { fetchProjectReadme, updateProjectV2Readme },
) => {
  return {
    fetchReadme: (project: Project) => {
      const owner = projectOwner(project.url);
      if (owner === null)
        throw new Error('cannot determine project owner from project URL');
      return functions.fetchProjectReadme(
        project.url,
        resolveGithubToken(owner),
      );
    },
    updateReadme: (project: Project, readme: string) => {
      const owner = projectOwner(project.url);
      if (owner === null)
        throw new Error('cannot determine project owner from project URL');
      return functions.updateProjectV2Readme(
        project.id,
        readme,
        resolveGithubToken(owner),
      );
    },
  };
};
