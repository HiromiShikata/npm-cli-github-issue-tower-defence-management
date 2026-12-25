import {
  buildStoryListWithNew,
  FIELD_OPTION_COLORS,
  type FieldOption,
  type StoryListEntry,
  type Project,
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

const retryable = (): ConsoleOperationAppliedJudgement => ({
  kind: 'retryable',
  reason: 'githubRequestFailed',
});

const retryableOutcome = (): ConsoleOperationOutcome => ({
  kind: 'retryable',
  reason: 'githubRequestFailed',
});

class ConsoleProjectOperationRejection extends Error {
  constructor(
    readonly reason: Extract<
      ConsoleOperationOutcome,
      { kind: 'rejected' }
    >['reason'],
  ) {
    super(reason);
  }
}

const isStoryColor = (value: unknown): value is FieldOption['color'] =>
  FIELD_OPTION_COLORS.some((color) => color === value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

const projectWithStory = (project: Project | null): ProjectWithStory | null =>
  project?.story === null || project === null
    ? null
    : { ...project, story: project.story };

const rejected = (
  reason: Extract<ConsoleOperationOutcome, { kind: 'rejected' }>['reason'],
): ConsoleOperationOutcome => ({ kind: 'rejected', reason });

const projectOwnerFromUrl = (projectUrl: string): string | null => {
  const match =
    /^https:\/\/github\.com\/(?:orgs|users)\/([^/]+)\/projects\//.exec(
      projectUrl,
    );
  return match?.[1] ?? null;
};

const issueProxyUrl = (project: Project): string => {
  const owner = projectOwnerFromUrl(project.url);
  return `https://github.com/${owner ?? ''}/${owner ?? ''}/issues/0`;
};

const readLiveProject = async (
  projectRepository: Pick<ProjectRepository, 'getProject'>,
  project: Project,
): Promise<ProjectWithStory> => {
  const liveProject = projectWithStory(
    await projectRepository.getProject(project.id),
  );
  if (liveProject === null)
    throw new Error('live project story field unavailable');
  return liveProject;
};

const storyOption = (
  project: ProjectWithStory,
  optionId: string,
): FieldOption => {
  const option = project.story.stories.find((story) => story.id === optionId);
  if (option === undefined)
    throw new ConsoleProjectOperationRejection('storyOptionNotFound');
  return option;
};

const changedProject = (
  project: ProjectWithStory,
  stories: FieldOption[],
): Project => ({
  ...project,
  story: { ...project.story, stories },
});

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

const notifyStoryChange = async (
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

const applyStoryWrite = async (
  dependencies: ConsoleProjectOperationApplierDependencies,
  projectCode: string,
  project: Project,
  write: (liveProject: ProjectWithStory) => Promise<Project>,
): Promise<ConsoleOperationOutcome> => {
  try {
    const liveProject = await readLiveProject(
      dependencies.resolveProjectRepository(project.url),
      project,
    );
    const updatedProject = await write(liveProject);
    await notifyStoryChange(dependencies, projectCode, updatedProject);
    return { kind: 'applied' };
  } catch (error) {
    if (error instanceof ConsoleProjectOperationRejection)
      return rejected(error.reason);
    if (error instanceof RangeError) return rejected('storyMoveNotPossible');
    console.error('GitHub story operation failed:', error);
    return { kind: 'retryable', reason: 'githubRequestFailed' };
  }
};

const isTimerSettings = (
  value: unknown,
): value is Extract<ConsoleOperation['value'], { kind: 'TimerSettings' }> => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('kind' in value) ||
    value.kind !== 'TimerSettings' ||
    !('timerMode' in value) ||
    typeof value.timerMode !== 'boolean' ||
    !('projectMinutes' in value) ||
    typeof value.projectMinutes !== 'object' ||
    value.projectMinutes === null ||
    Array.isArray(value.projectMinutes)
  )
    return false;
  return Object.values(value.projectMinutes).every(isNonNegativeInteger);
};

const equalTimerSettings = (
  left: ConsoleTimeTrackingSettings | null,
  right: ConsoleTimeTrackingSettings,
): boolean =>
  left?.timerMode === right.timerMode &&
  Object.keys(left?.projectMinutes ?? {}).length ===
    Object.keys(right.projectMinutes).length &&
  Object.entries(right.projectMinutes).every(
    ([projectCode, minutes]) => left?.projectMinutes[projectCode] === minutes,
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
    const supported =
      operation.kind === 'StoryAdd' ||
      operation.kind === 'StoryRename' ||
      operation.kind === 'StoryColor' ||
      operation.kind === 'StoryDescription' ||
      operation.kind === 'StoryReorder' ||
      operation.kind === 'DeleteStory' ||
      operation.kind === 'StorySortByColor' ||
      operation.kind === 'ProjectMaximumPreparingIssues' ||
      operation.kind === 'TimerSettings';
    if (!supported)
      return { kind: 'unsupportedKind', operationKind: operation.kind };

    if (operation.kind === 'TimerSettings') {
      if (!isTimerSettings(operation.value))
        return rejected('operationValueInvalid');
      if (!dependencies.isProjectCodeConfigured(projectCode)) {
        return rejected('operationValueInvalid');
      }
    }
    if (operation.kind === 'ProjectMaximumPreparingIssues') {
      const value = operation.value;
      if (
        !value ||
        value.kind !== 'ProjectMaximumPreparingIssues' ||
        !isNonNegativeInteger(value.maximumPreparingIssuesCount)
      ) {
        return rejected('operationValueInvalid');
      }
    }

    let project: Project | null;
    try {
      project = await dependencies.resolveProject(projectCode);
    } catch (error) {
      console.error('Failed to resolve the configured GitHub project:', error);
      return retryableOutcome();
    }
    if (project === null) return rejected('projectNotConfigured');
    if (operation.kind === 'TimerSettings') {
      const settings = operation.value;
      if (!isTimerSettings(settings)) return rejected('operationValueInvalid');
      if (
        Object.keys(settings.projectMinutes).some(
          (code) => !dependencies.isProjectCodeConfigured(code),
        )
      ) {
        return rejected('operationValueInvalid');
      }
      try {
        dependencies.timerSettingsStore.write(settings);
        return { kind: 'applied' };
      } catch (error) {
        console.error('Failed to save console timer settings:', error);
        return retryableOutcome();
      }
    }
    if (operation.kind === 'ProjectMaximumPreparingIssues') {
      const value = operation.value;
      if (!value || value.kind !== 'ProjectMaximumPreparingIssues') {
        return rejected('operationValueInvalid');
      }
      try {
        const readme =
          await dependencies.projectReadmeGateway.fetchReadme(project);
        const updatedReadme = setProjectReadmeMaxPreparingIssuesCount(
          readme ?? '',
          value.maximumPreparingIssuesCount,
        );
        await dependencies.projectReadmeGateway.updateReadme(
          project,
          updatedReadme,
        );
        return { kind: 'applied' };
      } catch (error) {
        console.error('Failed to update the project README:', error);
        return retryableOutcome();
      }
    }
    if (project.story === null) return rejected('storyFieldMissing');

    return runStoryWriteExclusively(async () => {
      if (operation.kind === 'StoryAdd') {
        const value = operation.value;
        if (
          !value ||
          value.kind !== 'StoryAdd' ||
          !isNonEmptyString(value.storyName) ||
          !isStoryColor(value.color)
        ) {
          return rejected('operationValueInvalid');
        }
        const storyName = value.storyName;
        const color = value.color;
        return applyStoryWrite(
          dependencies,
          projectCode,
          project,
          async (live) =>
            updateStoryList(
              dependencies,
              live,
              buildStoryListWithNew(live.story.stories, storyName, color),
            ),
        );
      }
      if (operation.kind === 'StorySortByColor') {
        return applyStoryWrite(
          dependencies,
          projectCode,
          project,
          async (live) => {
            const sorted = sortFieldOptionsByColor(live.story.stories);
            if (
              sorted.every(
                (story, index) => story === live.story.stories[index],
              )
            )
              return live;
            return updateStoryList(dependencies, live, sorted);
          },
        );
      }
      if (operation.kind === 'StoryReorder') {
        const value = operation.value;
        if (
          !value ||
          value.kind !== 'StoryReorder' ||
          (value.direction !== 'up' && value.direction !== 'down') ||
          !isNonEmptyString(value.storyOptionId) ||
          (value.targetStoryOptionId !== null &&
            !isNonEmptyString(value.targetStoryOptionId))
        ) {
          return rejected('operationValueInvalid');
        }
        return applyStoryWrite(
          dependencies,
          projectCode,
          project,
          async (live) => {
            const index = live.story.stories.findIndex(
              (story) => story.id === value.storyOptionId,
            );
            if (index < 0) throw new TypeError('story option not found');
            const targetIndex =
              value.targetStoryOptionId === null
                ? index + (value.direction === 'up' ? -1 : 1)
                : live.story.stories.findIndex(
                    (story) => story.id === value.targetStoryOptionId,
                  );
            if (targetIndex < 0 && value.targetStoryOptionId !== null)
              throw new ConsoleProjectOperationRejection('storyOptionNotFound');
            if (targetIndex < 0 || targetIndex >= live.story.stories.length)
              throw new RangeError('story move not possible');
            const reordered = [...live.story.stories];
            const [moved] = reordered.splice(index, 1);
            const adjusted = targetIndex - (targetIndex > index ? 1 : 0);
            reordered.splice(
              value.targetStoryOptionId === null
                ? targetIndex
                : value.direction === 'up'
                  ? adjusted
                  : adjusted + 1,
              0,
              moved,
            );
            return updateStoryList(dependencies, live, reordered);
          },
        );
      }
      const value = operation.value;
      if (!value) return rejected('operationValueInvalid');
      if (operation.kind === 'DeleteStory' && value.kind === 'DeleteStory') {
        if (!isNonEmptyString(value.storyOptionId))
          return rejected('operationValueInvalid');
        const workflowManagementStoryId =
          project.story?.workflowManagementStory.id;
        if (workflowManagementStoryId === value.storyOptionId)
          return rejected('workflowManagementStoryNotDeletable');
        return applyStoryWrite(
          dependencies,
          projectCode,
          project,
          async (live) => {
            const selected = storyOption(live, value.storyOptionId);
            const issueRepository = dependencies.resolveIssueRepository(
              issueProxyUrl(live),
            );
            const [storyObjects, allIssues] = await Promise.all([
              issueRepository.getStoryObjectMap(live),
              issueRepository.getAllIssues(live.id, { refresh: true }),
            ]);
            const freshMap = buildStoryObjectMap({
              project: live,
              issues: allIssues.issues,
            });
            const object =
              freshMap.get(selected.id) ?? storyObjects.get(selected.id);
            const saved = await updateStoryList(
              dependencies,
              live,
              live.story.stories.filter((story) => story.id !== selected.id),
            );
            if (object?.storyIssue) {
              try {
                await issueRepository.closeIssueByUrl(
                  object.storyIssue.url,
                  'completed',
                );
              } catch (error) {
                console.error(
                  'Failed to close story issue after deletion:',
                  error,
                );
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
            return saved;
          },
        );
      }
      if (
        operation.kind === 'StoryRename' &&
        value.kind === 'StoryRename' &&
        isNonEmptyString(value.storyOptionId) &&
        isNonEmptyString(value.newName)
      ) {
        return applyStoryWrite(
          dependencies,
          projectCode,
          project,
          async (live) => {
            storyOption(live, value.storyOptionId);
            const saved = await updateStoryList(
              dependencies,
              live,
              live.story.stories.map((story) =>
                story.id === value.storyOptionId
                  ? { ...story, name: value.newName }
                  : story,
              ),
            );
            try {
              const object = (
                await dependencies
                  .resolveIssueRepository(issueProxyUrl(live))
                  .getStoryObjectMap(live)
              ).get(value.storyOptionId);
              if (object?.storyIssue)
                await dependencies
                  .resolveIssueRepository(issueProxyUrl(live))
                  .updateIssue({ ...object.storyIssue, title: value.newName });
            } catch (error) {
              console.error('Failed to rename story issue:', error);
            }
            return saved;
          },
        );
      }
      if (
        operation.kind === 'StoryColor' &&
        value.kind === 'StoryColor' &&
        isNonEmptyString(value.storyOptionId) &&
        isStoryColor(value.newColor)
      ) {
        const newColor = value.newColor;
        return applyStoryWrite(
          dependencies,
          projectCode,
          project,
          async (live) => {
            storyOption(live, value.storyOptionId);
            const issueRepository = dependencies.resolveIssueRepository(
              issueProxyUrl(live),
            );
            await issueRepository.updateStoryOptionColor(
              live,
              value.storyOptionId,
              newColor,
            );
            return updateStoryList(
              dependencies,
              live,
              live.story.stories.map((story) =>
                story.id === value.storyOptionId
                  ? { ...story, color: newColor }
                  : story,
              ),
            );
          },
        );
      }
      if (
        operation.kind === 'StoryDescription' &&
        value.kind === 'StoryDescription' &&
        isNonEmptyString(value.storyOptionId) &&
        typeof value.description === 'string'
      ) {
        return applyStoryWrite(
          dependencies,
          projectCode,
          project,
          async (live) => {
            storyOption(live, value.storyOptionId);
            return updateStoryList(
              dependencies,
              live,
              live.story.stories.map((story) =>
                story.id === value.storyOptionId
                  ? { ...story, description: value.description }
                  : story,
              ),
            );
          },
        );
      }
      return rejected('operationValueInvalid');
    }).catch((error: unknown) => {
      console.error('GitHub story operation queue failed:', error);
      return retryableOutcome();
    });
  };

  const judgeApplied = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationAppliedJudgement> => {
    if (operation.kind === 'TimerSettings') {
      if (!isTimerSettings(operation.value)) return { kind: 'indeterminate' };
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
    }
    if (
      operation.kind === 'StoryReorder' &&
      operation.value?.kind === 'StoryReorder' &&
      operation.value.targetStoryOptionId === null
    )
      return { kind: 'indeterminate' };
    if (
      ![
        'StoryAdd',
        'StoryRename',
        'StoryColor',
        'StoryDescription',
        'StoryReorder',
        'DeleteStory',
        'StorySortByColor',
        'ProjectMaximumPreparingIssues',
      ].includes(operation.kind)
    )
      return { kind: 'indeterminate' };
    try {
      const project = await dependencies.resolveProject(projectCode);
      if (project === null || project.story === null)
        return { kind: 'indeterminate' };
      if (operation.kind === 'ProjectMaximumPreparingIssues') {
        if (
          !operation.value ||
          operation.value.kind !== 'ProjectMaximumPreparingIssues'
        )
          return { kind: 'indeterminate' };
        const value = operation.value;
        if (!value || value.kind !== 'ProjectMaximumPreparingIssues')
          return { kind: 'indeterminate' };
        const readme =
          await dependencies.projectReadmeGateway.fetchReadme(project);
        return parseProjectReadmeConfig(readme ?? '')
          .maximumPreparingIssuesCount === value.maximumPreparingIssuesCount
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      }
      const live = await readLiveProject(
        dependencies.resolveProjectRepository(project.url),
        project,
      );
      if (
        operation.kind === 'StoryAdd' &&
        operation.value?.kind === 'StoryAdd'
      ) {
        const value = operation.value;
        return live.story.stories.some(
          (story) => story.name === value.storyName,
        )
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      }
      if (operation.kind === 'StorySortByColor')
        return sortFieldOptionsByColor(live.story.stories).every(
          (story, index) => story === live.story.stories[index],
        )
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      if (
        operation.kind === 'DeleteStory' &&
        operation.value?.kind === 'DeleteStory'
      ) {
        const value = operation.value;
        return live.story.stories.some(
          (story) => story.id === value.storyOptionId,
        )
          ? { kind: 'notApplied' }
          : { kind: 'applied' };
      }
      const optionId =
        operation.value && 'storyOptionId' in operation.value
          ? operation.value.storyOptionId
          : null;
      const option =
        typeof optionId === 'string'
          ? live.story.stories.find((story) => story.id === optionId)
          : undefined;
      if (!option) return { kind: 'notApplied' };
      if (
        operation.kind === 'StoryRename' &&
        operation.value?.kind === 'StoryRename'
      )
        return option.name === operation.value.newName
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      if (
        operation.kind === 'StoryColor' &&
        operation.value?.kind === 'StoryColor'
      )
        return option.color === operation.value.newColor
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      if (
        operation.kind === 'StoryDescription' &&
        operation.value?.kind === 'StoryDescription'
      )
        return option.description === operation.value.description
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      if (
        operation.kind === 'StoryReorder' &&
        operation.value?.kind === 'StoryReorder' &&
        typeof operation.value.targetStoryOptionId === 'string'
      ) {
        const value = operation.value;
        const targetIndex = live.story.stories.findIndex(
          (story) => story.id === value.targetStoryOptionId,
        );
        const optionIndex = live.story.stories.findIndex(
          (story) => story.id === option.id,
        );
        return optionIndex === targetIndex + (value.direction === 'up' ? 1 : -1)
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      }
      return { kind: 'indeterminate' };
    } catch (error) {
      console.error('Failed to judge the GitHub operation state:', error);
      return retryable();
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
) => ({
  fetchReadme: (project: Project) => {
    const owner = projectOwnerFromUrl(project.url);
    if (owner === null)
      throw new Error('cannot determine project owner from project URL');
    return functions.fetchProjectReadme(project.url, resolveGithubToken(owner));
  },
  updateReadme: (project: Project, readme: string) => {
    const owner = projectOwnerFromUrl(project.url);
    if (owner === null)
      throw new Error('cannot determine project owner from project URL');
    return functions.updateProjectV2Readme(
      project.id,
      readme,
      resolveGithubToken(owner),
    );
  },
});
