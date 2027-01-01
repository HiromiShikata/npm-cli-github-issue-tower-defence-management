import YAML from 'yaml';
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
import { fetchGithubGraphql } from '../../../../../../repositories/githubGraphqlClient';
import type { ConsoleStoryWriteExclusively } from './githubConsoleOperationApplierContext';
import {
  ConsoleV2StoryWriteOvertakenByV1Error,
  type ConsoleV2StoryWriteSend,
} from './consoleV2StoryWriteQueue';
import type {
  ConsoleOperationApplicationState,
  ConsoleOperationKindApplier,
} from '../../usecase/adapter-interface/consoleOperationApplier';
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const storyWriteAttemptLimit = 2;
const storyGithubRequestLimitMilliseconds = 15_000;

class StoryListNotConfirmedError extends Error {
  constructor(projectId: string) {
    super(
      `story option list written to project ${projectId} is missing the change after read back`,
    );
    this.name = 'StoryListNotConfirmedError';
  }
}

class StoryGithubRequestTimedOutError extends Error {
  constructor() {
    super(
      `GitHub story request did not answer within ${storyGithubRequestLimitMilliseconds} ms`,
    );
    this.name = 'StoryGithubRequestTimedOutError';
  }
}

export type ConsoleProjectOperationApplierDependencies = {
  resolveProject: (projectCode: string) => Promise<Project | null>;
  isProjectCodeConfigured: (projectCode: string) => boolean;
  resolveProjectRepository: (
    projectUrl: string,
  ) => Pick<ProjectRepository, 'getProject' | 'updateStoryList'>;
  resolveContentRepository: (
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
  repositoryNameWithOwner: string;
  projectReadmeGateway: {
    fetchReadme: (project: Project) => Promise<string | null>;
    updateReadme: (project: Project, readme: string) => Promise<void>;
  };
  timerSettingsStore: {
    read: () => ConsoleTimeTrackingSettings | null;
    write: (settings: ConsoleTimeTrackingSettings) => void;
  };
  runStoryWriteExclusively: ConsoleStoryWriteExclusively;
  onProjectStoriesChanged: (
    projectCode: string,
    project: Project,
  ) => Promise<void>;
};

const withStoryGithubRequestLimit = <T>(request: Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new StoryGithubRequestTimedOutError()),
      storyGithubRequestLimitMilliseconds,
    );
    request.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(
          error instanceof Error
            ? error
            : new Error('GitHub story request failed', { cause: error }),
        );
      },
    );
  });
const withStoryRepositoryRequestLimits = <R extends object>(repository: R): R =>
  new Proxy(repository, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== 'function') return value;
      if (
        property === 'updateStoryOptionColor' ||
        property === 'updateIssue' ||
        property === 'closeIssueByUrl' ||
        property === 'clearProjectField' ||
        property === 'updateStoryList'
      )
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
      return (...args: unknown[]) =>
        withStoryGithubRequestLimit(
          Promise.resolve(Reflect.apply(value, target, args)),
        );
    },
  });

const rejected = (reason: RejectionReason): ConsoleOperationOutcome => ({
  kind: 'rejected',
  reason,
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
const issueProxyUrl = (
  _project: Project,
  repositoryNameWithOwner: string,
): string => `https://github.com/${repositoryNameWithOwner}/issues/0`;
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
const sameStoryContent = (
  live: FieldOption[],
  intended: StoryListEntry[],
): boolean =>
  live.length === intended.length &&
  intended.every(
    (expected, index) =>
      live[index].name === expected.name &&
      live[index].color === expected.color &&
      live[index].description === expected.description,
  );
const updateStoryList = async (
  dependencies: ConsoleProjectOperationApplierDependencies,
  project: ProjectWithStory,
  stories: StoryListEntry[],
  sendStoryWrite: ConsoleV2StoryWriteSend,
): Promise<ProjectWithStory> => {
  try {
    const repository = dependencies.resolveProjectRepository(project.url);
    await withStoryGithubRequestLimit(
      sendStoryWrite(() => repository.updateStoryList(project, stories)),
    );
  } catch (error) {
    if (error instanceof ConsoleV2StoryWriteOvertakenByV1Error) throw error;
    const readBack = await readLiveProject(dependencies, project);
    if (readBack !== null && sameStoryContent(readBack.story.stories, stories))
      return readBack;
    throw error;
  }
  const readBack = await readLiveProject(dependencies, project);
  if (readBack === null || !sameStoryContent(readBack.story.stories, stories)) {
    throw new StoryListNotConfirmedError(project.id);
  }
  return readBack;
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
  sendStoryWrite: ConsoleV2StoryWriteSend,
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
        if (
          live.story.stories.some(
            (story) =>
              story.name === storyAddValue.storyName &&
              story.color === storyAddValue.color,
          )
        )
          return { kind: 'applied' };
        updated = await updateStoryList(
          dependencies,
          live,
          buildStoryListWithNew(
            live.story.stories,
            storyAddValue.storyName,
            storyAddValue.color,
          ),
          sendStoryWrite,
        );
        break;
      }
      case 'StorySortByColor': {
        if (!hasValueKind(operation, 'StorySortByColor'))
          return rejected('operationValueInvalid');
        const sorted = sortFieldOptionsByColor(live.story.stories);
        if (sameList(sorted, live.story.stories)) return { kind: 'applied' };
        updated = await updateStoryList(
          dependencies,
          live,
          sorted,
          sendStoryWrite,
        );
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
        updated = await updateStoryList(
          dependencies,
          live,
          stories,
          sendStoryWrite,
        );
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
        const storyOptionExists = live.story.stories.some(
          (story) => story.id === deleteStoryValue.storyOptionId,
        );
        const issueRepository = dependencies.resolveContentRepository(
          issueProxyUrl(live, dependencies.repositoryNameWithOwner),
        );
        const [cachedMap, allIssues] = await Promise.all([
          issueRepository.getStoryObjectMap(project),
          issueRepository.getAllIssues(live.id, { refresh: true }),
        ]);
        const freshMap = buildStoryObjectMap({
          project: live,
          issues: allIssues.issues,
        });
        const object =
          (allIssues.issues.length > 0
            ? freshMap.get(deleteStoryValue.storyOptionId)
            : undefined) ?? cachedMap.get(deleteStoryValue.storyOptionId);
        const storyIssue =
          object?.storyIssue ??
          allIssues.issues.find(
            (issue) =>
              issue.storyOptionId === deleteStoryValue.storyOptionId &&
              (issue.labels ?? []).includes('story'),
          ) ??
          null;
        const affectedIssues =
          object?.issues ??
          allIssues.issues.filter(
            (issue) => issue.storyOptionId === deleteStoryValue.storyOptionId,
          );
        if (
          !storyOptionExists &&
          storyIssue === null &&
          affectedIssues.length === 0
        )
          return rejected('storyOptionNotFound');
        let cleanupFailed = false;
        if (storyOptionExists)
          updated = await updateStoryList(
            dependencies,
            live,
            live.story.stories.filter(
              (story) => story.id !== deleteStoryValue.storyOptionId,
            ),
            sendStoryWrite,
          );
        if (storyIssue !== null) {
          try {
            await issueRepository.closeIssueByUrl(storyIssue.url, 'completed');
          } catch (error) {
            cleanupFailed = true;
            console.error('Failed to close story issue after deletion:', error);
          }
        }
        for (const task of affectedIssues) {
          if (!task.isClosed && !task.isPr) {
            try {
              await issueRepository.clearProjectField(
                live,
                live.story.fieldId,
                task,
              );
            } catch (error) {
              cleanupFailed = true;
              console.error(
                'Failed to clear story field after deletion:',
                error,
              );
            }
          }
        }
        if (cleanupFailed) return retryableOutcome();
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
        const storyAlreadyRenamed = live.story.stories.some(
          (story) =>
            story.id === storyRenameValue.storyOptionId &&
            story.name === storyRenameValue.newName,
        );
        if (!storyAlreadyRenamed)
          updated = await updateStoryList(
            dependencies,
            live,
            live.story.stories.map((story) =>
              story.id === storyRenameValue.storyOptionId
                ? { ...story, name: storyRenameValue.newName }
                : story,
            ),
            sendStoryWrite,
          );
        let cleanupFailed = false;
        try {
          const issueRepository = dependencies.resolveContentRepository(
            issueProxyUrl(live, dependencies.repositoryNameWithOwner),
          );
          const object = (await issueRepository.getStoryObjectMap(live)).get(
            storyRenameValue.storyOptionId,
          );
          if (
            object?.storyIssue !== null &&
            object?.storyIssue !== undefined &&
            object.storyIssue.title !== storyRenameValue.newName
          )
            await issueRepository.updateIssue({
              ...object.storyIssue,
              title: storyRenameValue.newName,
            });
        } catch (error) {
          cleanupFailed = true;
          console.error('Failed to rename story issue:', error);
        }
        if (cleanupFailed) return retryableOutcome();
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
        const newColor: FieldOption['color'] = storyColorValue.newColor;
        if (
          !live.story.stories.some(
            (story) => story.id === storyColorValue.storyOptionId,
          )
        )
          return rejected('storyOptionNotFound');
        if (
          live.story.stories.some(
            (story) =>
              story.id === storyColorValue.storyOptionId &&
              story.color === storyColorValue.newColor,
          )
        )
          return { kind: 'applied' };
        const issueRepository = dependencies.resolveContentRepository(
          issueProxyUrl(live, dependencies.repositoryNameWithOwner),
        );
        await withStoryGithubRequestLimit(
          sendStoryWrite(() =>
            issueRepository.updateStoryOptionColor(
              live,
              storyColorValue.storyOptionId,
              newColor,
            ),
          ),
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
        if (
          live.story.stories.some(
            (story) =>
              story.id === storyDescriptionValue.storyOptionId &&
              story.description === storyDescriptionValue.description,
          )
        )
          return { kind: 'applied' };
        updated = await updateStoryList(
          dependencies,
          live,
          live.story.stories.map((story) =>
            story.id === storyDescriptionValue.storyOptionId
              ? { ...story, description: storyDescriptionValue.description }
              : story,
          ),
          sendStoryWrite,
        );
        break;
      }
    }
    await notifyStoriesChanged(dependencies, projectCode, updated);
    return { kind: 'applied' };
  } catch (error) {
    if (error instanceof ConsoleV2StoryWriteOvertakenByV1Error) throw error;
    if (error instanceof StoryGithubRequestTimedOutError)
      return retryableOutcome();
    if (error instanceof StoryListNotConfirmedError) throw error;
    console.error('GitHub story operation failed:', error);
    return retryableOutcome();
  }
};

const applyStoryOperationUntilConfirmed = async (
  dependencies: ConsoleProjectOperationApplierDependencies,
  projectCode: string,
  project: Project,
  operation: ConsoleOperation,
  sendStoryWrite: ConsoleV2StoryWriteSend,
  v1StoryRequestFollowedStoryWrite: () => boolean,
): Promise<ConsoleOperationOutcome> => {
  for (let attempt = 1; attempt <= storyWriteAttemptLimit; attempt += 1) {
    try {
      return await applyStoryOperation(
        dependencies,
        projectCode,
        project,
        operation,
        sendStoryWrite,
      );
    } catch (error) {
      if (!(error instanceof StoryListNotConfirmedError)) throw error;
      if (
        operation.kind !== 'DeleteStory' &&
        v1StoryRequestFollowedStoryWrite()
      ) {
        const changed = await readLiveProject(dependencies, project);
        if (changed !== null)
          await notifyStoriesChanged(dependencies, projectCode, changed);
        return { kind: 'applied' };
      }
      console.error(
        `GitHub story write attempt ${attempt} of ${storyWriteAttemptLimit} was not confirmed:`,
        error,
      );
    }
  }
  return retryableOutcome();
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
): ConsoleOperationKindApplier => {
  if (
    typeof dependencies.repositoryNameWithOwner !== 'string' ||
    dependencies.repositoryNameWithOwner.trim() === ''
  )
    throw new Error('repository name with owner is required');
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
          const settings = {
            timerMode: operation.value.timerMode,
            projectMinutes: operation.value.projectMinutes,
          };
          if (
            equalTimerSettings(dependencies.timerSettingsStore.read(), settings)
          )
            return { kind: 'applied' };
          dependencies.timerSettingsStore.write(settings);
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
          const current = parseProjectReadmeConfig(
            readme ?? '',
          ).maximumPreparingIssuesCount;
          if (current !== operation.value.maximumPreparingIssuesCount)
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
          const storyDependencies: ConsoleProjectOperationApplierDependencies =
            {
              ...dependencies,
              resolveProjectRepository: (projectUrl) =>
                withStoryRepositoryRequestLimits(
                  dependencies.resolveProjectRepository(projectUrl),
                ),
              resolveContentRepository: (issueUrl) =>
                withStoryRepositoryRequestLimits(
                  dependencies.resolveContentRepository(issueUrl),
                ),
            };
          return await dependencies.runStoryWriteExclusively(
            (sendStoryWrite, v1StoryRequestFollowedStoryWrite) =>
              applyStoryOperationUntilConfirmed(
                storyDependencies,
                projectCode,
                project,
                operation,
                sendStoryWrite,
                v1StoryRequestFollowedStoryWrite,
              ),
          );
        } catch (error) {
          if (error instanceof ConsoleV2StoryWriteOvertakenByV1Error)
            throw error;
          console.error('GitHub story operation queue failed:', error);
          return retryableOutcome();
        }
    }
  };

  const readApplicationState = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationApplicationState> => {
    switch (operation.kind) {
      case 'TimerSettings':
        if (!hasValueKind(operation, 'TimerSettings'))
          return { kind: 'unreadable' };
        try {
          return equalTimerSettings(
            dependencies.timerSettingsStore.read(),
            operation.value,
          )
            ? { kind: 'applied' }
            : { kind: 'notApplied' };
        } catch (error) {
          console.error('Failed to read console timer settings:', error);
          return { kind: 'unreadable' };
        }
      case 'ProjectMaximumPreparingIssues':
        if (!hasValueKind(operation, 'ProjectMaximumPreparingIssues'))
          return { kind: 'unreadable' };
        try {
          const project = await dependencies.resolveProject(projectCode);
          if (project === null) return { kind: 'unreadable' };
          const readme =
            await dependencies.projectReadmeGateway.fetchReadme(project);
          return parseProjectReadmeConfig(readme ?? '')
            .maximumPreparingIssuesCount ===
            operation.value.maximumPreparingIssuesCount
            ? { kind: 'applied' }
            : { kind: 'notApplied' };
        } catch (error) {
          console.error('Failed to judge the project README operation:', error);
          return { kind: 'unreadable' };
        }
      default:
        if (!isStoryKind(operation.kind)) return { kind: 'unreadable' };
        try {
          const project = await dependencies.resolveProject(projectCode);
          if (project === null || project.story === null)
            return { kind: 'unreadable' };
          const live = await readLiveProject(dependencies, project);
          if (live === null) return { kind: 'unreadable' };
          switch (operation.kind) {
            case 'StoryAdd': {
              if (!hasValueKind(operation, 'StoryAdd'))
                return { kind: 'unreadable' };
              const storyAddValue = operation.value;
              return live.story.stories.some(
                (story) => story.name === storyAddValue.storyName,
              )
                ? { kind: 'applied' }
                : { kind: 'notApplied' };
            }
            case 'StorySortByColor': {
              if (!hasValueKind(operation, 'StorySortByColor'))
                return { kind: 'unreadable' };
              return sameList(
                sortFieldOptionsByColor(live.story.stories),
                live.story.stories,
              )
                ? { kind: 'applied' }
                : { kind: 'notApplied' };
            }
            case 'DeleteStory': {
              if (!hasValueKind(operation, 'DeleteStory'))
                return { kind: 'unreadable' };
              const deleteStoryValue = operation.value;
              if (
                live.story.stories.some(
                  (story) => story.id === deleteStoryValue.storyOptionId,
                )
              )
                return { kind: 'notApplied' };
              const issueRepository = dependencies.resolveContentRepository(
                issueProxyUrl(live, dependencies.repositoryNameWithOwner),
              );
              const allIssues = await issueRepository.getAllIssues(live.id, {
                refresh: true,
              });
              return allIssues.issues.some(
                (issue) =>
                  issue.storyOptionId === deleteStoryValue.storyOptionId &&
                  !issue.isClosed &&
                  !issue.isPr,
              )
                ? { kind: 'notApplied' }
                : { kind: 'applied' };
            }
            case 'StoryRename': {
              if (!hasValueKind(operation, 'StoryRename'))
                return { kind: 'unreadable' };
              const storyRenameValue = operation.value;
              const option = live.story.stories.find(
                (story) => story.id === storyRenameValue.storyOptionId,
              );
              if (
                option === undefined ||
                option.name !== storyRenameValue.newName
              )
                return { kind: 'notApplied' };
              const issueRepository = dependencies.resolveContentRepository(
                issueProxyUrl(live, dependencies.repositoryNameWithOwner),
              );
              const allIssues = await issueRepository.getAllIssues(live.id, {
                refresh: true,
              });
              return allIssues.issues.some(
                (issue) =>
                  issue.storyOptionId === storyRenameValue.storyOptionId &&
                  (issue.labels ?? []).includes('story') &&
                  !issue.isClosed &&
                  issue.title !== storyRenameValue.newName,
              )
                ? { kind: 'notApplied' }
                : { kind: 'applied' };
            }
            case 'StoryColor': {
              if (!hasValueKind(operation, 'StoryColor'))
                return { kind: 'unreadable' };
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
                return { kind: 'unreadable' };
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
                return { kind: 'unreadable' };
              if (operation.value.targetStoryOptionId === null)
                return { kind: 'unreadable' };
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
          return { kind: 'unreadable' };
        }
    }
  };
  return {
    kinds: [
      'StoryAdd',
      'StoryRename',
      'StoryColor',
      'StoryDescription',
      'StoryReorder',
      'StorySortByColor',
      'DeleteStory',
      'TimerSettings',
      'ProjectMaximumPreparingIssues',
    ],
    apply,
    readApplicationState,
  };
};

const parseProjectReadmeConfig = (
  readme: string,
): { maximumPreparingIssuesCount?: number } => {
  const match =
    /<details>\s*<summary>config<\/summary>([\s\S]*?)<\/details>/i.exec(readme);
  if (!match) return {};
  const parsed: unknown = YAML.parse(match[1].trim());
  if (!isRecord(parsed)) return {};
  return typeof parsed.maximumPreparingIssuesCount === 'number'
    ? { maximumPreparingIssuesCount: parsed.maximumPreparingIssuesCount }
    : {};
};

const setProjectReadmeMaxPreparingIssuesCount = (
  readme: string,
  count: number,
): string => {
  const match =
    /(<details>\s*<summary>config<\/summary>)([\s\S]*?)(<\/details>)/i.exec(
      readme,
    );
  if (!match) {
    return `${readme}\n<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: ${count}\n</details>\n`;
  }
  const parsed: unknown = YAML.parse(match[2].trim());
  const config = isRecord(parsed) ? parsed : {};
  config.maximumPreparingIssuesCount = count;
  return readme.replace(
    /(<details>\s*<summary>config<\/summary>)([\s\S]*?)(<\/details>)/i,
    `${match[1]}\n${YAML.stringify(config).trimEnd()}\n${match[3]}`,
  );
};

const fetchProjectReadme = async (
  projectUrl: string,
  token: string,
): Promise<string | null> => {
  const parts = projectUrl.split('/');
  const owner = parts[parts.length - 3];
  const number = Number(parts[parts.length - 1]);
  const response = await fetchGithubGraphql({
    ghToken: token,
    query: `query ProjectReadme($owner: String!, $number: Int!) { organization(login: $owner) { projectV2(number: $number) { readme } } user(login: $owner) { projectV2(number: $number) { readme } } }`,
    variables: { owner, number },
  });
  if (!response.ok)
    throw new Error(`GraphQL request failed: HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!isRecord(body) || !isRecord(body.data))
    throw new Error('GitHub GraphQL response has an unexpected shape');
  const data = body.data;
  const organization = isRecord(data.organization) ? data.organization : null;
  const user = isRecord(data.user) ? data.user : null;
  const organizationProject =
    organization && isRecord(organization.projectV2)
      ? organization.projectV2
      : null;
  const userProject = user && isRecord(user.projectV2) ? user.projectV2 : null;
  const readme = organizationProject?.readme ?? userProject?.readme;
  if (typeof readme === 'string' || readme === null) return readme;
  throw new Error('GitHub GraphQL response did not resolve the project README');
};

const updateProjectV2Readme = async (
  projectId: string,
  readme: string,
  token: string,
): Promise<void> => {
  const response = await fetchGithubGraphql({
    ghToken: token,
    query: `mutation UpdateProjectV2Readme($projectId: ID!, $readme: String!) { updateProjectV2(input: { projectId: $projectId, readme: $readme }) { projectV2 { id } } }`,
    variables: { projectId, readme },
  });
  if (!response.ok)
    throw new Error(`Failed to update project README: HTTP ${response.status}`);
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
