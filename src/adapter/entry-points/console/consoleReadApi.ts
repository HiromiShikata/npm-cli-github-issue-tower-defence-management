import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  IssueComment,
  IssueCrossReference,
  IssueRepository,
  PullRequestCiStatusAvailability,
  PullRequestCommit,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  fetchProjectReadme,
  parseProjectReadmeConfig,
} from '../cli/projectConfig';
import type { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import { runWithOwnerSeen } from './consoleRateLimitWriteRouting';
import { extractProjectOwner } from './consoleGithubTokenResolver';
import type { ConsoleProjectResolver } from './consoleOperationApi';
import { describeGithubReadFailure } from './readFailureLog';

export const ISSUE_TITLE_CACHE_TTL_MS = 300 * 1000;

export const PULL_REQUEST_STATUS_CACHE_TTL_MS = 30 * 1000;

const projectSettingsReadCountByUrl = new Map<string, number | null>();
let projectSettingsReadCountFilePath: string | null = null;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const setProjectSettingsReadCountFilePath = (
  filePath: string | null,
): void => {
  projectSettingsReadCountFilePath = filePath;
  projectSettingsReadCountByUrl.clear();
  if (filePath === null) return;
  try {
    const values: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isRecord(values)) return;
    for (const [url, count] of Object.entries(values)) {
      if (count === null || typeof count === 'number') {
        projectSettingsReadCountByUrl.set(url, count);
      }
    }
  } catch (error) {
    if (!(
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    )) {
      console.error(
        '[console-read] project settings read count load failed:',
        error,
      );
    }
  }
};

export const recordProjectSettingsReadCount = (
  projectUrl: string,
  count: number | null,
): void => {
  projectSettingsReadCountByUrl.set(projectUrl, count);
  if (projectSettingsReadCountFilePath !== null) {
    try {
      mkdirSync(dirname(projectSettingsReadCountFilePath), { recursive: true });
      writeFileSync(
        projectSettingsReadCountFilePath,
        JSON.stringify(Object.fromEntries(projectSettingsReadCountByUrl)),
      );
    } catch (error) {
      console.error(
        '[console-read] project settings read count save failed:',
        error,
      );
    }
  }
};

export const projectSettingsReadCountOf = (
  projectUrl: string,
): number | null | undefined => projectSettingsReadCountByUrl.get(projectUrl);

export type IssueOrPullRequestState = {
  state: string;
  merged: boolean;
  isPullRequest: boolean;
  title: string;
  stateReason: string;
};

export type MergeableStatus = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';

export const deriveMergeableStatus = (
  mergeable: string | null,
): MergeableStatus => {
  if (mergeable === 'MERGEABLE') {
    return 'MERGEABLE';
  }
  if (mergeable === 'CONFLICTING') {
    return 'CONFLICTING';
  }
  return 'UNKNOWN';
};

export type PullRequestStatus = {
  isConflicted: boolean;
  mergeableStatus: MergeableStatus;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
};

export type PullRequestStatusResponse = {
  found: boolean;
  status: PullRequestStatus | null;
};

type IssueTitleCacheEntry = {
  state: IssueOrPullRequestState;
  fetchedAtMs: number;
};

type PullRequestStatusCacheEntry = {
  status: PullRequestStatusResponse;
  fetchedAtMs: number;
};

export class IssueTitleStateCache {
  private readonly entries = new Map<string, IssueTitleCacheEntry>();

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  get = (url: string): IssueOrPullRequestState | null => {
    const entry = this.entries.get(url);
    if (!entry) {
      return null;
    }
    if (entry.state.merged) {
      return entry.state;
    }
    if (this.nowMs() - entry.fetchedAtMs >= ISSUE_TITLE_CACHE_TTL_MS) {
      return null;
    }
    return entry.state;
  };

  getStale = (url: string): IssueOrPullRequestState | null => {
    const entry = this.entries.get(url);
    return entry?.state ?? null;
  };

  set = (url: string, state: IssueOrPullRequestState): void => {
    this.entries.set(url, { state, fetchedAtMs: this.nowMs() });
  };
}

export class PullRequestStatusCache {
  private readonly entries = new Map<string, PullRequestStatusCacheEntry>();

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  get = (url: string): PullRequestStatusResponse | null => {
    const entry = this.entries.get(url);
    if (!entry) {
      return null;
    }
    if (this.nowMs() - entry.fetchedAtMs >= PULL_REQUEST_STATUS_CACHE_TTL_MS) {
      return null;
    }
    return entry.status;
  };

  getStale = (url: string): PullRequestStatusResponse | null => {
    const entry = this.entries.get(url);
    return entry?.status ?? null;
  };

  set = (url: string, status: PullRequestStatusResponse): void => {
    this.entries.set(url, { status, fetchedAtMs: this.nowMs() });
  };
}

export type ConsoleReadApiResponse = {
  statusCode: number;
  body: unknown;
};

const isGitHubRateLimitError = (
  error: unknown,
): error is GitHubRateLimitError => error instanceof GitHubRateLimitError;

const badRequest = (message: string): ConsoleReadApiResponse => ({
  statusCode: 400,
  body: { error: message },
});

const ok = (body: unknown): ConsoleReadApiResponse => ({
  statusCode: 200,
  body,
});

const logReadFailure = (
  target: string,
  responseLabel: string,
  error: unknown,
): void => {
  console.error(
    `console read failed: target=${target} ${responseLabel} ${describeGithubReadFailure(error)}`,
  );
};

const readmeConfigError = (
  pjcode: string | null,
  message: string,
): ConsoleReadApiResponse => {
  logReadFailure(
    `project README config pjcode=${pjcode ?? 'null'}`,
    'responseStatus=502',
    new Error(message),
  );
  return { statusCode: 502, body: { error: message } };
};

const rateLimited = (target: string, error: Error): ConsoleReadApiResponse => {
  logReadFailure(target, 'responseStatus=429', error);
  return {
    statusCode: 429,
    body: { error: error.message },
  };
};

const upstreamError = (
  target: string,
  error: unknown,
): ConsoleReadApiResponse => {
  logReadFailure(target, 'responseStatus=502', error);
  return {
    statusCode: 502,
    body: { error: error instanceof Error ? error.message : String(error) },
  };
};

export type RelatedPullRequestWithSummary = {
  url: string;
  branchName: string | null;
  createdAt: string;
  isDraft: boolean;
  isConflicted: boolean;
  mergeableStatus: MergeableStatus;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isResolvedAllReviewComments: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
  ciStatusAvailability: PullRequestCiStatusAvailability;
  summary: {
    title: string;
    body: string;
    additions: number;
    deletions: number;
    changedFiles: number;
  } | null;
};

const serializeComments = (
  comments: IssueComment[],
): { id: number; author: string; body: string; createdAt: string }[] =>
  comments.map((comment) => ({
    id: comment.id,
    author: comment.author,
    body: comment.body,
    createdAt: comment.createdAt.toISOString(),
  }));

const serializeCommits = (
  commits: PullRequestCommit[],
): { sha: string; message: string; author: string; authoredAt: string }[] =>
  commits.map((commit) => ({
    sha: commit.sha,
    message: commit.message,
    author: commit.author,
    authoredAt: commit.authoredAt.toISOString(),
  }));

export const handleItemBody = async (
  issueRepository: IssueRepository,
  url: string | null,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  try {
    const body = await issueRepository.getIssueOrPullRequestBody(url);
    return ok({ body });
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

const serializeCrossReferences = (
  references: IssueCrossReference[],
): {
  referencedAt: string;
  source: IssueCrossReference['source'];
}[] =>
  references.map((reference) => ({
    referencedAt: reference.referencedAt.toISOString(),
    source: reference.source,
  }));

export const handleCrossReferences = async (
  issueRepository: IssueRepository,
  url: string | null,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  try {
    const references =
      await issueRepository.getIssueOrPullRequestCrossReferences(url);
    return ok({ crossReferences: serializeCrossReferences(references) });
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

export const handleComments = async (
  issueRepository: IssueRepository,
  url: string | null,
  attachmentOutbox?: ConsoleAttachmentOutbox,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  try {
    const comments = await issueRepository.getIssueOrPullRequestComments(url);
    if (attachmentOutbox === undefined) {
      return ok({ comments: serializeComments(comments) });
    }
    const resolvedComments = await Promise.all(
      comments.map(async (comment) => {
        try {
          const resolved = await attachmentOutbox.resolveText(comment.body);
          if (resolved.text !== comment.body) {
            const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\//.exec(
              url,
            );
            if (match === null) {
              throw new Error(
                `could not identify the GitHub repository for ${url}`,
              );
            }
            try {
              await runWithOwnerSeen({ commentBody: comment.body }, () =>
                issueRepository.updateIssueCommentBody(
                  { org: match[1], repo: match[2], commentId: comment.id },
                  resolved.text,
                ),
              );
            } catch (error) {
              console.error(
                'console comment rewrite failed:',
                { url, commentId: comment.id },
                error,
              );
            }
          }
          return { ...comment, body: resolved.text };
        } catch (error) {
          console.error(
            'console comment rewrite failed:',
            { url, commentId: comment.id },
            error,
          );
          return { ...comment, body: comment.body };
        }
      }),
    );
    return ok({ comments: serializeComments(resolvedComments) });
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

export const handlePrFiles = async (
  issueRepository: IssueRepository,
  url: string | null,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  try {
    const detail = await issueRepository.getPullRequestDetail(url);
    if (detail === null) {
      return ok({ files: null });
    }
    return ok({ files: detail.files });
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

export const handlePrCommits = async (
  issueRepository: IssueRepository,
  url: string | null,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  try {
    const commits = await issueRepository.getPullRequestCommits(url);
    return ok({ commits: serializeCommits(commits) });
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

const isPullRequestUrl = (url: string): boolean =>
  /github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(url);

export const handleRelatedPrs = async (
  issueRepository: IssueRepository,
  url: string | null,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  if (isPullRequestUrl(url)) {
    return badRequest('url must be an issue URL, not a pull request URL');
  }
  try {
    const relatedPullRequests = await issueRepository.findRelatedOpenPRs(url, {
      includeCiStatusUnavailable: true,
    });
    const withSummaries: RelatedPullRequestWithSummary[] = await Promise.all(
      relatedPullRequests.map(async (relatedPullRequest) => {
        const summary = await issueRepository.getPullRequestSummary(
          relatedPullRequest.url,
        );
        return {
          url: relatedPullRequest.url,
          branchName: relatedPullRequest.branchName,
          createdAt: relatedPullRequest.createdAt.toISOString(),
          isDraft: relatedPullRequest.isDraft,
          isConflicted: relatedPullRequest.isConflicted,
          mergeableStatus: deriveMergeableStatus(relatedPullRequest.mergeable),
          isPassedAllCiJob: relatedPullRequest.isPassedAllCiJob,
          isCiStateSuccess: relatedPullRequest.isCiStateSuccess,
          isResolvedAllReviewComments:
            relatedPullRequest.isResolvedAllReviewComments,
          isBranchOutOfDate: relatedPullRequest.isBranchOutOfDate,
          missingRequiredCheckNames:
            relatedPullRequest.missingRequiredCheckNames,
          ciStatusAvailability: relatedPullRequest.ciStatusAvailability,
          summary,
        };
      }),
    );
    return ok({ relatedPullRequests: withSummaries });
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

export const handleIssueTitle = async (
  issueRepository: IssueRepository,
  cache: IssueTitleStateCache,
  url: string | null,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  const cached = cache.get(url);
  if (cached !== null) {
    return ok(cached);
  }
  try {
    const state: IssueOrPullRequestState =
      await issueRepository.getIssueOrPullRequestState(url);
    cache.set(url, state);
    return ok(state);
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      const stale = cache.getStale(url);
      if (stale !== null) {
        logReadFailure(url, 'responseStatus=200 servedFrom=staleCache', error);
        return ok(stale);
      }
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

export const handlePullRequestStatus = async (
  issueRepository: IssueRepository,
  cache: PullRequestStatusCache,
  url: string | null,
): Promise<ConsoleReadApiResponse> => {
  if (!url) {
    return badRequest('url query parameter is required');
  }
  const cached = cache.get(url);
  if (cached !== null) {
    return ok(cached);
  }
  try {
    const pullRequest = await issueRepository.getOpenPullRequestCiStatus(url);
    const response: PullRequestStatusResponse =
      pullRequest === null
        ? { found: false, status: null }
        : {
            found: true,
            status: {
              isConflicted: pullRequest.isConflicted,
              mergeableStatus: deriveMergeableStatus(pullRequest.mergeable),
              isPassedAllCiJob: pullRequest.isPassedAllCiJob,
              isCiStateSuccess: pullRequest.isCiStateSuccess,
              isBranchOutOfDate: pullRequest.isBranchOutOfDate,
              missingRequiredCheckNames: pullRequest.missingRequiredCheckNames,
            },
          };
    cache.set(url, response);
    return ok(response);
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      const stale = cache.getStale(url);
      if (stale !== null) {
        logReadFailure(url, 'responseStatus=200 servedFrom=staleCache', error);
        return ok(stale);
      }
      return rateLimited(url, error);
    }
    return upstreamError(url, error);
  }
};

export const handleProjectReadmeConfig = async (
  resolveProject: ConsoleProjectResolver | null,
  resolveGithubToken: ((owner: string) => string) | null,
  pjcode: string | null,
): Promise<{ statusCode: number; body: unknown }> => {
  if (resolveProject === null) {
    return readmeConfigError(pjcode, 'project resolver is not configured');
  }
  if (resolveGithubToken === null) {
    return readmeConfigError(pjcode, 'github token is not configured');
  }
  if (pjcode === null || pjcode.length === 0) {
    return { statusCode: 400, body: { error: 'pjcode is required' } };
  }
  const binding = await resolveProject(pjcode);
  if (binding === null) {
    return {
      statusCode: 404,
      body: { error: `project "${pjcode}" is not configured` },
    };
  }
  const projectOwner = extractProjectOwner(binding.project.url);
  if (projectOwner === null) {
    return readmeConfigError(
      pjcode,
      'cannot determine project owner from project URL',
    );
  }
  const githubToken = resolveGithubToken(projectOwner);
  try {
    const readme = await fetchProjectReadme(binding.project.url, githubToken);
    if (readme === null) {
      recordProjectSettingsReadCount(binding.project.url, null);
      return {
        statusCode: 200,
        body: { maximumPreparingIssuesCount: null },
      };
    }
    const config = parseProjectReadmeConfig(readme, binding.project.url);
    recordProjectSettingsReadCount(
      binding.project.url,
      config.maximumPreparingIssuesCount ?? null,
    );
    return {
      statusCode: 200,
      body: {
        maximumPreparingIssuesCount: config.maximumPreparingIssuesCount ?? null,
      },
    };
  } catch (error) {
    return upstreamError(binding.project.url, error);
  }
};
