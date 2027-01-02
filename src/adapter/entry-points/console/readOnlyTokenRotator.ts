import { HTTPError } from 'ky';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { Issue, Label } from '../../../domain/entities/Issue';
import type { Member } from '../../../domain/entities/Member';
import type {
  IssueRepository,
  PullRequestReviewCommentSide,
  PullRequestReviewInlineLocation,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubConfirmedNotFoundError } from '../../../domain/usecases/ClearDependedIssueURLUseCase';
import { describeGithubReadFailure } from './readFailureLog';
import {
  GitHubRateLimitError,
  isGitHubRateLimitError,
} from '../../repositories/issue/githubRateLimitRetry';
import type { ConsoleGithubTokenResolver } from './consoleGithubTokenResolver';
import {
  createConsoleIssueRepositoryResolver,
  extractRepositoryReference,
} from './consoleGithubTokenResolver';
import type { ConsoleGithubTokenByRepositoryResolver } from './consoleGithubTokenResolver';
import {
  orderIndicesByRemainingQuota,
  type ReadQuotaBucket,
  type ReadRemainingQuota,
} from '../../repositories/githubReadQuotaOrdering';

type BlockedReadState = Map<number, Map<ReadQuotaBucket, number>>;

type RotatedReadMethodName =
  | 'getProjectItemById'
  | 'getIssueByUrl'
  | 'getIssueBodyByUrl'
  | 'listRecentlyUpdatedIssues'
  | 'searchIssue'
  | 'listIssuesCreatedSince'
  | 'searchIssues'
  | 'isRepositoryArchived'
  | 'getIssueSummariesByLabelAndState'
  | 'findRelatedOpenPRs'
  | 'findRelatedOpenPrUrls'
  | 'getOpenPullRequest'
  | 'getOpenPullRequestCiStatus'
  | 'getOpenPullRequests'
  | 'getPullRequestChangedFilePaths'
  | 'getIssueOrPullRequestBody'
  | 'getIssueOrPullRequestComments'
  | 'listPullRequestReviewComments'
  | 'getIssueOrPullRequestCrossReferences'
  | 'getPullRequestDetail'
  | 'getPullRequestCommits'
  | 'getIssueOrPullRequestState'
  | 'getPullRequestSummary'
  | 'getLatestReopenedEventAt'
  | 'getIssueBodyEditHistory';

const READ_QUOTA_BUCKET_BY_METHOD: Record<
  RotatedReadMethodName,
  ReadQuotaBucket
> = {
  getProjectItemById: 'graphql',
  getIssueByUrl: 'graphql',
  getIssueBodyByUrl: 'core',
  listRecentlyUpdatedIssues: 'core',
  searchIssue: 'core',
  listIssuesCreatedSince: 'core',
  searchIssues: 'core',
  isRepositoryArchived: 'core',
  getIssueSummariesByLabelAndState: 'core',
  findRelatedOpenPRs: 'graphql',
  findRelatedOpenPrUrls: 'graphql',
  getOpenPullRequest: 'graphql',
  getOpenPullRequestCiStatus: 'core',
  getOpenPullRequests: 'graphql',
  getPullRequestChangedFilePaths: 'core',
  getIssueOrPullRequestBody: 'core',
  getIssueOrPullRequestComments: 'core',
  listPullRequestReviewComments: 'core',
  getIssueOrPullRequestCrossReferences: 'graphql',
  getPullRequestDetail: 'core',
  getPullRequestCommits: 'core',
  getIssueOrPullRequestState: 'core',
  getPullRequestSummary: 'core',
  getLatestReopenedEventAt: 'core',
  getIssueBodyEditHistory: 'graphql',
};

const readQuotaBucketOf = (
  methodName: RotatedReadMethodName,
): ReadQuotaBucket => READ_QUOTA_BUCKET_BY_METHOD[methodName];

const forbiddenOrNotFoundErrorMessagePattern =
  /\bHTTP 40[34]\b|Resource not accessible by integration|"type":"(?:FORBIDDEN|NOT_FOUND)"/;

const isForbiddenOrNotFoundError = (error: unknown): boolean =>
  (error instanceof HTTPError &&
    (error.response.status === 403 || error.response.status === 404)) ||
  error instanceof GitHubConfirmedNotFoundError ||
  (error instanceof Error &&
    forbiddenOrNotFoundErrorMessagePattern.test(error.message));

const unauthorizedErrorMessagePattern = /\bHTTP 401\b|Bad credentials/;

const isUnauthorizedError = (error: unknown): boolean =>
  (error instanceof HTTPError && error.response.status === 401) ||
  (error instanceof Error &&
    unauthorizedErrorMessagePattern.test(error.message));

export type ReadRepositoriesSnapshot = {
  readRepositories: IssueRepository[];
  readTokens?: string[];
  mintedAtEpochMilliseconds: number;
};

export type ReprovisionableReadRepositories = {
  getCurrentReadRepositories: () => Promise<ReadRepositoriesSnapshot | null>;
  remintAfterUnauthorized: (
    rejectedSnapshot: ReadRepositoriesSnapshot,
  ) => Promise<ReadRepositoriesSnapshot | null>;
};

type UnauthorizedHandling =
  'rethrow' | 'reportUnauthorized' | 'fallBackToWriteRepository';

type RotatedReadAttempt<T> =
  | { kind: 'resolved'; value: T }
  | { kind: 'fallBackToWriteRepository' }
  | { kind: 'unauthorized' };

const attemptReadAcrossReadRepositories = async <T>(
  target: string,
  readRepositories: IssueRepository[],
  readTokens: string[] | undefined,
  readRemainingQuotaForToken:
    ((token: string) => Promise<ReadRemainingQuota>) | undefined,
  methodName: RotatedReadMethodName,
  fn: (repo: IssueRepository) => Promise<T>,
  unauthorizedHandling: UnauthorizedHandling,
  blockedReadState: BlockedReadState,
  getCurrentEpochMilliseconds: () => number,
): Promise<RotatedReadAttempt<T>> => {
  let wasRateLimited = false;
  const availableReadRepositories = readRepositories
    .map((repository, index) => ({ repository, index }))
    .filter(({ index }) => {
      const blockedUntil = blockedReadState
        .get(index)
        ?.get(readQuotaBucketOf(methodName));
      return (
        blockedUntil === undefined ||
        blockedUntil <= getCurrentEpochMilliseconds()
      );
    });
  const availableReadTokens =
    readTokens === undefined
      ? undefined
      : availableReadRepositories.map(({ index }) => readTokens[index]);
  const orderedReadRepositories = await orderReadRepositories(
    availableReadRepositories.map(({ repository }) => repository),
    availableReadTokens,
    readRemainingQuotaForToken,
    readQuotaBucketOf(methodName),
  );
  for (const readRepository of orderedReadRepositories) {
    const availableReadRepository = availableReadRepositories.find(
      ({ repository }) => repository === readRepository,
    );
    if (availableReadRepository === undefined) continue;
    const repositoryIndex = availableReadRepository.index;
    let result: T;
    try {
      result = await fn(readRepository);
    } catch (error) {
      if (isGitHubRateLimitError(error)) {
        wasRateLimited = true;
        const rateLimitResetAt =
          error instanceof GitHubRateLimitError ? error.rateLimitResetAt : null;
        const resetAtMs =
          rateLimitResetAt === null
            ? getCurrentEpochMilliseconds() + 60 * 60 * 1000
            : Date.parse(rateLimitResetAt);
        const bucket = readQuotaBucketOf(methodName);
        const blockedBuckets =
          blockedReadState.get(repositoryIndex) ??
          new Map<ReadQuotaBucket, number>();
        const previousResetAtMs = blockedBuckets.get(bucket);
        if (
          previousResetAtMs === undefined ||
          previousResetAtMs <= getCurrentEpochMilliseconds()
        ) {
          console.error(
            `console read rate-limited on a GitHub App read token: target=${target} ${describeGithubReadFailure(error)}`,
          );
        }
        blockedBuckets.set(
          bucket,
          Number.isNaN(resetAtMs)
            ? getCurrentEpochMilliseconds() + 60 * 60 * 1000
            : resetAtMs,
        );
        blockedReadState.set(repositoryIndex, blockedBuckets);
        continue;
      }
      if (unauthorizedHandling !== 'rethrow' && isUnauthorizedError(error)) {
        return unauthorizedHandling === 'reportUnauthorized'
          ? { kind: 'unauthorized' }
          : { kind: 'fallBackToWriteRepository' };
      }
      if (isForbiddenOrNotFoundError(error)) {
        return { kind: 'fallBackToWriteRepository' };
      }
      throw error;
    }
    if (result === null) {
      return { kind: 'fallBackToWriteRepository' };
    }
    return { kind: 'resolved', value: result };
  }
  if (!wasRateLimited) {
    throw new Error('readOnlyTokenRotator: no repositories provided');
  }
  return { kind: 'fallBackToWriteRepository' };
};

const orderReadRepositories = async (
  readRepositories: IssueRepository[],
  readTokens: string[] | undefined,
  readRemainingQuotaForToken:
    ((token: string) => Promise<ReadRemainingQuota>) | undefined,
  quotaBucket: ReadQuotaBucket,
): Promise<IssueRepository[]> => {
  if (
    readRemainingQuotaForToken === undefined ||
    readTokens === undefined ||
    readTokens.length !== readRepositories.length
  ) {
    return readRepositories;
  }
  const quotas = await Promise.all(
    readTokens.map(async (token) => {
      try {
        return await readRemainingQuotaForToken(token);
      } catch {
        return null;
      }
    }),
  );
  return orderIndicesByRemainingQuota(quotas, quotaBucket).map(
    (index) => readRepositories[index],
  );
};

const withReadOnlyTokenRotationFallingBackToWriteRepository = async <T>(
  target: string,
  readRepositories: IssueRepository[],
  readTokens: string[] | undefined,
  readRemainingQuotaForToken:
    ((token: string) => Promise<ReadRemainingQuota>) | undefined,
  methodName: RotatedReadMethodName,
  writeRepository: IssueRepository,
  fn: (repo: IssueRepository) => Promise<T>,
  blockedReadState: BlockedReadState,
  getCurrentEpochMilliseconds: () => number,
): Promise<T> => {
  const attempt = await attemptReadAcrossReadRepositories(
    target,
    readRepositories,
    readTokens,
    readRemainingQuotaForToken,
    methodName,
    fn,
    'rethrow',
    blockedReadState,
    getCurrentEpochMilliseconds,
  );
  return attempt.kind === 'resolved' ? attempt.value : fn(writeRepository);
};

const withReprovisionableReadOnlyTokenRotationFallingBackToWriteRepository =
  async <T>(
    target: string,
    reprovisionableReadRepositories: ReprovisionableReadRepositories,
    readRemainingQuotaForToken:
      ((token: string) => Promise<ReadRemainingQuota>) | undefined,
    methodName: RotatedReadMethodName,
    writeRepository: IssueRepository,
    fn: (repo: IssueRepository) => Promise<T>,
    blockedReadState: BlockedReadState,
    getCurrentEpochMilliseconds: () => number,
  ): Promise<T> => {
    const currentSnapshot =
      await reprovisionableReadRepositories.getCurrentReadRepositories();
    if (currentSnapshot === null) {
      return fn(writeRepository);
    }
    const firstAttempt = await attemptReadAcrossReadRepositories(
      target,
      currentSnapshot.readRepositories,
      currentSnapshot.readTokens,
      readRemainingQuotaForToken,
      methodName,
      fn,
      'reportUnauthorized',
      blockedReadState,
      getCurrentEpochMilliseconds,
    );
    if (firstAttempt.kind === 'resolved') {
      return firstAttempt.value;
    }
    if (firstAttempt.kind === 'fallBackToWriteRepository') {
      return fn(writeRepository);
    }
    const remintedSnapshot =
      await reprovisionableReadRepositories.remintAfterUnauthorized(
        currentSnapshot,
      );
    if (remintedSnapshot === null) {
      return fn(writeRepository);
    }
    const retriedAttempt = await attemptReadAcrossReadRepositories(
      target,
      remintedSnapshot.readRepositories,
      remintedSnapshot.readTokens,
      readRemainingQuotaForToken,
      methodName,
      fn,
      'fallBackToWriteRepository',
      blockedReadState,
      getCurrentEpochMilliseconds,
    );
    return retriedAttempt.kind === 'resolved'
      ? retriedAttempt.value
      : fn(writeRepository);
  };

const createReadOnlyTokenRotatingIssueRepositoryWithQuota = (
  readRepositories: IssueRepository[] | ReprovisionableReadRepositories,
  writeRepository: IssueRepository,
  readRemainingQuotaForToken?: (token: string) => Promise<ReadRemainingQuota>,
  blockedReadState: BlockedReadState = new Map(),
  getCurrentEpochMilliseconds: () => number = Date.now,
): IssueRepository => {
  const rotate = <T>(
    target: string,
    methodName: RotatedReadMethodName,
    fn: (repo: IssueRepository) => Promise<T>,
  ): Promise<T> => {
    return Array.isArray(readRepositories)
      ? withReadOnlyTokenRotationFallingBackToWriteRepository(
          target,
          readRepositories,
          undefined,
          readRemainingQuotaForToken,
          methodName,
          writeRepository,
          fn,
          blockedReadState,
          getCurrentEpochMilliseconds,
        )
      : withReprovisionableReadOnlyTokenRotationFallingBackToWriteRepository(
          target,
          readRepositories,
          readRemainingQuotaForToken,
          methodName,
          writeRepository,
          fn,
          blockedReadState,
          getCurrentEpochMilliseconds,
        );
  };

  return {
    getProjectItemById: (projectItemId: string) =>
      rotate(projectItemId, 'getProjectItemById', (r) =>
        r.getProjectItemById(projectItemId),
      ),
    getAllIssues: (projectId: Project['id'], options?: { refresh: boolean }) =>
      writeRepository.getAllIssues(projectId, options),
    getLastIssuesFetchedAt: (projectId: Project['id']) =>
      writeRepository.getLastIssuesFetchedAt(projectId),
    readCachedIssues: (projectId: Project['id']) =>
      writeRepository.readCachedIssues(projectId),
    appendIssueToProjectCache: (projectId: Project['id'], issue: Issue) =>
      writeRepository.appendIssueToProjectCache(projectId, issue),
    removeIssueFromProjectCache: (projectId: Project['id'], issue: Issue) =>
      writeRepository.removeIssueFromProjectCache(projectId, issue),
    getIssueByUrl: (url: string, options?: { bypassCache?: boolean }) =>
      readRemainingQuotaForToken === undefined
        ? writeRepository.getIssueByUrl(url, options)
        : rotate(url, 'getIssueByUrl', (r) =>
            options === undefined
              ? r.getIssueByUrl(url)
              : r.getIssueByUrl(url, options),
          ),
    getIssueByUrlForWritePreRead: (url: string) =>
      rotate(url, 'getIssueByUrl', (r) => r.getIssueByUrl(url)),
    getIssueBodyByUrl: (url: string) =>
      rotate(url, 'getIssueBodyByUrl', (r) => r.getIssueBodyByUrl(url)),
    listRecentlyUpdatedIssues: (
      repositoryNameWithOwner: string,
      since: Date | null = null,
    ) =>
      rotate(repositoryNameWithOwner, 'listRecentlyUpdatedIssues', (r) =>
        r.listRecentlyUpdatedIssues(repositoryNameWithOwner, since),
      ),
    searchIssue: (query: Parameters<IssueRepository['searchIssue']>[0]) =>
      rotate(JSON.stringify(query), 'searchIssue', (r) => r.searchIssue(query)),
    listIssuesCreatedSince: (
      query: Parameters<IssueRepository['listIssuesCreatedSince']>[0],
    ) =>
      rotate(JSON.stringify(query), 'listIssuesCreatedSince', (r) =>
        r.listIssuesCreatedSince(query),
      ),
    searchIssues: (query: string) =>
      rotate(query, 'searchIssues', (r) => r.searchIssues(query)),
    isRepositoryArchived: (org: string, repo: string) =>
      rotate(`${org}/${repo}`, 'isRepositoryArchived', (r) =>
        r.isRepositoryArchived(org, repo),
      ),
    getIssueSummariesByLabelAndState: (
      params: Parameters<
        IssueRepository['getIssueSummariesByLabelAndState']
      >[0],
    ) =>
      rotate(JSON.stringify(params), 'getIssueSummariesByLabelAndState', (r) =>
        r.getIssueSummariesByLabelAndState(params),
      ),
    get: (issueUrl: string, project: Project) =>
      writeRepository.get(issueUrl, project),
    getAllOpened: (project: Project) => writeRepository.getAllOpened(project),
    getStoryObjectMap: (project: Project) =>
      writeRepository.getStoryObjectMap(project),
    getAuthenticatedUserLogin: () =>
      writeRepository.getAuthenticatedUserLogin(),
    findRelatedOpenPRs: (
      issueUrl: string,
      options?: { bypassCache?: boolean },
    ) =>
      rotate(issueUrl, 'findRelatedOpenPRs', (r) =>
        options !== undefined
          ? r.findRelatedOpenPRs(issueUrl, options)
          : r.findRelatedOpenPRs(issueUrl),
      ),
    findRelatedOpenPrUrls: (issueUrls: string[]) =>
      rotate(issueUrls.join(' '), 'findRelatedOpenPrUrls', (r) =>
        r.findRelatedOpenPrUrls(issueUrls),
      ),
    getOpenPullRequest: (prUrl: string) =>
      rotate(prUrl, 'getOpenPullRequest', (r) => r.getOpenPullRequest(prUrl)),
    getOpenPullRequestCiStatus: (prUrl: string) =>
      rotate(prUrl, 'getOpenPullRequestCiStatus', (r) =>
        r.getOpenPullRequestCiStatus(prUrl),
      ),
    getOpenPullRequests: (prUrls: string[]) =>
      rotate(prUrls.join(' '), 'getOpenPullRequests', (r) =>
        r.getOpenPullRequests(prUrls),
      ),
    getPullRequestChangedFilePaths: (prUrl: string) =>
      rotate(prUrl, 'getPullRequestChangedFilePaths', (r) =>
        r.getPullRequestChangedFilePaths(prUrl),
      ),
    getIssueOrPullRequestBody: (url: string) =>
      rotate(url, 'getIssueOrPullRequestBody', (r) =>
        r.getIssueOrPullRequestBody(url),
      ),
    getIssueOrPullRequestComments: (
      ...args: Parameters<IssueRepository['getIssueOrPullRequestComments']>
    ) =>
      rotate(args[0], 'getIssueOrPullRequestComments', (r) =>
        r.getIssueOrPullRequestComments(...args),
      ),
    listPullRequestReviewComments: (pullRequestUrl: string) =>
      rotate(pullRequestUrl, 'listPullRequestReviewComments', (r) =>
        r.listPullRequestReviewComments(pullRequestUrl),
      ),
    getIssueOrPullRequestCrossReferences: (url: string) =>
      rotate(url, 'getIssueOrPullRequestCrossReferences', (r) =>
        r.getIssueOrPullRequestCrossReferences(url),
      ),
    getPullRequestDetail: (prUrl: string) =>
      rotate(prUrl, 'getPullRequestDetail', (r) =>
        r.getPullRequestDetail(prUrl),
      ),
    getPullRequestCommits: (prUrl: string) =>
      rotate(prUrl, 'getPullRequestCommits', (r) =>
        r.getPullRequestCommits(prUrl),
      ),
    getIssueOrPullRequestState: (url: string) =>
      rotate(url, 'getIssueOrPullRequestState', (r) =>
        r.getIssueOrPullRequestState(url),
      ),
    getPullRequestSummary: (prUrl: string) =>
      rotate(prUrl, 'getPullRequestSummary', (r) =>
        r.getPullRequestSummary(prUrl),
      ),

    createNewIssue: (
      org: string,
      repo: string,
      title: string,
      body: string,
      assignees: Member['name'][],
      labels: Label[],
    ) =>
      writeRepository.createNewIssue(org, repo, title, body, assignees, labels),
    updateIssue: (issue: Issue) => writeRepository.updateIssue(issue),
    updateIssueTitle: (issue: Issue, title: string) =>
      writeRepository.updateIssueTitle(issue, title),
    updateIssueBody: (
      issue: Pick<Issue, 'org' | 'repo' | 'number'>,
      body: string,
    ) => writeRepository.updateIssueBody(issue, body),
    updateIssueCommentBody: (
      comment: Pick<Issue, 'org' | 'repo'> & { commentId: number },
      body: string,
    ) => writeRepository.updateIssueCommentBody(comment, body),
    updateNextActionDate: (
      issueUrl: string,
      project: Project,
      date: Date,
      projectItemId?: string,
    ) =>
      writeRepository.updateNextActionDate(
        issueUrl,
        project,
        date,
        projectItemId,
      ),
    updateNextActionHour: (
      project: Project & {
        nextActionHour: NonNullable<Project['nextActionHour']>;
      },
      issue: Issue,
      hour: number,
    ) => writeRepository.updateNextActionHour(project, issue, hour),
    updateProjectTextField: (
      project: Project,
      fieldId: string,
      issue: Issue,
      text: string,
    ) => writeRepository.updateProjectTextField(project, fieldId, issue, text),
    updateStory: (
      project: Project & { story: NonNullable<Project['story']> },
      issue: Issue,
      storyId: FieldOption['id'],
    ) => writeRepository.updateStory(project, issue, storyId),
    updateStoryOptionColor: (
      project: Project & { story: NonNullable<Project['story']> },
      storyOptionId: string,
      newColor: FieldOption['color'],
    ) =>
      writeRepository.updateStoryOptionColor(project, storyOptionId, newColor),
    updateStatus: (project: Project, issue: Issue, statusId: string) =>
      writeRepository.updateStatus(project, issue, statusId),
    clearProjectField: (project: Project, fieldId: string, issue: Issue) =>
      writeRepository.clearProjectField(project, fieldId, issue),
    createComment: (issue: Issue, commentBody: string) =>
      writeRepository.createComment(issue, commentBody),
    updateLabels: (issue: Issue, labels: Issue['labels']) =>
      writeRepository.updateLabels(issue, labels),
    removeLabel: (issue: Issue, label: Label) =>
      writeRepository.removeLabel(issue, label),
    getOrCreateLabel: (org: string, repo: string, labelName: string) =>
      writeRepository.getOrCreateLabel(org, repo, labelName),
    updateAssigneeList: (
      issue: Pick<Issue, 'org' | 'repo' | 'number'>,
      assigneeList: Member['name'][],
    ) => writeRepository.updateAssigneeList(issue, assigneeList),
    update: (issue: Issue, project: Project) =>
      writeRepository.update(issue, project),
    approvePullRequest: (
      ...args: Parameters<IssueRepository['approvePullRequest']>
    ) => writeRepository.approvePullRequest(...args),
    mergePullRequest: (
      ...args: Parameters<IssueRepository['mergePullRequest']>
    ) => writeRepository.mergePullRequest(...args),
    requestChangesWithInlineComment: (
      prUrl: string,
      changedFilePath: string | null,
      commentBody: string,
      inlineCommentLocation?: PullRequestReviewInlineLocation | null,
    ) =>
      writeRepository.requestChangesWithInlineComment(
        prUrl,
        changedFilePath,
        commentBody,
        inlineCommentLocation,
      ),
    createPullRequestReviewComment: (
      prUrl: string,
      path: string,
      line: number,
      side: PullRequestReviewCommentSide,
      commentBody: string,
    ) =>
      writeRepository.createPullRequestReviewComment(
        prUrl,
        path,
        line,
        side,
        commentBody,
      ),
    closePullRequest: (prUrl: string) =>
      writeRepository.closePullRequest(prUrl),
    closeIssueByUrl: (
      issueUrl: string,
      stateReason: 'completed' | 'not_planned',
    ) => writeRepository.closeIssueByUrl(issueUrl, stateReason),
    reopenIssueByUrl: (issueUrl: string) =>
      writeRepository.reopenIssueByUrl(issueUrl),
    getLatestReopenedEventAt: (issue: Issue) =>
      rotate(issue.url, 'getLatestReopenedEventAt', (r) =>
        r.getLatestReopenedEventAt(issue),
      ),
    getIssueBodyEditHistory: (issueUrl: string) =>
      rotate(issueUrl, 'getIssueBodyEditHistory', (r) =>
        r.getIssueBodyEditHistory(issueUrl),
      ),
    deletePullRequestBranch: (prUrl: string, branchName: string) =>
      writeRepository.deletePullRequestBranch(prUrl, branchName),
    createCommentByUrl: (issueOrPrUrl: string, commentBody: string) =>
      writeRepository.createCommentByUrl(issueOrPrUrl, commentBody),
    addIssueToProject: (project: Project, issueUrl: string) =>
      writeRepository.addIssueToProject(project, issueUrl),
    removeIssueFromProject: (project: Project, issueUrl: string) =>
      writeRepository.removeIssueFromProject(project, issueUrl),
    updateStoryByProjectItemId: (
      project: Project & { story: NonNullable<Project['story']> },
      projectItemId: string,
      storyOptionId: string,
    ) =>
      writeRepository.updateStoryByProjectItemId(
        project,
        projectItemId,
        storyOptionId,
      ),
    setDependedIssueUrl: (prUrl: string, project: Project, issueUrl: string) =>
      writeRepository.setDependedIssueUrl(prUrl, project, issueUrl),
    replaceDependedIssueUrlField: (
      project: Project,
      issue: Issue,
      dependedIssueUrl: string | null,
    ) =>
      writeRepository.replaceDependedIssueUrlField(
        project,
        issue,
        dependedIssueUrl,
      ),
    setIssueAgentField: (
      issueUrl: string,
      project: Project,
      agentOptionId: string,
    ) => writeRepository.setIssueAgentField(issueUrl, project, agentOptionId),
    updateBranch: (prUrl: string) => writeRepository.updateBranch(prUrl),
    deleteAllCommentsByUrl: (
      ...args: Parameters<IssueRepository['deleteAllCommentsByUrl']>
    ) => writeRepository.deleteAllCommentsByUrl(...args),
  };
};

export const createReadOnlyTokenRotatingIssueRepository = (
  readRepositories: IssueRepository[] | ReprovisionableReadRepositories,
  writeRepository: IssueRepository,
): IssueRepository =>
  createReadOnlyTokenRotatingIssueRepositoryWithQuota(
    readRepositories,
    writeRepository,
  );

const APP_INSTALLATION_READ_TOKEN_REMINT_AGE_MILLISECONDS = 50 * 60 * 1000;

const createReprovisionableReadRepositories = (
  projectName: string,
  keyPaths: string[],
  initialSnapshot: ReadRepositoriesSnapshot,
  mintTokens: (paths: string[]) => Promise<string[]>,
  buildIssueRepositoryForToken: (token: string) => IssueRepository,
  getCurrentEpochMilliseconds: () => number,
  blockedReadState: BlockedReadState,
): ReprovisionableReadRepositories => {
  let heldSnapshot: ReadRepositoriesSnapshot = initialSnapshot;
  let remintInFlight: Promise<ReadRepositoriesSnapshot | null> | null = null;

  const mintTokensForProject = async (): Promise<string[]> => {
    try {
      return await mintTokens(keyPaths);
    } catch {
      return [];
    }
  };

  const remint = (): Promise<ReadRepositoriesSnapshot | null> => {
    if (remintInFlight !== null) {
      return remintInFlight;
    }
    const mintStartedAtEpochMilliseconds = getCurrentEpochMilliseconds();
    const inFlight = (async (): Promise<ReadRepositoriesSnapshot | null> => {
      const tokens = await mintTokensForProject();
      if (tokens.length === 0 && blockedReadState.size > 0) {
        return heldSnapshot;
      }
      if (tokens.length === 0) {
        console.error(
          `[readOnlyTokenRotator] failed to re-mint the GitHub App read token for project ${projectName}`,
        );
        return null;
      }
      heldSnapshot = {
        readRepositories: tokens.map((token) =>
          buildIssueRepositoryForToken(token),
        ),
        readTokens: tokens,
        mintedAtEpochMilliseconds: mintStartedAtEpochMilliseconds,
      };
      return heldSnapshot;
    })().finally(() => {
      remintInFlight = null;
    });
    remintInFlight = inFlight;
    return inFlight;
  };

  return {
    getCurrentReadRepositories: () => {
      const heldAgeMilliseconds =
        getCurrentEpochMilliseconds() - heldSnapshot.mintedAtEpochMilliseconds;
      if (
        heldAgeMilliseconds <
        APP_INSTALLATION_READ_TOKEN_REMINT_AGE_MILLISECONDS
      ) {
        return Promise.resolve(heldSnapshot);
      }
      return remint();
    },
    remintAfterUnauthorized: (rejectedSnapshot) =>
      heldSnapshot !== rejectedSnapshot
        ? Promise.resolve(heldSnapshot)
        : remint(),
  };
};

export const buildReadIssueRepositoryResolver = async (
  githubAppPrivateKeyPathsByProject: Record<string, string[]> | undefined,
  mintTokens: (paths: string[]) => Promise<string[]>,
  buildIssueRepositoryForToken: (token: string) => IssueRepository,
  resolveGithubToken: ConsoleGithubTokenResolver,
  resolveProjectName: (repositoryOwner: string) => string | null,
  getCurrentEpochMilliseconds: () => number = Date.now,
  resolveProjectNameByRepository?: (
    repositoryOwner: string,
    repositoryName: string,
  ) => string | null,
  resolveGithubTokenByRepository?: ConsoleGithubTokenByRepositoryResolver,
  readRemainingQuotaForToken?: (token: string) => Promise<ReadRemainingQuota>,
): Promise<(url: string) => IssueRepository> => {
  const ownTokenIssueRepositoryResolver =
    createConsoleIssueRepositoryResolver<IssueRepository>(
      resolveGithubToken,
      buildIssueRepositoryForToken,
      resolveGithubTokenByRepository,
    );
  const appTokenReadRepositoriesByProject = new Map<
    string,
    ReprovisionableReadRepositories
  >();
  const blockedReadStatesByProject = new Map<string, BlockedReadState>();
  for (const [projectName, keyPaths] of Object.entries(
    githubAppPrivateKeyPathsByProject ?? {},
  )) {
    if (keyPaths.length === 0) {
      continue;
    }
    const mintStartedAtEpochMilliseconds = getCurrentEpochMilliseconds();
    const tokens = await mintTokens(keyPaths);
    const blockedReadState = new Map<number, Map<ReadQuotaBucket, number>>();
    blockedReadStatesByProject.set(projectName, blockedReadState);
    if (tokens.length > 0) {
      appTokenReadRepositoriesByProject.set(
        projectName,
        createReprovisionableReadRepositories(
          projectName,
          keyPaths,
          {
            readRepositories: tokens.map((token) =>
              buildIssueRepositoryForToken(token),
            ),
            readTokens: tokens,
            mintedAtEpochMilliseconds: mintStartedAtEpochMilliseconds,
          },
          mintTokens,
          buildIssueRepositoryForToken,
          getCurrentEpochMilliseconds,
          blockedReadState,
        ),
      );
    }
  }
  if (appTokenReadRepositoriesByProject.size === 0) {
    return ownTokenIssueRepositoryResolver;
  }
  return (url: string): IssueRepository => {
    const ownTokenIssueRepository = ownTokenIssueRepositoryResolver(url);
    const reference = extractRepositoryReference(url);
    const projectName =
      reference === null
        ? null
        : resolveProjectNameByRepository === undefined
          ? resolveProjectName(reference.owner)
          : resolveProjectNameByRepository(reference.owner, reference.repo);
    const appTokenReadRepositories =
      projectName === null
        ? undefined
        : appTokenReadRepositoriesByProject.get(projectName);
    if (appTokenReadRepositories === undefined || projectName === null) {
      return ownTokenIssueRepository;
    }
    let blockedReadState = blockedReadStatesByProject.get(projectName);
    if (blockedReadState === undefined) {
      blockedReadState = new Map();
      blockedReadStatesByProject.set(projectName, blockedReadState);
    }
    return createReadOnlyTokenRotatingIssueRepositoryWithQuota(
      appTokenReadRepositories,
      ownTokenIssueRepository,
      readRemainingQuotaForToken,
      blockedReadState,
      getCurrentEpochMilliseconds,
    );
  };
};
