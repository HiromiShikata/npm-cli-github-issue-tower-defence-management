import type { Issue } from '../../../../../../../domain/entities/Issue';
import type { Project } from '../../../../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { StaleProjectItemError } from '../../../../../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import {
  GitHubRateLimitError,
  isTransientServerErrorStatus,
} from '../../../../../../../adapter/repositories/issue/githubRateLimitRetry';
import { HTTPError, TimeoutError } from 'ky';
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

const kinds = [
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
  resolveProject: (projectCode: string) => Promise<Project | null>;
  projectRepository: Pick<ProjectRepository, 'getProject'>;
  resolveIssueRepository: (githubUrl: string) => ProjectItemRepository;
};

type Location = { url: string; isPullRequest: boolean; projectItemId: string };
type ResolvedTarget =
  | {
      kind: 'Status' | 'InTmuxByHuman';
      project: Project;
      fieldId: string;
      optionId: string;
      commentBody: string | null;
    }
  | {
      kind: 'Story';
      project: Project & { story: NonNullable<Project['story']> };
      fieldId: string;
      optionId: string | null;
    }
  | {
      kind: 'Agent';
      project: Project & { agent: NonNullable<Project['agent']> };
      fieldId: string;
      optionId: string;
    }
  | {
      kind: 'NextActionDate';
      project: Project;
      fieldId: string;
      nextActionDate: string | null;
    }
  | {
      kind: 'NextActionHour';
      project: Project & {
        nextActionHour: NonNullable<Project['nextActionHour']>;
      };
      fieldId: string;
      nextActionHour: number | null;
    }
  | {
      kind: 'DependedIssue';
      project: Project;
      fieldId: string;
      dependedIssueUrls: string[];
      replaceExisting: boolean;
    };
type TargetResolution =
  | { kind: 'resolved'; target: ResolvedTarget }
  | { kind: 'projectFieldNotFound' }
  | { kind: 'projectFieldOptionNotFound' };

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

const isRetryableGitHubFailure = (error: unknown): boolean => {
  if (error instanceof GitHubRateLimitError || error instanceof TimeoutError)
    return true;
  if (error instanceof TypeError) return error.message === 'fetch failed';
  if (!(error instanceof HTTPError)) return false;
  const status = error.response.status;
  return (
    isTransientServerErrorStatus(status) ||
    status === 429 ||
    (status === 403 &&
      (error.response.headers.get('x-ratelimit-remaining') === '0' ||
        error.response.headers.has('retry-after')))
  );
};

const itemStub = (location: Location): Issue => ({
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
  url: location.url,
  assignees: [],
  labels: [],
  org: '',
  repo: '',
  body: '',
  itemId: location.projectItemId,
  isPr: location.isPullRequest,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});
const optionId = (
  options: ReadonlyArray<{ id: string; name: string }>,
  name: string,
): string | null =>
  options.find((option) => option.name.toLowerCase() === name.toLowerCase())
    ?.id ?? null;
const hasOption = (
  options: ReadonlyArray<{ id: string; name: string }>,
  id: string,
): boolean => options.some((option) => option.id === id);

const resolveTarget = (
  project: Project,
  value: SupportedValue,
): TargetResolution => {
  switch (value.kind) {
    case 'Status': {
      const id = optionId(project.status.statuses, value.statusName);
      return id === null
        ? { kind: 'projectFieldOptionNotFound' }
        : {
            kind: 'resolved',
            target: {
              kind: value.kind,
              project,
              fieldId: project.status.fieldId,
              optionId: id,
              commentBody: value.kind === 'Status' ? value.commentBody : null,
            },
          };
    }
    case 'InTmuxByHuman': {
      const id = optionId(project.status.statuses, 'In Tmux by human');
      return id === null
        ? { kind: 'projectFieldOptionNotFound' }
        : {
            kind: 'resolved',
            target: {
              kind: value.kind,
              project,
              fieldId: project.status.fieldId,
              optionId: id,
              commentBody: null,
            },
          };
    }
    case 'Story':
      if (project.story === null) return { kind: 'projectFieldNotFound' };
      if (
        value.storyOptionId !== null &&
        !hasOption(project.story.stories, value.storyOptionId)
      )
        return { kind: 'projectFieldOptionNotFound' };
      return {
        kind: 'resolved',
        target: {
          kind: value.kind,
          project: { ...project, story: project.story },
          fieldId: project.story.fieldId,
          optionId: value.storyOptionId,
        },
      };
    case 'Agent':
      if (project.agent === null) return { kind: 'projectFieldNotFound' };
      return hasOption(project.agent.options, value.agentOptionId)
        ? {
            kind: 'resolved',
            target: {
              kind: value.kind,
              project: { ...project, agent: project.agent },
              fieldId: project.agent.fieldId,
              optionId: value.agentOptionId,
            },
          }
        : { kind: 'projectFieldOptionNotFound' };
    case 'NextActionDate':
      return project.nextActionDate === null
        ? { kind: 'projectFieldNotFound' }
        : {
            kind: 'resolved',
            target: {
              kind: value.kind,
              project,
              fieldId: project.nextActionDate.fieldId,
              nextActionDate: value.nextActionDate,
            },
          };
    case 'NextActionHour':
      return project.nextActionHour === null
        ? { kind: 'projectFieldNotFound' }
        : {
            kind: 'resolved',
            target: {
              kind: value.kind,
              project: { ...project, nextActionHour: project.nextActionHour },
              fieldId: project.nextActionHour.fieldId,
              nextActionHour: value.nextActionHour,
            },
          };
    case 'DependedIssue':
      return project.dependedIssueUrlSeparatedByComma === null
        ? { kind: 'projectFieldNotFound' }
        : {
            kind: 'resolved',
            target: {
              kind: value.kind,
              project,
              fieldId: project.dependedIssueUrlSeparatedByComma.fieldId,
              dependedIssueUrls: value.dependedIssueUrls,
              replaceExisting: value.replaceExisting !== false,
            },
          };
  }
};

const locate = async (
  dependencies: GitHubConsoleProjectFieldOperationApplierDependencies,
  projectCode: string,
  operation: ConsoleOperation,
): Promise<Location | null> => {
  if (operation.projectItemId === null)
    throw new Error(
      `Missing project item for operation ${operation.operationId}`,
    );
  const result = await dependencies.projectItemLocator.locate(
    projectCode,
    operation.projectItemId,
  );
  if (result.kind === 'unknownProject')
    throw new Error(
      `Unknown project ${projectCode} for operation ${operation.operationId}`,
    );
  if (result.kind === 'unknownItem') return null;
  return {
    url: result.location.url,
    isPullRequest: result.location.isPullRequest,
    projectItemId: operation.projectItemId,
  };
};
const resolveProject = async (
  dependencies: GitHubConsoleProjectFieldOperationApplierDependencies,
  projectCode: string,
  operation: ConsoleOperation,
): Promise<Project> => {
  const project = await dependencies.resolveProject(projectCode);
  if (project === null)
    throw new Error(
      `Unknown project ${projectCode} for operation ${operation.operationId}`,
    );
  return project;
};
const dateValue = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const hasTarget = (issue: Issue, value: SupportedValue): boolean => {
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
    case 'DependedIssue':
      return value.replaceExisting === false
        ? value.dependedIssueUrls.every((url) =>
            issue.dependedIssueUrls.includes(url),
          )
        : issue.dependedIssueUrls.length === value.dependedIssueUrls.length &&
            value.dependedIssueUrls.every((url) =>
              issue.dependedIssueUrls.includes(url),
            );
  }
};
const hasMarker = async (
  repository: ProjectItemRepository,
  url: string,
  operationId: string,
): Promise<boolean> =>
  (await repository.getIssueOrPullRequestComments(url)).some((comment) =>
    comment.body.includes(`<!-- console-operation:${operationId} -->`),
  );

export const createGitHubConsoleProjectFieldOperationApplier = (
  dependencies: GitHubConsoleProjectFieldOperationApplierDependencies,
): ConsoleOperationKindApplier => {
  const apply = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationOutcome> => {
    if (!isSupportedValue(operation.value))
      return { kind: 'unsupportedKind', operationKind: operation.kind };
    const location = await locate(dependencies, projectCode, operation);
    if (location === null)
      return { kind: 'rejected', reason: 'projectItemNotFound' };
    let project = await resolveProject(dependencies, projectCode, operation);
    let resolution = resolveTarget(project, operation.value);
    if (resolution.kind === 'projectFieldNotFound')
      return { kind: 'rejected', reason: resolution.kind };
    if (resolution.kind === 'projectFieldOptionNotFound') {
      const reread = await dependencies.projectRepository.getProject(
        project.id,
      );
      if (reread !== null) {
        project = reread;
        resolution = resolveTarget(project, operation.value);
      }
      if (resolution.kind !== 'resolved')
        return { kind: 'rejected', reason: resolution.kind };
    }
    const repository = dependencies.resolveIssueRepository(location.url);
    const reference = await repository.getProjectItemById(
      location.projectItemId,
    );
    if (reference === null || reference.projectId !== project.id)
      return { kind: 'rejected', reason: 'projectItemNotFound' };
    const issue = await repository.get(location.url, project);
    if (issue === null || issue.itemId !== location.projectItemId)
      return { kind: 'rejected', reason: 'projectItemNotFound' };
    if (resolution.target.kind === 'Status' && issue.isClosed)
      return { kind: 'rejected', reason: 'projectItemClosedElsewhere' };
    const stub = itemStub(location);
    try {
      const target = resolution.target;
      switch (target.kind) {
        case 'Status':
        case 'InTmuxByHuman':
          if (
            (await repository.updateStatus(
              target.project,
              stub,
              target.optionId,
              false,
            )) === 'skipped'
          )
            return { kind: 'rejected', reason: 'operationNotApplicable' };
          if (
            target.commentBody !== null &&
            !(await hasMarker(repository, location.url, operation.operationId))
          )
            await repository.createCommentByUrl(
              location.url,
              `${target.commentBody}\n\n<!-- console-operation:${operation.operationId} -->`,
            );
          break;
        case 'Story':
          if (target.optionId === null) {
            if (
              (await repository.clearProjectField(
                target.project,
                target.fieldId,
                stub,
                false,
              )) === 'skipped'
            )
              return { kind: 'rejected', reason: 'operationNotApplicable' };
          } else if (
            (await repository.updateStory(
              target.project,
              stub,
              target.optionId,
              false,
            )) === 'skipped'
          )
            return { kind: 'rejected', reason: 'operationNotApplicable' };
          break;
        case 'Agent':
          if (
            (await repository.setIssueAgentField(
              location.url,
              target.project,
              target.optionId,
            )) === 'skipped'
          )
            return { kind: 'rejected', reason: 'projectItemNotFound' };
          break;
        case 'NextActionDate': {
          const nextActionDate = target.nextActionDate;
          if (nextActionDate === null) {
            if (
              (await repository.clearProjectField(
                target.project,
                target.fieldId,
                stub,
                false,
              )) === 'skipped'
            )
              return { kind: 'rejected', reason: 'operationNotApplicable' };
          } else if (
            (await repository.updateNextActionDate(
              location.url,
              target.project,
              dateValue(nextActionDate),
              location.projectItemId,
              false,
            )) === 'skipped'
          )
            return { kind: 'rejected', reason: 'operationNotApplicable' };
          break;
        }
        case 'NextActionHour': {
          const nextActionHour = target.nextActionHour;
          if (nextActionHour === null) {
            if (
              (await repository.clearProjectField(
                target.project,
                target.fieldId,
                stub,
                false,
              )) === 'skipped'
            )
              return { kind: 'rejected', reason: 'operationNotApplicable' };
          } else if (
            (await repository.updateNextActionHour(
              target.project,
              stub,
              nextActionHour,
              false,
            )) === 'skipped'
          )
            return { kind: 'rejected', reason: 'operationNotApplicable' };
          break;
        }
        case 'DependedIssue': {
          const urls = [
            ...new Set([
              ...(target.replaceExisting === false
                ? issue.dependedIssueUrls
                : []),
              ...target.dependedIssueUrls,
            ]),
          ];
          if (
            (await repository.replaceDependedIssueUrlField(
              target.project,
              stub,
              urls.length === 0 ? null : urls.join(','),
              false,
            )) === 'skipped'
          )
            return { kind: 'rejected', reason: 'operationNotApplicable' };
          break;
        }
      }
      return { kind: 'applied' };
    } catch (error: unknown) {
      if (error instanceof StaleProjectItemError)
        return { kind: 'rejected', reason: 'projectItemNotFound' };
      if (isRetryableGitHubFailure(error))
        return { kind: 'retryable', reason: 'githubRequestFailed' };
      const reread = await dependencies.projectRepository.getProject(
        project.id,
      );
      if (reread !== null) {
        const rereadResolution = resolveTarget(reread, operation.value);
        if (rereadResolution.kind !== 'resolved')
          return { kind: 'rejected', reason: rereadResolution.kind };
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
      const location = await locate(dependencies, projectCode, operation);
      if (location === null) return { kind: 'notApplied' };
      const project = await resolveProject(
        dependencies,
        projectCode,
        operation,
      );
      const repository = dependencies.resolveIssueRepository(location.url);
      const reference = await repository.getProjectItemById(
        location.projectItemId,
      );
      if (reference === null || reference.projectId !== project.id)
        return { kind: 'notApplied' };
      const issue = await repository.get(location.url, project);
      if (
        issue === null ||
        issue.itemId !== location.projectItemId ||
        !hasTarget(issue, operation.value)
      )
        return { kind: 'notApplied' };
      return operation.value.kind === 'Status' &&
        operation.value.commentBody !== null &&
        !(await hasMarker(repository, location.url, operation.operationId))
        ? { kind: 'notApplied' }
        : { kind: 'applied' };
    } catch (error: unknown) {
      if (isRetryableGitHubFailure(error)) return { kind: 'unreadable' };
      throw error;
    }
  };
  return {
    kinds,
    apply: async (projectCode, operation) => {
      try {
        return await apply(projectCode, operation);
      } catch (error: unknown) {
        if (isRetryableGitHubFailure(error))
          return { kind: 'retryable', reason: 'githubRequestFailed' };
        throw error;
      }
    },
    readApplicationState,
  };
};
