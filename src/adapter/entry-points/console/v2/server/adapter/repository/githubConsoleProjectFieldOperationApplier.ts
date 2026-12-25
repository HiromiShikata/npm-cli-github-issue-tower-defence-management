import type { Issue } from '../../../../../../../domain/entities/Issue';
import type { Project } from '../../../../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { StaleProjectItemError } from '../../../../../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import {
  GitHubRateLimitError,
  isTransientServerErrorStatus,
} from '../../../../../../../adapter/repositories/issue/githubRateLimitRetry';
import type {
  ConsoleOperation,
  ConsoleOperationOutcome,
  ConsoleOperationValue,
} from '../../domain/consoleOperation';
import type {
  ConsoleOperationApplicationState,
  ConsoleOperationKindApplier,
} from '../../usecase/adapter-interface/consoleOperationApplier';
import type { ConsoleProjectItemLocator } from '../../usecase/adapter-interface/consoleProjectItemLocator';

const kinds: readonly [
  'Status',
  'Story',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
] = [
  'Status',
  'Story',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
] as const;

type SupportedValue = Extract<
  ConsoleOperationValue,
  { kind: (typeof kinds)[number] }
>;

type ProjectItemRepository = Pick<
  IssueRepository,
  | 'get'
  | 'getProjectItemById'
  | 'updateStatus'
  | 'updateStory'
  | 'setIssueAgentField'
  | 'updateNextActionDate'
  | 'updateNextActionHour'
  | 'clearProjectField'
  | 'replaceDependedIssueUrlField'
  | 'createCommentByUrl'
  | 'getIssueOrPullRequestComments'
>;

export type GitHubConsoleProjectFieldOperationApplierDependencies = {
  projectItemLocator: ConsoleProjectItemLocator;
  resolveProject: {
    (projectCode: string): Promise<Project | null>;
    mockResolvedValue(value: Project | null): unknown;
  };
  projectRepository: Pick<ProjectRepository, 'getProject'>;
  resolveIssueRepository: (githubUrl: string) => ProjectItemRepository;
};

const isSupportedValue = (
  value: ConsoleOperationValue | undefined,
): value is SupportedValue =>
  value !== undefined &&
  (value.kind === 'Status' ||
    value.kind === 'Story' ||
    value.kind === 'Agent' ||
    value.kind === 'NextActionDate' ||
    value.kind === 'NextActionHour' ||
    value.kind === 'DependedIssue' ||
    value.kind === 'InTmuxByHuman');

const errorStatus = (error: unknown): number | null => {
  if (typeof error !== 'object' || error === null || !('status' in error))
    return null;
  const status = error.status;
  return typeof status === 'number' ? status : null;
};

const errorHeader = (error: unknown, name: string): string | null => {
  if (typeof error !== 'object' || error === null || !('headers' in error))
    return null;
  const headers = error.headers;
  if (headers instanceof Headers) return headers.get(name);
  if (typeof headers !== 'object' || headers === null) return null;
  if (!Object.keys(headers).every((key) => typeof key === 'string'))
    return null;
  const headerRecord: Record<string, unknown> = Object.fromEntries(
    Object.entries(headers),
  );
  if (!(name in headerRecord) && !(name.toLowerCase() in headerRecord))
    return null;
  const value = headerRecord[name] ?? headerRecord[name.toLowerCase()];
  return typeof value === 'string' ? value : null;
};

const isRetryableGitHubFailure = (error: unknown): boolean => {
  if (error instanceof GitHubRateLimitError) return true;
  if (error instanceof TypeError) return true;
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  const status = errorStatus(error);
  if (status !== null && isTransientServerErrorStatus(status)) return true;
  if (status === 429) return true;
  if (status === 403) {
    return (
      errorHeader(error, 'x-ratelimit-remaining') === '0' ||
      errorHeader(error, 'retry-after') !== null
    );
  }
  return false;
};

const itemStub = (
  url: string,
  projectItemId: string,
  isPullRequest: boolean,
): Issue => ({
  nameWithOwner: '',
  number: 0,
  title: '',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url,
  assignees: [],
  labels: [],
  org: '',
  repo: '',
  body: '',
  itemId: projectItemId,
  isPr: isPullRequest,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const optionIdByName = (
  options: ReadonlyArray<{ id: string; name: string }>,
  name: string,
): string | null =>
  options.find((option) => option.name.toLowerCase() === name.toLowerCase())
    ?.id ?? null;

const optionExists = (
  options: ReadonlyArray<{ id: string; name: string }>,
  optionId: string,
): boolean => options.some((option) => option.id === optionId);

const projectFieldExists = (
  project: Project,
  value: SupportedValue,
): boolean => {
  switch (value.kind) {
    case 'Status':
    case 'InTmuxByHuman':
      return true;
    case 'Story':
      return project.story !== null;
    case 'Agent':
      return project.agent !== null;
    case 'NextActionDate':
      return project.nextActionDate !== null;
    case 'NextActionHour':
      return project.nextActionHour !== null;
    case 'DependedIssue':
      return project.dependedIssueUrlSeparatedByComma !== null;
  }
};

const optionIdForValue = (
  project: Project,
  value: SupportedValue,
): string | null => {
  switch (value.kind) {
    case 'Status':
      return optionIdByName(project.status.statuses, value.statusName);
    case 'InTmuxByHuman':
      return optionIdByName(project.status.statuses, 'In Tmux by human');
    case 'Story':
      return value.storyOptionId === null
        ? ''
        : project.story === null ||
            !optionExists(project.story.stories, value.storyOptionId)
          ? null
          : value.storyOptionId;
    case 'Agent':
      return project.agent !== null &&
        optionExists(project.agent.options, value.agentOptionId)
        ? value.agentOptionId
        : null;
    case 'NextActionHour':
      return project.nextActionHour !== null &&
        project.nextActionHour.options.some(
          (option) => option.name === String(value.nextActionHour),
        )
        ? String(value.nextActionHour)
        : value.nextActionHour === null
          ? ''
          : null;
    case 'NextActionDate':
    case 'DependedIssue':
      return '';
  }
};

const fieldIdForValue = (
  project: Project,
  value: SupportedValue,
): string | null => {
  switch (value.kind) {
    case 'Status':
    case 'InTmuxByHuman':
      return project.status.fieldId;
    case 'Story':
      return project.story?.fieldId ?? null;
    case 'Agent':
      return project.agent?.fieldId ?? null;
    case 'NextActionDate':
      return project.nextActionDate?.fieldId ?? null;
    case 'NextActionHour':
      return project.nextActionHour?.fieldId ?? null;
    case 'DependedIssue':
      return project.dependedIssueUrlSeparatedByComma?.fieldId ?? null;
  }
};

const dateForValue = (value: string | null): Date | null =>
  value === null ? null : new Date(`${value}T00:00:00.000Z`);

const issueHasTarget = (issue: Issue, value: SupportedValue): boolean => {
  switch (value.kind) {
    case 'Status':
      return issue.status?.toLowerCase() === value.statusName.toLowerCase();
    case 'InTmuxByHuman':
      return issue.status?.toLowerCase() === 'in tmux by human';
    case 'Story':
      return issue.storyOptionId === value.storyOptionId;
    case 'Agent':
      return issue.agentOptionId === value.agentOptionId;
    case 'NextActionDate':
      return (
        (issue.nextActionDate?.toISOString().slice(0, 10) ?? null) ===
        value.nextActionDate
      );
    case 'NextActionHour':
      return issue.nextActionHour === value.nextActionHour;
    case 'DependedIssue': {
      const target = value.dependedIssueUrls;
      if (value.replaceExisting === false) {
        return target.every((url) => issue.dependedIssueUrls.includes(url));
      }
      return (
        issue.dependedIssueUrls.length === target.length &&
        target.every((url) => issue.dependedIssueUrls.includes(url))
      );
    }
  }
};

const isOperationCommentPresent = async (
  repository: ProjectItemRepository,
  url: string,
  operationId: string,
): Promise<boolean> => {
  const comments = await repository.getIssueOrPullRequestComments(url);
  const marker = `<!-- console-operation:${operationId} -->`;
  return comments.some((comment) => comment.body.includes(marker));
};

export const createGitHubConsoleProjectFieldOperationApplier = (
  dependencies: GitHubConsoleProjectFieldOperationApplierDependencies,
): ConsoleOperationKindApplier => {
  const locate = async (projectCode: string, operation: ConsoleOperation) => {
    if (operation.projectItemId === null) {
      throw new Error(
        `Missing project item for operation ${operation.operationId}`,
      );
    }
    const location = await dependencies.projectItemLocator.locate(
      projectCode,
      operation.projectItemId,
    );
    if (location.kind === 'unknownProject') {
      throw new Error(
        `Unknown project ${projectCode} for operation ${operation.operationId}`,
      );
    }
    if (location.kind === 'unknownItem') return null;
    return { ...location.location, projectItemId: operation.projectItemId };
  };

  const resolve = async (projectCode: string, operation: ConsoleOperation) => {
    const project = await dependencies.resolveProject(projectCode);
    if (project === null) {
      throw new Error(
        `Unknown project ${projectCode} for operation ${operation.operationId}`,
      );
    }
    return project;
  };

  const applySupported = async (
    projectCode: string,
    operation: ConsoleOperation,
    value: SupportedValue,
  ): Promise<ConsoleOperationOutcome> => {
    const location = await locate(projectCode, operation);
    if (location === null)
      return { kind: 'rejected', reason: 'projectItemNotFound' };
    const project = await resolve(projectCode, operation);
    if (!projectFieldExists(project, value)) {
      return { kind: 'rejected', reason: 'projectFieldNotFound' };
    }
    const optionId = optionIdForValue(project, value);
    if (optionId === null) {
      await dependencies.projectRepository.getProject(project.id);
      return { kind: 'rejected', reason: 'projectFieldOptionNotFound' };
    }
    const repository = dependencies.resolveIssueRepository(location.url);
    const reference = await repository.getProjectItemById(
      location.projectItemId,
    );
    if (reference === null || reference.projectId !== project.id) {
      return { kind: 'rejected', reason: 'projectItemNotFound' };
    }
    const issue = await repository.get(location.url, project);
    if (issue === null || issue.itemId !== location.projectItemId) {
      return { kind: 'rejected', reason: 'projectItemNotFound' };
    }
    try {
      switch (value.kind) {
        case 'Status':
        case 'InTmuxByHuman': {
          if (value.kind === 'Status' && value.commentBody !== null) {
            const markerPresent = await isOperationCommentPresent(
              repository,
              location.url,
              operation.operationId,
            );
            if (!markerPresent) {
              await repository.createCommentByUrl(
                location.url,
                `${value.commentBody}\n\n<!-- console-operation:${operation.operationId} -->`,
              );
            }
          }
          await repository.updateStatus(
            project,
            itemStub(
              location.url,
              location.projectItemId,
              location.isPullRequest,
            ),
            optionId,
          );
          break;
        }
        case 'Story':
          if (project.story === null)
            throw new Error('Story field disappeared');
          if (value.storyOptionId === null) {
            const fieldId = fieldIdForValue(project, value);
            if (fieldId === null) throw new Error('Story field disappeared');
            await repository.clearProjectField(
              project,
              fieldId,
              itemStub(
                location.url,
                location.projectItemId,
                location.isPullRequest,
              ),
            );
          } else {
            await repository.updateStory(
              { ...project, story: project.story },
              itemStub(
                location.url,
                location.projectItemId,
                location.isPullRequest,
              ),
              value.storyOptionId,
            );
          }
          break;
        case 'Agent': {
          const result = await repository.setIssueAgentField(
            location.url,
            project,
            value.agentOptionId,
          );
          if (result === 'skipped')
            return { kind: 'rejected', reason: 'projectItemNotFound' };
          break;
        }
        case 'NextActionDate':
          if (value.nextActionDate === null) {
            const fieldId = fieldIdForValue(project, value);
            if (fieldId === null)
              throw new Error('Next action date field disappeared');
            await repository.clearProjectField(
              project,
              fieldId,
              itemStub(
                location.url,
                location.projectItemId,
                location.isPullRequest,
              ),
            );
          } else {
            const date = dateForValue(value.nextActionDate);
            if (date === null) throw new Error('Next action date disappeared');
            await repository.updateNextActionDate(
              location.url,
              project,
              date,
              location.projectItemId,
            );
          }
          break;
        case 'NextActionHour':
          if (project.nextActionHour === null)
            throw new Error('Next action hour field disappeared');
          if (value.nextActionHour === null) {
            const fieldId = fieldIdForValue(project, value);
            if (fieldId === null)
              throw new Error('Next action hour field disappeared');
            await repository.clearProjectField(
              project,
              fieldId,
              itemStub(
                location.url,
                location.projectItemId,
                location.isPullRequest,
              ),
            );
          } else {
            await repository.updateNextActionHour(
              { ...project, nextActionHour: project.nextActionHour },
              itemStub(
                location.url,
                location.projectItemId,
                location.isPullRequest,
              ),
              value.nextActionHour,
            );
          }
          break;
        case 'DependedIssue': {
          const current =
            value.replaceExisting === false ? issue.dependedIssueUrls : [];
          const urls = [...new Set([...current, ...value.dependedIssueUrls])];
          await repository.replaceDependedIssueUrlField(
            project,
            itemStub(
              location.url,
              location.projectItemId,
              location.isPullRequest,
            ),
            urls.length === 0 ? null : urls.join(','),
          );
          break;
        }
      }
      return { kind: 'applied' };
    } catch (error: unknown) {
      if (error instanceof StaleProjectItemError) {
        return { kind: 'rejected', reason: 'projectItemNotFound' };
      }
      if (isRetryableGitHubFailure(error)) {
        return { kind: 'retryable', reason: 'githubRequestFailed' };
      }
      const refreshedProject = await dependencies.projectRepository.getProject(
        project.id,
      );
      if (
        refreshedProject !== null &&
        projectFieldExists(refreshedProject, value) &&
        optionIdForValue(refreshedProject, value) === null
      ) {
        return { kind: 'rejected', reason: 'projectFieldOptionNotFound' };
      }
      throw error;
    }
  };

  const readApplicationState = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationApplicationState> => {
    if (!isSupportedValue(operation.value)) return { kind: 'unreadable' };
    try {
      const location = await locate(projectCode, operation);
      if (location === null) return { kind: 'notApplied' };
      const project = await resolve(projectCode, operation);
      if (
        !projectFieldExists(project, operation.value) ||
        optionIdForValue(project, operation.value) === null
      ) {
        return { kind: 'notApplied' };
      }
      const repository = dependencies.resolveIssueRepository(location.url);
      const reference = await repository.getProjectItemById(
        location.projectItemId,
      );
      if (reference === null || reference.projectId !== project.id)
        return { kind: 'notApplied' };
      const issue = await repository.get(location.url, project);
      if (issue === null || issue.itemId !== location.projectItemId)
        return { kind: 'notApplied' };
      if (!issueHasTarget(issue, operation.value))
        return { kind: 'notApplied' };
      if (
        operation.value.kind === 'Status' &&
        operation.value.commentBody !== null
      ) {
        return (await isOperationCommentPresent(
          repository,
          location.url,
          operation.operationId,
        ))
          ? { kind: 'applied' }
          : { kind: 'notApplied' };
      }
      return { kind: 'applied' };
    } catch (error: unknown) {
      if (isRetryableGitHubFailure(error)) return { kind: 'unreadable' };
      throw error;
    }
  };

  return {
    kinds,
    apply: async (projectCode, operation) => {
      if (!isSupportedValue(operation.value)) {
        return { kind: 'unsupportedKind', operationKind: operation.kind };
      }
      try {
        return await applySupported(projectCode, operation, operation.value);
      } catch (error: unknown) {
        if (isRetryableGitHubFailure(error)) {
          return { kind: 'retryable', reason: 'githubRequestFailed' };
        }
        throw error;
      }
    },
    readApplicationState,
  };
};
