import { isDeepStrictEqual } from 'node:util';
import { noStatusChangeNotifier } from '../HttpConsoleStatusChangeNotifier';
import { isCacheChangedBeforeFullBoardWriteError } from '../projectIssuesCacheFoldWorker';
import type { StatusChangeNotifier } from '../../../domain/usecases/adapter-interfaces/StatusChangeNotifier';
import {
  IssueRepository,
  RelatedPullRequest,
  OpenPullRequestCiStatus,
  IssueComment,
  IssueCrossReference,
  PullRequestDetail,
  PullRequestFile,
  PullRequestCommit,
  PullRequestReviewCommentSide,
  PullRequestReviewInlineLocation,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { isPullRequestWorkflowTriggered } from './pullRequestWorkflowTriggers';
import { GitHubConfirmedNotFoundError } from '../../../domain/usecases/ClearDependedIssueURLUseCase';
import { StaleProjectItemError } from '../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import { FieldOption, Project } from '../../../domain/entities/Project';
import { Issue } from '../../../domain/entities/Issue';
import type { IssueUpdate } from '../../../domain/entities/IssueUpdate';
import { ProjectFieldWriteOutcome } from '../../../domain/entities/ProjectFieldWriteOutcome';
import { SearchedIssue } from '../../../domain/entities/SearchedIssue';
import { isPullRequestRelatedToIssue } from '../../../domain/services/pullRequestIssueRelation';
import { pullRequestUrlsFromCommentBodies } from '../../../domain/services/pullRequestUrlsFromResultJson';
import {
  StoryObjectMap,
  buildStoryObjectMap,
} from '../../../domain/entities/StoryObjectMap';
import { ApiV3IssueRepository } from './ApiV3IssueRepository';
import { normalizeGitHubRawUrl } from './gitHubRawUrl';
import {
  collectIssueCommentPagesReusingStoredPages,
  convertIssueCommentResponseItemsToStoredIssueCommentPage,
  convertStoredIssueCommentPagesToIssueComments,
  findStoredIssueCommentsReusableForIssueUpdatedAt,
  ISSUE_COMMENTS_PER_PAGE,
  IssueCommentResponseItem,
  RestIssueRepository,
  StoredIssueComment,
  StoredIssueCommentList,
  StoredIssueCommentPage,
} from './RestIssueRepository';
import {
  GraphqlProjectItemRepository,
  ProjectItem,
  ProjectItemLight,
} from './GraphqlProjectItemRepository';
import {
  CachedProjectIssues,
  deserializeItemUpdatedAtByItemId,
  deserializeStoryIssueUrlByOptionName,
  deserializeStoryOptions,
  isIssueArray,
  restoreIssueDateFields,
  isProject,
  buildStoryIssueUrlByOptionName,
  readProjectCacheWithPendingPatches,
  ProjectIssuesCacheDependencies,
  ProjectIssuesCacheRepository,
  ProjectIssuesCacheSession,
  StoryOptionEntry,
} from '../ProjectIssuesCacheRepository';
import {
  BaseGitHubRepository,
  isExhaustedReadTokenResponse,
  noReadTokens,
  type ReadTokenSource,
} from '../BaseGitHubRepository';
import {
  fetchGithubGraphql,
  postGithubGraphqlJson,
} from '../githubGraphqlClient';
import { normalizeFieldName } from '../utils';
import { LocalStorageRepository } from '../LocalStorageRepository';
import { localStorageCacheBaseDirectory } from '../localStorageCacheDirectory';
import { Member } from '../../../domain/entities/Member';
import { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import { isTransientApiError } from '../../../domain/usecases/isTransientApiError';
import {
  Sleep,
  realSleep,
  fetchWithGitHubRateLimitRetry,
  GithubRestRequestInfo,
  computeRateLimitResetIso,
  hasRateLimitSignals,
  GitHubAppReadRefusedError,
  GitHubRateLimitError,
} from './githubRateLimitRetry';
import { sanitizeRestPath } from '../githubRestClient';
import { secondaryRateLimitStateFilePath } from './githubSecondaryRateLimitBreaker';
import { fetchConditionallyCachedIssueRead } from './conditionalIssueReadCache';

export const FULL_ISSUE_FETCH_INTERVAL_MS = 60 * 60 * 1000;
const MAX_FULL_FETCH_WRITE_ATTEMPTS = 3;
type FullFetchMergeOutcome = {
  mergedIssues: Issue[];
  mergedProject: Project;
  writeConflict: unknown;
};
export const INCREMENTAL_FETCH_SKEW_BUFFER_MS = 5 * 60 * 1000;
export const ONE_DAY_MS = 24 * 60 * 60 * 1000;
export const LIGHT_SYNC_LAST_FETCHED_AT_PERSIST_INTERVAL_MS = 10 * 60 * 1000;
export const REQUIRED_CHECKS_CACHE_TTL_MS = 10 * 60 * 1000;
export const RELATED_OPEN_PRS_CACHE_TTL_MS = 10 * 60 * 1000;

type IssueFieldsPatch = Partial<
  Pick<
    Issue,
    | 'status'
    | 'statusEnteredAt'
    | 'dependedIssueUrls'
    | 'nextActionDate'
    | 'nextActionHour'
    | 'agent'
    | 'agentOptionId'
    | 'story'
    | 'storyOptionId'
  >
>;

const buildStoryOptions = (project: Project): StoryOptionEntry[] =>
  project.story?.stories.map((s) => ({
    name: s.name,
    description: s.description ?? '',
  })) ?? [];

const buildItemUpdatedAtByItemIdOfResultingIssues = (
  resultingIssues: Issue[],
  projectItemsObservedByFullFetch: ProjectItem[],
): Record<string, string> => {
  const resultingItemIds = new Set(
    resultingIssues.map((issue) => issue.itemId),
  );
  return Object.fromEntries(
    projectItemsObservedByFullFetch
      .filter((item) => resultingItemIds.has(item.id))
      .map((item) => [item.id, item.updatedAt]),
  );
};

const isLightItemNeverSyncedOrUpdatedAfterItsWatermark = (
  lightItem: ProjectItemLight,
  itemUpdatedAtByItemId: Readonly<Record<string, string>>,
): boolean =>
  !Object.hasOwn(itemUpdatedAtByItemId, lightItem.id) ||
  new Date(lightItem.updatedAt).getTime() >
    new Date(itemUpdatedAtByItemId[lightItem.id]).getTime();

const parseDependedIssueUrls = (
  dependedIssueUrlFieldText: string | null | undefined,
): Issue['dependedIssueUrls'] =>
  dependedIssueUrlFieldText
    ?.split(',')
    .map((url) => url.trim())
    .filter((url) => url.length > 0) ?? [];

type CachedRelatedOpenPrs = {
  fetchedAtMs: number;
  prs: Array<Omit<RelatedPullRequest, 'createdAt'> & { createdAt: string }>;
};

type CiContextDiskCache = {
  etag: string | null;
  combinedStatusEtag?: string | null;
  contexts: CiContextNode[];
  fetchedAt: string;
  unreadable?: boolean;
};

function isCiContextDiskCache(value: unknown): value is CiContextDiskCache {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'etag' in value &&
    (value.etag === null || typeof value.etag === 'string') &&
    'contexts' in value &&
    Array.isArray(value.contexts) &&
    'fetchedAt' in value &&
    typeof value.fetchedAt === 'string' &&
    (!('unreadable' in value) || typeof value.unreadable === 'boolean')
  );
}

type RequiredCheckNamesDiskCache = {
  fetchedAtMs: number;
  names: string[];
  unreadable?: boolean;
};

function isRequiredCheckNamesDiskCache(
  value: unknown,
): value is RequiredCheckNamesDiskCache {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'fetchedAtMs' in value &&
    typeof value.fetchedAtMs === 'number' &&
    'names' in value &&
    Array.isArray(value.names) &&
    value.names.every((n: unknown) => typeof n === 'string') &&
    (!('unreadable' in value) || typeof value.unreadable === 'boolean')
  );
}

function isCachedRelatedOpenPr(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'ciStatusAvailability' in value &&
    (value.ciStatusAvailability === 'AVAILABLE' ||
      value.ciStatusAvailability === 'UNAVAILABLE')
  );
}

function isCachedRelatedOpenPrs(value: unknown): value is CachedRelatedOpenPrs {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'fetchedAtMs' in value &&
    typeof value.fetchedAtMs === 'number' &&
    'prs' in value &&
    Array.isArray(value.prs) &&
    value.prs.every(isCachedRelatedOpenPr)
  );
}

function filterRelatedOpenPrsByCiStatusAvailability(
  prs: RelatedPullRequest[],
  includeCiStatusUnavailable: boolean,
): RelatedPullRequest[] {
  if (includeCiStatusUnavailable) return prs;
  return prs.filter((pr) => pr.ciStatusAvailability !== 'UNAVAILABLE');
}

const SELF_AUTHORED_REVIEW_REFUSAL =
  'Can not request changes on your own pull request';

type TimelineItem = {
  __typename: string;
  willCloseTarget?: boolean;
  source?: {
    __typename: string;
    url?: string;
    number?: number;
    body?: string | null;
    state?: string;
    createdAt?: string;
    isDraft?: boolean;
    mergeable?: string;
    headRefName?: string;
    baseRefName?: string;
    baseRef?: {
      name: string;
    } | null;
  };
};

type IssueTimelineResponse = {
  data?: {
    repository?: {
      issue?: {
        comments?: {
          pageInfo?: {
            endCursor: string | null;
            hasNextPage: boolean;
          } | null;
          nodes: ({ body: string } | null)[] | null;
        } | null;
        timelineItems: {
          pageInfo: {
            endCursor: string;
            hasNextPage: boolean;
          } | null;
          nodes: (TimelineItem | null)[] | null;
        } | null;
      };
    };
  };
  errors?: Array<{ message: string }>;
};

type CiContextNode =
  | {
      __typename: 'CheckRun';
      name: string;
      conclusion: string | null;
      databaseId: number;
    }
  | {
      __typename: 'StatusContext';
      context: string;
      state: string;
    };

type PrStatusComputationData = {
  isCiAbsentFromRepository?: boolean;
  isDraft?: boolean;
  mergeable?: string;
  reviewDecision?: string | null;
  requiredCheckNames: string[];
  ciContexts: CiContextNode[];
  reviewThreads: Array<{
    isResolved: boolean;
  }>;
};

// One GraphQL query carrying this many aliased pull requests costs the same
// single rate-limit point as a query carrying one, measured against the live
// API by reading the rateLimit cost field it returns.
const SLIM_PULL_REQUEST_BATCH_SIZE = 100;
const SLIM_PULL_REQUEST_REVIEW_THREADS_PAGE_SIZE = 100;
const RELATED_OPEN_PULL_REQUEST_URLS_BATCH_SIZE = 100;
const RELATED_OPEN_PULL_REQUEST_URLS_TIMELINE_PAGE_SIZE = 100;
const ISSUE_EVENTS_PAGE_SIZE = 100;
const ISSUE_EVENT_COUNT_AT_WHICH_GITHUB_STOPS_LISTING_ISSUE_EVENTS = 310;
const REOPENED_TIMELINE_ITEM_COUNT_AT_WHICH_GITHUB_STOPS_LISTING_REOPENED_TIMELINE_ITEMS = 310;

type RelatedOpenPrUrlReference = {
  issueUrl: string;
  owner: string;
  repo: string;
  issueNumber: number;
};

type RelatedOpenPrUrlLookup =
  | { kind: 'decided'; reference: RelatedOpenPrUrlReference; prUrls: string[] }
  | {
      kind: 'recorded';
      reference: RelatedOpenPrUrlReference;
      timelinePrUrls: string[];
      recordedPrUrls: string[];
    };

const recordedPrUrlsOfLookups = (lookups: RelatedOpenPrUrlLookup[]): string[] =>
  lookups.flatMap((lookup) =>
    lookup.kind === 'recorded' ? lookup.recordedPrUrls : [],
  );

type IssueRelatedOpenPullRequestUrlsBatchResponse = {
  data?: Record<
    string,
    {
      issue?: {
        comments?: {
          pageInfo: {
            endCursor: string | null;
            hasNextPage: boolean;
          };
          nodes: ({ body: string } | null)[];
        } | null;
        timelineItems: {
          pageInfo: {
            endCursor: string | null;
            hasNextPage: boolean;
          };
          nodes: (TimelineItem | null)[];
        };
      } | null;
    } | null
  > | null;
  errors?: Array<{
    message: string;
    type?: string;
    path?: Array<string | number>;
  }>;
};

type SlimPullRequestNodeResponse = {
  url: string;
  state: string;
  isDraft?: boolean;
  headRefName?: string;
  baseRefName?: string;
  mergeable?: string;
  mergeStateStatus?: string | null;
  headRefOid?: string;
  reviewDecision?: string;
  reviewThreads?: {
    pageInfo: {
      endCursor: string | null;
      hasNextPage: boolean;
    };
    nodes: Array<{
      isResolved: boolean;
    }>;
  };
};

type SlimPullRequestBatchResponse = {
  data?: Record<
    string,
    { pullRequest?: SlimPullRequestNodeResponse | null } | null
  > | null;
  errors?: Array<{
    message: string;
    type?: string;
    path?: Array<string | number>;
  }>;
};

type SlimPullRequestReviewThreadsBatchResponse = {
  data?: Record<
    string,
    {
      pullRequest?: {
        reviewThreads?: {
          pageInfo: {
            endCursor: string | null;
            hasNextPage: boolean;
          };
          nodes: Array<{ isResolved: boolean }>;
        } | null;
      } | null;
    } | null
  > | null;
  errors?: Array<{
    message: string;
    type?: string;
    path?: Array<string | number>;
  }>;
};

type SlimPullRequestResponse = {
  data?: {
    repository?: {
      pullRequest?: {
        url: string;
        state: string;
        isDraft?: boolean;
        headRefName?: string;
        baseRefName?: string;
        mergeable?: string;
        headRefOid?: string;
        reviewDecision?: string;
        reviewThreads?: {
          pageInfo: {
            endCursor: string | null;
            hasNextPage: boolean;
          };
          nodes: Array<{
            isResolved: boolean;
          }>;
        };
      } | null;
    } | null;
  };
  errors?: Array<{ message: string }>;
};

const isAcceptedRelatedPullRequestState = (
  state: string,
  includeClosedPullRequests: boolean,
): boolean =>
  state === 'OPEN' || (includeClosedPullRequests && state === 'CLOSED');

type SlimPullRequest = {
  url: string;
  state: string;
  isDraft?: boolean;
  headRefName?: string;
  baseRefName?: string;
  mergeable?: string;
  mergeStateStatus?: string | null;
  headRefOid?: string;
  reviewThreads: Array<{
    isResolved: boolean;
  }>;
  reviewDecision?: string;
};

type BranchRulesResponseItem = {
  type: string;
  parameters?: {
    required_status_checks?: Array<{
      context: string;
    }>;
  };
};

type BranchDetailResponse = {
  protection?: {
    required_status_checks?: {
      contexts?: string[];
    } | null;
  } | null;
};

type CheckRunsResponse = {
  total_count: number;
  check_runs: Array<{
    id: number;
    name: string;
    conclusion: string | null;
  }>;
};

type CheckSuitesResponse = {
  total_count: number;
  check_suites: Array<{
    id: number;
  }>;
};

type CombinedStatusResponse = {
  statuses: Array<{
    context: string;
    state: string;
  }>;
};

type PullRequestMergeabilityResponse = {
  data?: {
    repository?: {
      pullRequest?: {
        mergeable?: string | null;
        mergeStateStatus?: string | null;
      } | null;
    } | null;
  };
  errors?: Array<{ message: string }>;
};

function isIssueTimelineResponse(
  value: unknown,
): value is IssueTimelineResponse {
  if (typeof value !== 'object' || value === null) return false;
  return true;
}

function isSlimPullRequestResponse(
  value: unknown,
): value is SlimPullRequestResponse {
  if (typeof value !== 'object' || value === null) return false;
  return true;
}

function isSlimPullRequestBatchResponse(
  value: unknown,
): value is SlimPullRequestBatchResponse {
  if (typeof value !== 'object' || value === null) return false;
  return true;
}

function isSlimPullRequestReviewThreadsBatchResponse(
  value: unknown,
): value is SlimPullRequestReviewThreadsBatchResponse {
  if (typeof value !== 'object' || value === null) return false;
  return true;
}

function isIssueRelatedOpenPullRequestUrlsBatchResponse(
  value: unknown,
): value is IssueRelatedOpenPullRequestUrlsBatchResponse {
  if (typeof value !== 'object' || value === null) return false;
  return true;
}

function isBranchRulesResponse(
  value: unknown,
): value is BranchRulesResponseItem[] {
  return Array.isArray(value);
}

function isBranchDetailResponse(value: unknown): value is BranchDetailResponse {
  if (typeof value !== 'object' || value === null) return false;
  return true;
}

type WorkflowListResponse = {
  workflows: Array<{ path: string; state: string }>;
};

type WorkflowFileResponse = {
  encoding: 'base64';
  content: string;
};

function isWorkflowListResponse(value: unknown): value is WorkflowListResponse {
  return (
    isRecord(value) &&
    Array.isArray(value.workflows) &&
    value.workflows.every(
      (workflow) =>
        isRecord(workflow) &&
        typeof workflow.path === 'string' &&
        typeof workflow.state === 'string',
    )
  );
}

function isWorkflowFileResponse(value: unknown): value is WorkflowFileResponse {
  return (
    isRecord(value) &&
    value.encoding === 'base64' &&
    typeof value.content === 'string'
  );
}

function isCheckRunsResponse(value: unknown): value is CheckRunsResponse {
  if (typeof value !== 'object' || value === null) return false;
  return 'check_runs' in value && Array.isArray(value.check_runs);
}

function isCheckSuitesResponse(value: unknown): value is CheckSuitesResponse {
  if (typeof value !== 'object' || value === null) return false;
  return 'check_suites' in value && Array.isArray(value.check_suites);
}

function isCombinedStatusResponse(
  value: unknown,
): value is CombinedStatusResponse {
  if (typeof value !== 'object' || value === null) return false;
  return 'statuses' in value && Array.isArray(value.statuses);
}

type AuthenticatedUserResponse = {
  login: string;
};

function isAuthenticatedUserResponse(
  value: unknown,
): value is AuthenticatedUserResponse {
  if (typeof value !== 'object' || value === null) return false;
  if (!('login' in value)) return false;
  return typeof value.login === 'string';
}

function isPullRequestMergeabilityResponse(
  value: unknown,
): value is PullRequestMergeabilityResponse {
  if (typeof value !== 'object' || value === null) return false;
  return true;
}

type PullRequestFilesResponseItem = {
  filename: string;
};

function isPullRequestFilesResponse(
  value: unknown,
): value is PullRequestFilesResponseItem[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    (item) => typeof item === 'object' && item !== null && 'filename' in item,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

type PullRequestReviewCommentResponseItem = {
  path: string;
  line: number;
  side: PullRequestReviewCommentSide;
  body: string;
  created_at: string;
};

function isPullRequestReviewCommentResponseItem(
  value: unknown,
): value is PullRequestReviewCommentResponseItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.path === 'string' &&
    typeof value.line === 'number' &&
    (value.side === 'LEFT' || value.side === 'RIGHT') &&
    typeof value.body === 'string' &&
    typeof value.created_at === 'string'
  );
}

type IssueEventResponseItem = {
  event: string;
  created_at: string;
};

function isIssueEventsResponse(
  value: unknown,
): value is IssueEventResponseItem[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    (item) => typeof item === 'object' && item !== null && 'event' in item,
  );
}

type IssueEventListingReopenedEventScan =
  | {
      listingOutcome: 'listedEveryEvent';
      latestReopenedEventAt: Date | null;
    }
  | {
      listingOutcome: 'stoppedAtGitHubIssueEventListingLimit';
    };

type IssueLatestReopenedTimelineItemResponse = {
  data: {
    repository: {
      issue: {
        timelineItems: {
          totalCount: number;
          nodes: { createdAt: string }[];
        };
      };
    };
  };
};

function isIssueLatestReopenedTimelineItemResponse(
  value: unknown,
): value is IssueLatestReopenedTimelineItemResponse {
  if (!isRecord(value)) return false;
  const data: unknown = value.data;
  if (!isRecord(data)) return false;
  const repository: unknown = data.repository;
  if (!isRecord(repository)) return false;
  const issue: unknown = repository.issue;
  if (!isRecord(issue)) return false;
  const timelineItems: unknown = issue.timelineItems;
  if (!isRecord(timelineItems)) return false;
  const nodes: unknown = timelineItems.nodes;
  return (
    typeof timelineItems.totalCount === 'number' &&
    Array.isArray(nodes) &&
    nodes.every((node) => isRecord(node) && typeof node.createdAt === 'string')
  );
}

type IssueUserContentEditsResponse = {
  data: {
    repository: {
      issue: {
        userContentEdits: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: { diff: string | null }[];
        };
      };
    };
  };
};

function isIssueUserContentEditsResponse(
  value: unknown,
): value is IssueUserContentEditsResponse {
  if (!isRecord(value)) return false;
  const data: unknown = value.data;
  if (!isRecord(data)) return false;
  const repository: unknown = data.repository;
  if (!isRecord(repository)) return false;
  const issue: unknown = repository.issue;
  if (!isRecord(issue)) return false;
  const userContentEdits: unknown = issue.userContentEdits;
  if (!isRecord(userContentEdits)) return false;
  const pageInfo: unknown = userContentEdits.pageInfo;
  if (!isRecord(pageInfo)) return false;
  const nodes: unknown = userContentEdits.nodes;
  return (
    typeof pageInfo.hasNextPage === 'boolean' &&
    (typeof pageInfo.endCursor === 'string' || pageInfo.endCursor === null) &&
    Array.isArray(nodes) &&
    nodes.every(
      (node) =>
        isRecord(node) && (typeof node.diff === 'string' || node.diff === null),
    )
  );
}

type IssueLatestReopenedTimelineItemListing =
  | {
      listingOutcome: 'listedEveryReopenedTimelineItem';
      latestReopenedTimelineItemCreatedAt: Date | null;
    }
  | {
      listingOutcome: 'stoppedAtGitHubReopenedTimelineItemListingLimit';
      lastListedReopenedTimelineItemCreatedAt: Date;
    };

type RepositoryIssueEventFeedResponseItem = {
  event: string;
  created_at: string;
  issue: { number: number };
};

function isRepositoryIssueEventFeedResponseItem(
  value: unknown,
): value is RepositoryIssueEventFeedResponseItem {
  if (!isRecord(value)) return false;
  const issue: unknown = value.issue;
  return (
    typeof value.event === 'string' &&
    typeof value.created_at === 'string' &&
    isRecord(issue) &&
    typeof issue.number === 'number'
  );
}

function isRepositoryIssueEventFeedResponse(
  value: unknown,
): value is RepositoryIssueEventFeedResponseItem[] {
  return (
    Array.isArray(value) && value.every(isRepositoryIssueEventFeedResponseItem)
  );
}

function listGraphqlResponseErrors(value: unknown): unknown[] {
  if (!isRecord(value)) return [];
  const errors: unknown = value.errors;
  return Array.isArray(errors) ? errors : [];
}

type RestPullRequestCiStatusResponse = {
  html_url: string;
  state: string;
  draft: boolean;
  created_at: string;
  mergeable: boolean | null;
  head: { ref: string; sha: string };
  base: { ref: string };
};

function isRestPullRequestCiStatusResponse(
  value: unknown,
): value is RestPullRequestCiStatusResponse {
  if (!isRecord(value)) return false;
  const head: unknown = value.head;
  const base: unknown = value.base;
  return (
    typeof value.html_url === 'string' &&
    typeof value.state === 'string' &&
    typeof value.draft === 'boolean' &&
    typeof value.created_at === 'string' &&
    (value.mergeable === null || typeof value.mergeable === 'boolean') &&
    isRecord(head) &&
    typeof head.ref === 'string' &&
    typeof head.sha === 'string' &&
    isRecord(base) &&
    typeof base.ref === 'string'
  );
}

export const graphqlMergeableFromRestMergeable = (
  mergeable: boolean | null,
): string => {
  if (mergeable === true) {
    return 'MERGEABLE';
  }
  if (mergeable === false) {
    return 'CONFLICTING';
  }
  return 'UNKNOWN';
};

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isLoginContainer(value: unknown): value is { login: string } {
  return isRecord(value) && typeof value.login === 'string';
}

function isRefContainer(value: unknown): value is { ref: string } {
  return isRecord(value) && typeof value.ref === 'string';
}

function isRepoMergeSettings(
  value: unknown,
): value is { allow_squash_merge?: boolean; allow_rebase_merge?: boolean } {
  return isRecord(value);
}

type IssueOrPullRequestBodyResponse = {
  body: string | null;
};

function isIssueOrPullRequestBodyResponse(
  value: unknown,
): value is IssueOrPullRequestBodyResponse {
  return isRecord(value) && isNullableString(value.body);
}

type IssueOrPullRequestStateResponse = {
  state: string;
  title: string;
  state_reason?: string | null;
};

function isIssueOrPullRequestStateResponse(
  value: unknown,
): value is IssueOrPullRequestStateResponse {
  return (
    isRecord(value) &&
    typeof value.state === 'string' &&
    typeof value.title === 'string' &&
    (value.state_reason === undefined || isNullableString(value.state_reason))
  );
}

function isIssueCommentsResponseItem(
  value: unknown,
): value is IssueCommentResponseItem {
  if (!isRecord(value)) return false;
  const userValid = value.user === null || isLoginContainer(value.user);
  return (
    typeof value.id === 'number' &&
    userValid &&
    isNullableString(value.body) &&
    typeof value.created_at === 'string'
  );
}

function isIssueCommentsResponse(
  value: unknown,
): value is IssueCommentResponseItem[] {
  return Array.isArray(value) && value.every(isIssueCommentsResponseItem);
}

const isStoredIssueComment = (value: unknown): value is StoredIssueComment =>
  isRecord(value) &&
  typeof value.id === 'number' &&
  typeof value.author === 'string' &&
  typeof value.body === 'string' &&
  typeof value.createdAt === 'string';

const isStoredIssueCommentPage = (
  value: unknown,
): value is StoredIssueCommentPage =>
  isRecord(value) &&
  isNullableString(value.etag) &&
  Array.isArray(value.comments) &&
  value.comments.every(isStoredIssueComment);

const isStoredIssueCommentList = (
  value: unknown,
): value is StoredIssueCommentList =>
  isRecord(value) &&
  isNullableString(value.issueUpdatedAt) &&
  Array.isArray(value.pages) &&
  value.pages.every(isStoredIssueCommentPage);

const buildStoredIssueCommentListKey = (
  owner: string,
  repo: string,
  issueNumber: number,
): string => `issueOrPullRequestComments/${owner}/${repo}/${issueNumber}`;

const readStoredIssueCommentListRevalidationRevision = (
  storedValue: unknown,
): number =>
  isRecord(storedValue) && typeof storedValue.revalidationRevision === 'number'
    ? storedValue.revalidationRevision
    : 0;

type IssueCommentIdResponseItem = {
  id: number;
};

function isIssueCommentIdResponseItem(
  value: unknown,
): value is IssueCommentIdResponseItem {
  return isRecord(value) && typeof value.id === 'number';
}

function isIssueCommentIdResponse(
  value: unknown,
): value is IssueCommentIdResponseItem[] {
  return Array.isArray(value) && value.every(isIssueCommentIdResponseItem);
}

type PullRequestDetailResponse = {
  title: string;
  state: string;
  merged: boolean;
  draft: boolean;
  additions: number;
  deletions: number;
  changed_files: number;
  head: { ref: string; sha: string };
  base: { ref: string };
  user: { login: string } | null;
  body: string | null;
};

function isPullRequestDetailResponse(
  value: unknown,
): value is PullRequestDetailResponse {
  if (!isRecord(value)) return false;
  const userValid = value.user === null || isLoginContainer(value.user);
  return (
    typeof value.title === 'string' &&
    typeof value.state === 'string' &&
    typeof value.merged === 'boolean' &&
    typeof value.draft === 'boolean' &&
    typeof value.additions === 'number' &&
    typeof value.deletions === 'number' &&
    typeof value.changed_files === 'number' &&
    isRefContainer(value.head) &&
    isRefContainer(value.base) &&
    userValid &&
    isNullableString(value.body)
  );
}

type PullRequestDetailFilesResponseItem = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  raw_url?: string;
};

function isPullRequestDetailFilesResponseItem(
  value: unknown,
): value is PullRequestDetailFilesResponseItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.filename === 'string' &&
    typeof value.status === 'string' &&
    typeof value.additions === 'number' &&
    typeof value.deletions === 'number' &&
    (value.patch === undefined || typeof value.patch === 'string') &&
    (value.raw_url === undefined || typeof value.raw_url === 'string')
  );
}

function isPullRequestDetailFilesResponse(
  value: unknown,
): value is PullRequestDetailFilesResponseItem[] {
  return (
    Array.isArray(value) && value.every(isPullRequestDetailFilesResponseItem)
  );
}

type PullRequestCommitsResponseItem = {
  sha: string;
  commit: {
    message: string;
    author: { name: string; date: string } | null;
  };
};

function isCommitAuthor(
  value: unknown,
): value is { name: string; date: string } {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.date === 'string'
  );
}

function isPullRequestCommitsResponseItem(
  value: unknown,
): value is PullRequestCommitsResponseItem {
  if (!isRecord(value)) return false;
  if (typeof value.sha !== 'string') return false;
  if (!isRecord(value.commit)) return false;
  if (typeof value.commit.message !== 'string') return false;
  return value.commit.author === null || isCommitAuthor(value.commit.author);
}

function isPullRequestCommitsResponse(
  value: unknown,
): value is PullRequestCommitsResponseItem[] {
  return Array.isArray(value) && value.every(isPullRequestCommitsResponseItem);
}

const buildIssueCrossReferencesQuery = (
  target: 'issue' | 'pullRequest',
): string => `
  query IssueCrossReferences($owner: String!, $repo: String!, $issueNumber: Int!, $after: String) {
    repository(owner: $owner, name: $repo) {
      ${target}(number: $issueNumber) {
        timelineItems(first: 100, after: $after, itemTypes: [CROSS_REFERENCED_EVENT]) {
          pageInfo {
            endCursor
            hasNextPage
          }
          nodes {
            __typename
            ... on CrossReferencedEvent {
              createdAt
              source {
                __typename
                ... on Issue {
                  number
                  title
                  state
                  stateReason
                  url
                  repository {
                    nameWithOwner
                  }
                }
                ... on PullRequest {
                  number
                  title
                  state
                  url
                  repository {
                    nameWithOwner
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

type CrossReferenceTimelineContainer = {
  timelineItems?: {
    nodes?: unknown[];
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
  };
} | null;

type IssueCrossReferencesResponse = {
  data?: {
    repository?: {
      issue?: CrossReferenceTimelineContainer;
      pullRequest?: CrossReferenceTimelineContainer;
    } | null;
  };
  errors?: unknown[];
};

const isIssueCrossReferencesResponse = (
  value: unknown,
): value is IssueCrossReferencesResponse =>
  typeof value === 'object' && value !== null;

const readString = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const readNumber = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;

const readRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value))
    : null;

const toIssueCrossReferenceSource = (
  source: Record<string, unknown>,
): IssueCrossReference['source'] | null => {
  const repositoryNameWithOwner = readString(
    readRecord(source.repository)?.nameWithOwner,
  );
  const number = readNumber(source.number);
  const title = readString(source.title);
  const url = readString(source.url);
  const state = readString(source.state);
  if (
    repositoryNameWithOwner === null ||
    number === null ||
    title === null ||
    url === null ||
    state === null
  ) {
    return null;
  }
  if (source.__typename === 'PullRequest') {
    const prState =
      state === 'MERGED' ? 'merged' : state === 'OPEN' ? 'open' : 'closed';
    return {
      kind: 'pull_request',
      repositoryNameWithOwner,
      number,
      title,
      state: prState,
      stateReason: null,
      url,
    };
  }
  if (source.__typename === 'Issue') {
    const stateReason = readString(source.stateReason);
    return {
      kind: 'issue',
      repositoryNameWithOwner,
      number,
      title,
      state: state === 'OPEN' ? 'open' : 'closed',
      stateReason:
        stateReason === 'COMPLETED'
          ? 'completed'
          : stateReason === 'NOT_PLANNED' || stateReason === 'DUPLICATE'
            ? 'not_planned'
            : null,
      url,
    };
  }
  return null;
};

const isCrossReferenceToIssueOrPullRequest = (node: unknown): boolean => {
  const event = readRecord(node);
  const source = readRecord(event?.source);
  return (
    event?.__typename === 'CrossReferencedEvent' &&
    (source?.__typename === 'Issue' || source?.__typename === 'PullRequest')
  );
};

const toIssueCrossReference = (node: unknown): IssueCrossReference | null => {
  const event = readRecord(node);
  if (event?.__typename !== 'CrossReferencedEvent') {
    return null;
  }
  const source = readRecord(event.source);
  const createdAt = readString(event.createdAt);
  if (source === null || createdAt === null) {
    return null;
  }
  const mappedSource = toIssueCrossReferenceSource(source);
  if (mappedSource === null) {
    return null;
  }
  return { referencedAt: new Date(createdAt), source: mappedSource };
};

export class ApiV3CheerioRestIssueRepository
  extends BaseGitHubRepository
  implements IssueRepository
{
  constructor(
    readonly apiV3IssueRepository: Pick<
      ApiV3IssueRepository,
      'searchIssue' | 'listIssuesCreatedSince'
    >,
    readonly restIssueRepository: Pick<
      RestIssueRepository,
      | 'createNewIssue'
      | 'updateIssue'
      | 'updateIssueTitle'
      | 'updateIssueBody'
      | 'updateIssueCommentBody'
      | 'createComment'
      | 'getIssue'
      | 'updateLabels'
      | 'removeLabel'
      | 'updateAssigneeList'
      | 'searchIssues'
      | 'isRepositoryArchived'
      | 'getIssueSummariesByLabelAndState'
      | 'getOrCreateLabel'
    >,
    readonly graphqlProjectItemRepository: Pick<
      GraphqlProjectItemRepository,
      | 'fetchProjectItems'
      | 'fetchProjectItemsLight'
      | 'fetchProjectItemsByIds'
      | 'fetchProjectItemByUrl'
      | 'getProjectItemById'
      | 'updateProjectField'
      | 'clearProjectField'
      | 'updateProjectTextField'
      | 'addIssueToProject'
      | 'removeItemFromProjectByIssueUrl'
    >,
    readonly localStorageCacheRepository: ProjectIssuesCacheDependencies,
    readonly projectRepository: Pick<ProjectRepository, 'getProject'>,
    readonly dateRepository: DateRepository,
    readonly localStorageRepository: LocalStorageRepository,
    readonly ghToken: string = process.env.GH_TOKEN || 'dummy',
    readonly sleep: Sleep = realSleep,
    readTokenSource: ReadTokenSource = noReadTokens,
    readonly statusChangeNotifier: StatusChangeNotifier = noStatusChangeNotifier,
    readonly syncWritesOffloadedToFoldWorker: boolean = false,
  ) {
    super(localStorageRepository, ghToken, readTokenSource);
    this.projectIssuesCacheRepository = new ProjectIssuesCacheRepository(
      localStorageCacheRepository,
    );
  }

  private readonly projectIssuesCacheRepository: ProjectIssuesCacheRepository;

  private readonly recentlyUpdatedIssuesByUrl = new Map<
    string,
    Map<string, { etag: string | null; updates: IssueUpdate[] }>
  >();

  listRecentlyUpdatedIssues = async (
    repositoryNameWithOwner: string,
    since: Date | null = null,
  ): Promise<IssueUpdate[]> => {
    const baseUrl =
      'https://api.github.com/repos/' +
      `${repositoryNameWithOwner}/issues?state=all&sort=updated&direction=desc&per_page=100`;
    const updates: IssueUpdate[] = [];
    let page = 1;
    while (true) {
      const pageUrl =
        since === null
          ? baseUrl
          : `${baseUrl}&since=${encodeURIComponent(since.toISOString())}${
              page > 1 ? `&page=${page}` : ''
            }`;
      let selectedToken = this.ghToken;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) => {
          selectedToken = token;
          const entries = this.recentlyUpdatedIssuesByUrl.get(pageUrl);
          const previous = entries?.get(token);
          return fetch(pageUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
              ...(previous?.etag ? { 'If-None-Match': previous.etag } : {}),
            },
          });
        },
        { method: 'GET', path: `/repos/${repositoryNameWithOwner}/issues` },
      );
      const entries = this.recentlyUpdatedIssuesByUrl.get(pageUrl);
      const previous = entries?.get(selectedToken);
      if (response.status === 304 && previous !== undefined) {
        updates.push(...previous.updates);
        if (since === null || previous.updates.length < 100) return updates;
        page += 1;
        continue;
      }
      if (!response.ok) {
        await this.throwGitHubError(
          `GitHub REST issue update request for ${repositoryNameWithOwner}`,
          response,
        );
      }
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) {
        throw new Error(
          `GitHub REST issue update response was invalid for ${repositoryNameWithOwner}`,
        );
      }
      const pageUpdates = payload.flatMap((item): IssueUpdate[] => {
        if (!isRecord(item)) return [];
        const issueUrl = readString(item.html_url);
        const updatedAt = readString(item.updated_at);
        const commentCount = item.comments;
        if (
          issueUrl === null ||
          updatedAt === null ||
          typeof commentCount !== 'number'
        ) {
          return [];
        }
        return [
          { url: issueUrl, updatedAt: new Date(updatedAt), commentCount },
        ];
      });
      updates.push(...pageUpdates);
      const updatedEntries =
        entries ??
        new Map<string, { etag: string | null; updates: IssueUpdate[] }>();
      updatedEntries.delete(selectedToken);
      updatedEntries.set(selectedToken, {
        etag: response.headers.get('etag'),
        updates: pageUpdates,
      });
      this.recentlyUpdatedIssuesByUrl.delete(pageUrl);
      this.recentlyUpdatedIssuesByUrl.set(pageUrl, updatedEntries);
      while (this.recentlyUpdatedIssuesByUrl.size > 100) {
        const oldestUrl = this.recentlyUpdatedIssuesByUrl.keys().next().value;
        if (typeof oldestUrl !== 'string') break;
        this.recentlyUpdatedIssuesByUrl.delete(oldestUrl);
      }
      if (since === null || pageUpdates.length < 100) return updates;
      page += 1;
    }
  };

  getProjectItemById = (projectItemId: string) =>
    this.graphqlProjectItemRepository.getProjectItemById(projectItemId);

  private readonly pendingCacheUpdateByIssueUrl = new Map<string, string>();

  private readonly commitCiContextsInMemoryCache = new Map<
    string,
    { contexts: CiContextNode[]; unreadable?: boolean }
  >();

  private readonly getAllIssuesRefreshMemo = new Map<
    Project['id'],
    {
      issues: Issue[];
      project: Project;
      cacheUsed: boolean;
      statusByItemId: Map<Issue['itemId'], Issue['status']>;
    }
  >();

  private readonly getAllIssuesInFlight = new Map<
    Project['id'],
    Promise<{ issues: Issue[]; project: Project; cacheUsed: boolean }>
  >();

  private readonly refreshGenerationByProjectId = new Map<
    Project['id'],
    number
  >();

  private readonly lastIssuesFetchedAtByProjectId = new Map<
    Project['id'],
    string
  >();

  getLastIssuesFetchedAt = (projectId: Project['id']): string | null =>
    this.lastIssuesFetchedAtByProjectId.get(projectId) ?? null;

  readCachedIssues = async (
    projectId: Project['id'],
  ): Promise<{ issues: Issue[]; lastFetchedAt: string } | null> => {
    const cache = await this.projectIssuesCacheRepository.withoutLock(
      projectId,
      (session) => this.readCachedProjectIssues(projectId, session),
    );
    return cache === null
      ? null
      : { issues: cache.issues, lastFetchedAt: cache.lastFetchedAt };
  };

  private fetchWithRateLimitRetry = (
    request: () => Promise<Response>,
    requestInfo: GithubRestRequestInfo = {},
  ): Promise<Response> =>
    fetchWithGitHubRateLimitRetry(
      request,
      this.sleep,
      Date.now,
      false,
      false,
      secondaryRateLimitStateFilePath(),
      requestInfo,
    );

  /**
   * Variant for content-creating requests (POST / PUT / PATCH / DELETE).
   * Checks the shared secondary rate limit circuit breaker before issuing
   * the request so that a block discovered by one process immediately
   * silences all other processes on the host.
   */
  private fetchReadWithRateLimitRetry = (
    request: (token: string) => Promise<Response>,
    requestInfo: GithubRestRequestInfo = {},
  ): Promise<Response> =>
    this.withReadToken('core', async (token) => {
      const response = await this.fetchWithRateLimitRetry(
        () => request(token),
        requestInfo,
      );
      if (
        token !== this.ghToken &&
        response.status !== 304 &&
        (await isExhaustedReadTokenResponse(response))
      ) {
        throw new GitHubRateLimitError(
          `HTTP ${response.status} from a GitHub App read token for ${requestInfo.path ?? 'a GitHub REST read'}`,
        );
      }
      if (token !== this.ghToken && response.status !== 304 && !response.ok) {
        throw new GitHubAppReadRefusedError(
          response.status,
          requestInfo.path ?? 'a GitHub REST read',
        );
      }
      return response;
    });

  private fetchWithRateLimitRetryForWrite = (
    request: () => Promise<Response>,
    requestInfo: GithubRestRequestInfo = {},
  ): Promise<Response> =>
    fetchWithGitHubRateLimitRetry(
      request,
      this.sleep,
      Date.now,
      false,
      true,
      secondaryRateLimitStateFilePath(),
      requestInfo,
    );

  private throwGitHubError = async (
    prefix: string,
    response: Response,
  ): Promise<never> => {
    const bodyText = await response.clone().text();
    const isRateLimit = hasRateLimitSignals(
      response.status,
      response.headers,
      bodyText,
    );
    const formatted = await this.formatGitHubErrorWithStatus(response);
    const message = `${prefix}: ${formatted}`;
    if (isRateLimit) {
      throw new GitHubRateLimitError(
        message,
        computeRateLimitResetIso(response.headers),
      );
    }
    throw new Error(message);
  };

  private evictAndThrowStaleProjectItemErrorOrRethrow = async (
    error: unknown,
    project: Project,
    itemId: string,
  ): Promise<never> => {
    if (
      error instanceof Error &&
      (error.message.includes(
        'Could not resolve to a node with the global id',
      ) ||
        error.message.includes('The item does not exist in the project'))
    ) {
      this.getAllIssuesRefreshMemo.delete(project.id);
      await this.projectIssuesCacheRepository.removeIssueByItemId(
        project.id,
        itemId,
      );
      throw new StaleProjectItemError(itemId);
    }
    throw error;
  };

  updateStatus: (
    project: Project,
    issue: Issue,
    statusId: string,
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void> = async (
    project,
    issue,
    statusId,
    cacheRefusedWrite = true,
  ) => {
    let outcome: ProjectFieldWriteOutcome;
    try {
      outcome = await this.graphqlProjectItemRepository.updateProjectField(
        project.id,
        project.status.fieldId,
        issue.itemId,
        { singleSelectOptionId: statusId },
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        issue.itemId,
      );
      throw error;
    }
    const statusOption = project.status.statuses.find((s) => s.id === statusId);
    if (outcome === 'skipped' && !cacheRefusedWrite) return 'skipped';
    const nextStatus = statusOption?.name ?? null;
    const writtenAt =
      outcome === 'skipped' ? null : await this.dateRepository.now();
    await this.applyIssueFieldsToLaterReads(
      project.id,
      issue.itemId,
      (previous) => {
        const enteredNewStatus =
          writtenAt !== null &&
          (previous === undefined || previous.status !== nextStatus);
        return {
          status: nextStatus,
          ...(enteredNewStatus ? { statusEnteredAt: writtenAt } : {}),
        };
      },
    );
    if (outcome === 'skipped') return 'skipped';
    await this.statusChangeNotifier.notifyStatusChanged(issue.url);
  };

  convertProjectItemToIssue = (item: ProjectItem): Issue => {
    const nextActionDate = item.customFields.find(
      (field) => normalizeFieldName(field.name) === 'nextactiondate',
    )?.value;
    const nextActionHour = item.customFields.find(
      (field) => normalizeFieldName(field.name) === 'nextactionhour',
    )?.value;
    const estimationMinutes = item.customFields.find(
      (field) => normalizeFieldName(field.name) === 'estimationminutes',
    )?.value;
    const dependedIssueUrls = parseDependedIssueUrls(
      item.customFields.find((field) =>
        normalizeFieldName(field.name).startsWith('dependedissueurls'),
      )?.value,
    );
    const completionDate50PercentConfidence = item.customFields.find((field) =>
      normalizeFieldName(field.name).startsWith('completiondate50'),
    )?.value;
    const storyField = item.customFields.find(
      (field) => normalizeFieldName(field.name) === 'story',
    );
    const statusField = item.customFields.find(
      (field) => normalizeFieldName(field.name) === 'status',
    );
    const status = statusField?.value;
    const agentField = item.customFields.find(
      (field) => normalizeFieldName(field.name) === 'agent',
    );
    const agent = agentField?.value ?? null;
    const { owner, repo } = this.extractIssueFromUrl(item.url);

    return {
      nameWithOwner: item.nameWithOwner,
      url: item.url,
      title: item.title,
      number: item.number,
      state: item.state,
      labels: item.labels,
      assignees: item.assignees,
      nextActionDate: nextActionDate ? new Date(nextActionDate) : null,
      nextActionHour: nextActionHour ? parseInt(nextActionHour) : null,
      estimationMinutes: estimationMinutes ? parseInt(estimationMinutes) : null,
      dependedIssueUrls: dependedIssueUrls,
      completionDate50PercentConfidence: completionDate50PercentConfidence
        ? new Date(completionDate50PercentConfidence)
        : null,
      status: status || null,
      statusEnteredAt: item.statusUpdatedAt
        ? new Date(item.statusUpdatedAt)
        : undefined,
      story: storyField?.value || null,
      storyOptionId: storyField?.optionId,
      org: owner,
      repo: repo,
      body: item.body ?? '',
      itemId: item.id,
      isPr: item.url.includes('/pull/'),
      isInProgress: normalizeFieldName(status || '').includes('progress'),
      isClosed: item.state !== 'OPEN',
      createdAt: new Date(item.createdAt || '2000-01-01'),
      updatedAt: new Date(item.updatedAt),
      author: item.author,
      authorIsBot: item.authorIsBot,
      closingIssueReferenceUrls: item.closingIssueReferenceUrls,
      plainCrossRepoIssueReferenceUrls: item.plainCrossRepoIssueReferenceUrls,
      agent,
      agentOptionId: agentField?.optionId,
      isRepoArchived: item.isRepoArchived,
      stateReason: item.stateReason,
      commentCount: item.commentCount,
      lastCommentId: item.lastCommentId,
      lastCommentBodies: item.lastCommentBodies,
      lastCommentUpdatedAt:
        item.lastCommentUpdatedAt === null
          ? null
          : item.lastCommentUpdatedAt === undefined
            ? undefined
            : new Date(item.lastCommentUpdatedAt),
    };
  };
  private restoreIssuesFromCache = (rawIssues: unknown): Issue[] | null => {
    if (!Array.isArray(rawIssues)) {
      return null;
    }
    const issues = rawIssues
      .filter(
        (issue: unknown): issue is object =>
          typeof issue === 'object' && issue !== null,
      )
      .map((issue: object): object => {
        const dateFields = restoreIssueDateFields(issue);
        const closingIssueReferenceUrls =
          'closingIssueReferenceUrls' in issue &&
          Array.isArray(issue.closingIssueReferenceUrls) &&
          issue.closingIssueReferenceUrls.every(
            (url): url is string => typeof url === 'string',
          )
            ? issue.closingIssueReferenceUrls
            : [];
        const plainCrossRepoIssueReferenceUrls =
          'plainCrossRepoIssueReferenceUrls' in issue &&
          Array.isArray(issue.plainCrossRepoIssueReferenceUrls) &&
          issue.plainCrossRepoIssueReferenceUrls.every(
            (url): url is string => typeof url === 'string',
          )
            ? issue.plainCrossRepoIssueReferenceUrls
            : [];

        const stateReason =
          'stateReason' in issue &&
          (issue.stateReason === 'COMPLETED' ||
            issue.stateReason === 'NOT_PLANNED' ||
            issue.stateReason === 'REOPENED')
            ? issue.stateReason
            : null;
        return {
          ...issue,
          ...dateFields,
          closingIssueReferenceUrls: closingIssueReferenceUrls,
          plainCrossRepoIssueReferenceUrls: plainCrossRepoIssueReferenceUrls,
          stateReason: stateReason,
        };
      });

    if (isIssueArray(issues)) {
      return issues;
    }
    return null;
  };

  private readCachedProjectIssues = async (
    projectId: Project['id'],
    session: ProjectIssuesCacheSession,
  ): Promise<CachedProjectIssues | null> =>
    (await this.readCachedProjectIssuesWithStoredItemIds(projectId, session))
      .cache;

  private readCachedProjectIssuesWithStoredItemIds = async (
    projectId: Project['id'],
    session: ProjectIssuesCacheSession,
  ): Promise<{
    cache: CachedProjectIssues | null;
    storedItemIds: ReadonlySet<string>;
    pendingFileNames: ReadonlySet<string>;
  }> => {
    const { raw, storedItemIds, pendingFileNames } =
      await session.readRawWithStoredItemIds();
    return {
      cache: this.parseCachedProjectIssues(projectId, raw),
      storedItemIds,
      pendingFileNames,
    };
  };

  private parseCachedProjectIssues = (
    projectId: Project['id'],
    raw: object | null,
  ): CachedProjectIssues | null => {
    if (typeof raw !== 'object' || raw === null) {
      return null;
    }
    if (
      !('lastFetchedAt' in raw) ||
      typeof raw.lastFetchedAt !== 'string' ||
      !('lastFullFetchAt' in raw) ||
      typeof raw.lastFullFetchAt !== 'string' ||
      !('project' in raw) ||
      !('issues' in raw)
    ) {
      return null;
    }
    if (!isProject(raw.project)) {
      return null;
    }
    const issues = this.restoreIssuesFromCache(raw.issues);
    if (!issues) {
      return null;
    }
    return {
      lastFetchedAt: raw.lastFetchedAt,
      lastFullFetchAt: raw.lastFullFetchAt,
      project: raw.project,
      issues,
      storyIssueUrlByOptionName: deserializeStoryIssueUrlByOptionName(raw),
      storyOptions: deserializeStoryOptions(raw),
      itemUpdatedAtByItemId: deserializeItemUpdatedAtByItemId(raw),
    };
  };

  // Reads the Project (status/story option ids and field ids) that the TDPM
  // daemon persisted into the `allIssues-${projectId}` cache, without any
  // GraphQL call. Returns null on cache miss so callers can fall back to a
  // GraphQL project load only when the daemon has not populated the cache yet.
  getCachedProject = async (
    projectId: Project['id'],
  ): Promise<Project | null> =>
    this.projectIssuesCacheRepository.readProject(projectId);

  private toDateString = (date: Date): string =>
    `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;

  getAllIssues = async (
    projectId: Project['id'],
    options?: { refresh: boolean },
  ): Promise<{
    issues: Issue[];
    project: Project;
    cacheUsed: boolean;
  }> => {
    let generation = this.refreshGenerationByProjectId.get(projectId) ?? 0;
    if (options?.refresh) {
      generation += 1;
      this.refreshGenerationByProjectId.set(projectId, generation);
    }
    const memoized = options?.refresh
      ? undefined
      : this.getAllIssuesRefreshMemo.get(projectId);
    if (memoized) {
      return memoized;
    }
    const inFlight = options?.refresh
      ? undefined
      : this.getAllIssuesInFlight.get(projectId);
    if (inFlight) {
      return inFlight;
    }
    const refresh = this.refreshAllIssues(projectId, generation);
    this.getAllIssuesInFlight.set(projectId, refresh);
    try {
      const result = await refresh;
      if (
        generation !== (this.refreshGenerationByProjectId.get(projectId) ?? 0)
      ) {
        const newer = this.getAllIssuesInFlight.get(projectId);
        if (newer !== undefined && newer !== refresh) return await newer;
        const current = this.getAllIssuesRefreshMemo.get(projectId);
        if (current !== undefined) return current;
      }
      this.getAllIssuesRefreshMemo.set(projectId, {
        ...result,
        statusByItemId: new Map(
          result.issues.map((issue) => [issue.itemId, issue.status]),
        ),
      });
      return result;
    } finally {
      if (this.getAllIssuesInFlight.get(projectId) === refresh) {
        this.getAllIssuesInFlight.delete(projectId);
      }
    }
  };

  private mergeFetchedItemsSkippingOnesRemovedFromCacheWhileFetchWasInFlight = (
    issuesPresentInCacheAtMergeTime: Issue[],
    itemIdsPresentInCacheBeforeFetchStarted: ReadonlySet<Issue['itemId']>,
    fetchedItems: ProjectItem[],
  ): Issue[] => {
    const mergedIssuesByItemId = new Map<Issue['itemId'], Issue>(
      issuesPresentInCacheAtMergeTime.map((issue) => [issue.itemId, issue]),
    );
    const itemIdsStillPresentInCacheAtMergeTime = new Set(
      issuesPresentInCacheAtMergeTime.map((issue) => issue.itemId),
    );
    for (const item of fetchedItems) {
      const itemWasRemovedFromCacheWhileThisFetchWasInFlight =
        itemIdsPresentInCacheBeforeFetchStarted.has(item.id) &&
        !itemIdsStillPresentInCacheAtMergeTime.has(item.id);
      if (itemWasRemovedFromCacheWhileThisFetchWasInFlight) {
        continue;
      }
      mergedIssuesByItemId.set(item.id, this.convertProjectItemToIssue(item));
    }
    return Array.from(mergedIssuesByItemId.values());
  };

  private reconcileIssuesAbsentFromFullFetchResult = (
    mergedIssues: Issue[],
    liveProjectItemsByItemIdAbsentFromFetchResult: ReadonlyMap<
      Issue['itemId'],
      ProjectItem | null
    >,
  ): Issue[] => {
    if (liveProjectItemsByItemIdAbsentFromFetchResult.size === 0) {
      return mergedIssues;
    }
    const reconciledIssues: Issue[] = [];
    for (const issue of mergedIssues) {
      if (!liveProjectItemsByItemIdAbsentFromFetchResult.has(issue.itemId)) {
        reconciledIssues.push(issue);
        continue;
      }
      const liveProjectItem =
        liveProjectItemsByItemIdAbsentFromFetchResult.get(issue.itemId) ?? null;
      if (liveProjectItem === null || liveProjectItem.isArchivedFromProject) {
        continue;
      }
      reconciledIssues.push(this.convertProjectItemToIssue(liveProjectItem));
    }
    return reconciledIssues;
  };

  private mergeFetchedProjectPreservingCacheChangeWhileFetchWasInFlight = (
    projectPresentInCacheAtMergeTime: Project | null,
    projectPresentInCacheBeforeFetchStarted: Project | null,
    fetchedProject: Project,
  ): Project => {
    const projectWasChangedInCacheWhileFetchWasInFlight =
      projectPresentInCacheAtMergeTime !== null &&
      JSON.stringify(projectPresentInCacheAtMergeTime) !==
        JSON.stringify(projectPresentInCacheBeforeFetchStarted);
    return projectWasChangedInCacheWhileFetchWasInFlight
      ? projectPresentInCacheAtMergeTime
      : fetchedProject;
  };

  private refreshAllIssues = async (
    projectId: Project['id'],
    generation: number,
  ): Promise<{ issues: Issue[]; project: Project; cacheUsed: boolean }> => {
    const now = await this.dateRepository.now();
    const {
      cache,
      storedItemIds: itemIdsKnownBeforeFetch,
      pendingFileNames: pendingFileNamesBeforeFetch,
    } = await this.projectIssuesCacheRepository.withoutLock(
      projectId,
      (session) =>
        this.readCachedProjectIssuesWithStoredItemIds(projectId, session),
    );
    const isFullFetch =
      cache === null ||
      now.getTime() - new Date(cache.lastFullFetchAt).getTime() >=
        FULL_ISSUE_FETCH_INTERVAL_MS;

    let project: Project;
    try {
      const freshProject = await this.projectRepository.getProject(projectId);
      if (!freshProject) {
        throw new Error(`Project not found. projectId: ${projectId}`);
      }
      project = freshProject;
    } catch (error) {
      if (cache !== null && (!isFullFetch || isTransientApiError(error))) {
        console.warn(
          `Failed to refresh project metadata, using cached. projectId: ${projectId}, error: ${String(error)}`,
        );
        project = cache.project;
      } else {
        throw error;
      }
    }

    const cacheStoriesByOptionId = new Map(
      cache?.project.story?.stories.map((s) => [s.id, s.name]) ?? [],
    );
    const freshStoryOptionIds = new Set(
      project.story?.stories.map((s) => s.id) ?? [],
    );
    const storyOptionsChanged =
      cache !== null &&
      ([...cacheStoriesByOptionId.entries()].some(
        ([id, name]) =>
          !freshStoryOptionIds.has(id) ||
          project.story?.stories.find((s) => s.id === id)?.name !== name,
      ) ??
        false);
    const cacheHasIssuesMissingStoryOptionIdSchema =
      cache !== null &&
      cache.issues.some(
        (issue) => issue.story !== null && issue.storyOptionId === undefined,
      );
    const cacheHasIssuesMissingUpdatedAt =
      cache !== null &&
      cache.issues.some((issue) => issue.updatedAt === undefined);
    const effectiveIsFullFetch =
      isFullFetch ||
      storyOptionsChanged ||
      cacheHasIssuesMissingStoryOptionIdSchema ||
      cacheHasIssuesMissingUpdatedAt;

    if (effectiveIsFullFetch) {
      const fullFetchReason =
        cache === null
          ? 'no stored cache'
          : isFullFetch
            ? 'one hour elapsed'
            : storyOptionsChanged
              ? 'story options changed'
              : 'item values missing';
      console.log(`Full board read started: reason=${fullFetchReason}`);
      const projectMetadataFellBackToCache =
        cache !== null && project === cache.project;
      const {
        issues: items,
        inconsistencyMessage: fullFetchInconsistencyMessage,
      } = await this.graphqlProjectItemRepository.fetchProjectItems(projectId);
      const cachedIssuesKnownBeforeFetch = cache?.issues ?? [];
      const itemIdsPresentInFetchResult = new Set(items.map((item) => item.id));
      const issuesAbsentFromFetchResult = cachedIssuesKnownBeforeFetch.filter(
        (issue) => !itemIdsPresentInFetchResult.has(issue.itemId),
      );
      const liveProjectItemsByItemIdAbsentFromFetchResult = new Map<
        Issue['itemId'],
        ProjectItem | null
      >();
      if (issuesAbsentFromFetchResult.length > 0) {
        const liveProjectItems =
          await this.graphqlProjectItemRepository.fetchProjectItemsByIds(
            issuesAbsentFromFetchResult.map((issue) => issue.itemId),
          );
        const liveProjectItemsByItemId = new Map(
          liveProjectItems.map((item) => [item.id, item]),
        );
        for (const issue of issuesAbsentFromFetchResult) {
          liveProjectItemsByItemIdAbsentFromFetchResult.set(
            issue.itemId,
            liveProjectItemsByItemId.get(issue.itemId) ?? null,
          );
        }
      }
      const nowIso = now.toISOString();
      const lockForFullFetchMerge = this.syncWritesOffloadedToFoldWorker
        ? this.projectIssuesCacheRepository.withoutLock
        : this.projectIssuesCacheRepository.withLock;
      let merged: FullFetchMergeOutcome;
      for (let attempt = 1; ; attempt += 1) {
        merged = await lockForFullFetchMerge(
          projectId,
          async (session): Promise<FullFetchMergeOutcome> => {
            const {
              cache: freshCache,
              pendingFileNames: pendingFileNamesAtMerge,
            } = await this.readCachedProjectIssuesWithStoredItemIds(
              projectId,
              session,
            );
            if (
              generation !==
              (this.refreshGenerationByProjectId.get(projectId) ?? 0)
            ) {
              return {
                mergedIssues: freshCache?.issues ?? [],
                mergedProject: freshCache?.project ?? project,
                writeConflict: null,
              };
            }
            const mergedIssues =
              this.mergeFetchedItemsSkippingOnesRemovedFromCacheWhileFetchWasInFlight(
                freshCache?.issues ?? [],
                itemIdsKnownBeforeFetch,
                items,
              );
            const reconciledIssues =
              this.reconcileIssuesAbsentFromFullFetchResult(
                mergedIssues,
                liveProjectItemsByItemIdAbsentFromFetchResult,
              );
            const mergedProject =
              this.mergeFetchedProjectPreservingCacheChangeWhileFetchWasInFlight(
                freshCache?.project ?? null,
                cache?.project ?? null,
                project,
              );
            const issuesBeforeFetch = new Map(
              cache?.issues.map((issue) => [issue.itemId, issue]),
            );
            const issuesAtMerge = new Map(
              freshCache?.issues.map((issue) => [issue.itemId, issue]),
            );
            const issuesPreservingConcurrentWrites = this
              .syncWritesOffloadedToFoldWorker
              ? reconciledIssues.map((issue) => {
                  const before = issuesBeforeFetch.get(issue.itemId);
                  const current = issuesAtMerge.get(issue.itemId);
                  if (before === undefined || current === undefined)
                    return issue;
                  if (isDeepStrictEqual(current, before)) return issue;
                  const fieldsBeforeFetch = new Map(Object.entries(before));
                  const changedFields = Object.fromEntries(
                    Object.entries(current).filter(
                      ([name, value]) =>
                        !isDeepStrictEqual(value, fieldsBeforeFetch.get(name)),
                    ),
                  );
                  return { ...issue, ...changedFields };
                })
              : reconciledIssues;
            const written = session.reapplyChangesMadeSince(
              {
                lastFetchedAt: nowIso,
                lastFullFetchAt:
                  fullFetchInconsistencyMessage === null
                    ? nowIso
                    : (freshCache?.lastFullFetchAt ??
                      '1970-01-01T00:00:00.000Z'),
                project: mergedProject,
                issues: issuesPreservingConcurrentWrites,
                storyIssueUrlByOptionName: buildStoryIssueUrlByOptionName(
                  reconciledIssues,
                  project.story?.stories ?? [],
                ),
                storyOptions: buildStoryOptions(project),
                itemUpdatedAtByItemId:
                  buildItemUpdatedAtByItemIdOfResultingIssues(
                    reconciledIssues,
                    [
                      ...items,
                      ...[
                        ...liveProjectItemsByItemIdAbsentFromFetchResult.values(),
                      ].flatMap((liveProjectItem) => liveProjectItem ?? []),
                    ],
                  ),
              },
              pendingFileNamesBeforeFetch,
            );
            let writeConflict: unknown = null;
            if (!this.syncWritesOffloadedToFoldWorker) {
              await session.write(written);
            } else {
              const unchanged =
                freshCache !== null &&
                freshCache.lastFullFetchAt === written.lastFullFetchAt &&
                freshCache.issues.length === written.issues.length &&
                freshCache.issues.every((issue, index) =>
                  isDeepStrictEqual(
                    Object.fromEntries(
                      Object.entries(issue).filter(
                        ([, value]) => value !== undefined,
                      ),
                    ),
                    Object.fromEntries(
                      Object.entries(written.issues[index]).filter(
                        ([, value]) => value !== undefined,
                      ),
                    ),
                  ),
                ) &&
                isDeepStrictEqual(freshCache.project, written.project) &&
                isDeepStrictEqual(
                  freshCache.itemUpdatedAtByItemId,
                  written.itemUpdatedAtByItemId,
                );
              if (!unchanged) {
                try {
                  await this.projectIssuesCacheRepository.writeFullBoard(
                    projectId,
                    written,
                    pendingFileNamesBeforeFetch,
                    pendingFileNamesAtMerge,
                  );
                } catch (error) {
                  if (isCacheChangedBeforeFullBoardWriteError(error)) {
                    writeConflict = error;
                  } else {
                    console.error(
                      `Failed to write full-board cache for board ${written.project.name} (${projectId}); the next sync retries`,
                      error,
                    );
                  }
                }
              }
            }
            return {
              mergedIssues: written.issues,
              mergedProject,
              writeConflict,
            };
          },
        );
        if (
          merged.writeConflict === null ||
          attempt >= MAX_FULL_FETCH_WRITE_ATTEMPTS
        )
          break;
      }
      const { mergedIssues: issues, mergedProject, writeConflict } = merged;
      if (writeConflict !== null) {
        console.error(
          `Failed to write full-board cache for board ${mergedProject.name} (${projectId}) after ${MAX_FULL_FETCH_WRITE_ATTEMPTS} attempts; the next sync retries`,
          writeConflict,
        );
      }
      if (
        generation === (this.refreshGenerationByProjectId.get(projectId) ?? 0)
      ) {
        this.lastIssuesFetchedAtByProjectId.set(projectId, nowIso);
      }
      return {
        issues,
        project: mergedProject,
        cacheUsed: projectMetadataFellBackToCache,
      };
    }

    const lastFetchedAt = new Date(cache.lastFetchedAt);
    const cutoff = new Date(
      lastFetchedAt.getTime() - INCREMENTAL_FETCH_SKEW_BUFFER_MS,
    );
    const { lightItems, inconsistencyMessage: lightFetchInconsistencyMessage } =
      await this.graphqlProjectItemRepository.fetchProjectItemsLight(
        projectId,
        `updated:>=${this.toDateString(new Date(cutoff.getTime() - ONE_DAY_MS))}`,
      );
    const changedLightItems = lightItems.filter((item) =>
      isLightItemNeverSyncedOrUpdatedAfterItsWatermark(
        item,
        cache.itemUpdatedAtByItemId,
      ),
    );
    const changedItems =
      changedLightItems.length > 0
        ? await this.graphqlProjectItemRepository.fetchProjectItemsByIds(
            changedLightItems.map((item) => item.id),
          )
        : [];
    const detailFetchedItemIds = new Set(changedItems.map((item) => item.id));
    const observedUpdatedAtByDetailFetchedItemId = Object.fromEntries(
      changedLightItems
        .filter((item) => detailFetchedItemIds.has(item.id))
        .map((item) => [item.id, item.updatedAt]),
    );
    const nowIso = now.toISOString();
    const { mergedIssues: issues, mergedProject } =
      await this.projectIssuesCacheRepository.withLock(
        projectId,
        async (session) => {
          const freshCache = await this.readCachedProjectIssues(
            projectId,
            session,
          );
          if (
            generation !==
            (this.refreshGenerationByProjectId.get(projectId) ?? 0)
          ) {
            return {
              mergedIssues: freshCache?.issues ?? cache.issues,
              mergedProject: freshCache?.project ?? project,
            };
          }
          const mergedIssues =
            this.mergeFetchedItemsSkippingOnesRemovedFromCacheWhileFetchWasInFlight(
              (freshCache ?? cache).issues,
              itemIdsKnownBeforeFetch,
              changedItems,
            );
          const mergedProject =
            this.mergeFetchedProjectPreservingCacheChangeWhileFetchWasInFlight(
              freshCache?.project ?? null,
              cache.project,
              project,
            );
          const issuesWithChangesMadeSinceFetchStarted =
            session.reapplyChangesMadeSince(
              { ...(freshCache ?? cache), issues: mergedIssues },
              pendingFileNamesBeforeFetch,
            ).issues;
          const persistedProject = freshCache?.project ?? cache.project;
          const projectChanged =
            JSON.stringify(mergedProject) !== JSON.stringify(persistedProject);
          const lastFetchedAtAdvances =
            lightFetchInconsistencyMessage === null &&
            now.getTime() - new Date(cache.lastFetchedAt).getTime() >=
              LIGHT_SYNC_LAST_FETCHED_AT_PERSIST_INTERVAL_MS;
          const hasPersistableChange =
            changedItems.length > 0 || projectChanged || lastFetchedAtAdvances;
          if (!this.syncWritesOffloadedToFoldWorker) {
            await session.write({
              lastFetchedAt:
                lightFetchInconsistencyMessage === null
                  ? nowIso
                  : cache.lastFetchedAt,
              lastFullFetchAt:
                freshCache?.lastFullFetchAt ?? cache.lastFullFetchAt,
              project: mergedProject,
              issues: issuesWithChangesMadeSinceFetchStarted,
              storyIssueUrlByOptionName: buildStoryIssueUrlByOptionName(
                issuesWithChangesMadeSinceFetchStarted,
                project.story?.stories ?? [],
              ),
              storyOptions: buildStoryOptions(project),
              itemUpdatedAtByItemId: {
                ...(freshCache ?? cache).itemUpdatedAtByItemId,
                ...observedUpdatedAtByDetailFetchedItemId,
              },
            });
          } else if (hasPersistableChange) {
            try {
              await this.projectIssuesCacheRepository.recordSyncedChanges(
                projectId,
                pendingFileNamesBeforeFetch,
                {
                  issues: changedItems.map((item) =>
                    this.convertProjectItemToIssue(item),
                  ),
                  project: projectChanged ? mergedProject : null,
                  lastFetchedAt:
                    lightFetchInconsistencyMessage === null ? nowIso : null,
                  itemUpdatedAtByItemId: observedUpdatedAtByDetailFetchedItemId,
                },
              );
            } catch (error) {
              console.error(
                `Failed to record synced changes for board ${projectId}; the next sync retries`,
                error,
              );
            }
          }
          return {
            mergedIssues: issuesWithChangesMadeSinceFetchStarted,
            mergedProject,
          };
        },
      );
    if (
      generation === (this.refreshGenerationByProjectId.get(projectId) ?? 0)
    ) {
      this.lastIssuesFetchedAtByProjectId.set(projectId, nowIso);
    }
    return { issues, project: mergedProject, cacheUsed: true };
  };
  createNewIssue = async (
    org: string,
    repo: string,
    title: string,
    body: string,
    assignees: string[],
    labels: string[],
    projectId?: string,
    storyOptionName?: string,
  ): Promise<number> => {
    const issueNumber = await this.restIssueRepository.createNewIssue(
      org,
      repo,
      title,
      body,
      assignees,
      labels,
    );
    if (projectId !== undefined && storyOptionName !== undefined) {
      const issueUrl = `https://github.com/${org}/${repo}/issues/${issueNumber}`;
      const now = await this.dateRepository.now();
      const partialIssue: Issue = {
        nameWithOwner: `${org}/${repo}`,
        number: issueNumber,
        title,
        state: 'OPEN',
        status: null,
        story: storyOptionName,
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        url: issueUrl,
        assignees: [],
        labels,
        org,
        repo,
        body: '',
        itemId: '',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: now,
        updatedAt: now,
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
      };
      await this.appendIssueToProjectCache(projectId, partialIssue);
    }
    return issueNumber;
  };
  searchIssue = async (query: {
    owner: string;
    repositoryName: string;
    type?: 'issue' | 'pr';
    state?: 'open' | 'closed' | 'all';
    title?: string;
    createdFrom?: string;
    assignee?: string;
  }): Promise<
    {
      url: string;
      title: string;
      number: string;
    }[]
  > => {
    return await this.apiV3IssueRepository.searchIssue(query);
  };
  listIssuesCreatedSince = async (query: {
    owner: string;
    repositoryName: string;
    creator: string;
    title: string;
    actionId: string;
    createdNotBeforeMs: number;
  }): Promise<
    {
      url: string;
      title: string;
      number: string;
      body: string;
      state?: string;
    }[]
  > => {
    return await this.apiV3IssueRepository.listIssuesCreatedSince(query);
  };
  updateIssue = async (issue: Issue): Promise<void> => {
    await this.restIssueRepository.updateIssue(issue);
  };
  updateIssueTitle = async (issue: Issue, title: string): Promise<void> => {
    await this.restIssueRepository.updateIssueTitle(issue, title);
  };
  updateIssueBody = async (
    issue: Pick<Issue, 'org' | 'repo' | 'number'>,
    body: string,
  ): Promise<void> => {
    await this.restIssueRepository.updateIssueBody(issue, body);
  };
  updateIssueCommentBody = async (
    comment: Pick<Issue, 'org' | 'repo'> & { commentId: number },
    body: string,
  ): Promise<void> => {
    const { commentedIssueNumber } =
      await this.restIssueRepository.updateIssueCommentBody(comment, body);
    if (commentedIssueNumber === null) {
      console.warn(
        `Stored comment list revalidation marking skipped: the commented issue of comment ${comment.commentId} in ${comment.org}/${comment.repo} is unknown`,
      );
      return;
    }
    await this.markStoredIssueCommentListForRevalidation(
      `https://github.com/${comment.org}/${comment.repo}/issues/${commentedIssueNumber}`,
    );
  };
  private findIssueInAllIssuesCache = async (
    url: string,
  ): Promise<Issue | null> => {
    const baseDir = localStorageCacheBaseDirectory();
    const nowMs = (await this.dateRepository.now()).getTime();
    for (const projectDir of this.localStorageRepository.listFiles(baseDir)) {
      const projectDirPath = `${baseDir}/${projectDir}`;
      for (const entry of this.localStorageRepository.listFiles(
        projectDirPath,
      )) {
        if (!entry.startsWith('allIssues-')) {
          continue;
        }
        const cacheDirPath = `${projectDirPath}/${entry}`;
        if (
          !this.localStorageRepository
            .listFiles(cacheDirPath)
            .includes('latest.json')
        ) {
          continue;
        }
        let raw: unknown;
        try {
          raw = readProjectCacheWithPendingPatches(cacheDirPath, () => {
            const valueStr = this.localStorageRepository.read(
              `${cacheDirPath}/latest.json`,
            );
            if (!valueStr) return null;
            return JSON.parse(valueStr);
          });
        } catch {
          continue;
        }
        if (
          typeof raw !== 'object' ||
          raw === null ||
          !('lastFetchedAt' in raw) ||
          typeof raw.lastFetchedAt !== 'string' ||
          !('issues' in raw) ||
          !Array.isArray(raw.issues)
        ) {
          continue;
        }
        if (
          nowMs - new Date(raw.lastFetchedAt).getTime() >=
          FULL_ISSUE_FETCH_INTERVAL_MS
        ) {
          continue;
        }
        const issues = this.restoreIssuesFromCache(raw.issues);
        if (!issues) {
          continue;
        }
        const match = issues.find((issue) => issue.url === url);
        if (match) {
          return match;
        }
      }
    }
    return null;
  };

  getIssueByUrl = async (
    url: string,
    options?: {
      bypassCache?: boolean;
      projectId?: string;
      onRequest?: () => void;
    },
  ): Promise<Issue | null> => {
    const pendingProjectId = this.pendingCacheUpdateByIssueUrl.get(url);
    const cached = options?.bypassCache
      ? null
      : await this.findIssueInAllIssuesCache(url);
    if (cached) {
      if (pendingProjectId !== undefined) {
        this.pendingCacheUpdateByIssueUrl.delete(url);
      }
      return cached;
    }
    const projectItem =
      options?.projectId === undefined
        ? await this.graphqlProjectItemRepository.fetchProjectItemByUrl(url)
        : await this.graphqlProjectItemRepository.fetchProjectItemByUrl(
            url,
            options.projectId,
            options.onRequest,
          );
    if (pendingProjectId !== undefined) {
      this.pendingCacheUpdateByIssueUrl.delete(url);
    }
    if (!projectItem) {
      return null;
    }
    const issue = this.convertProjectItemToIssue(projectItem);
    if (pendingProjectId !== undefined) {
      await this.appendIssueToProjectCache(pendingProjectId, issue);
    }
    return issue;
  };
  getIssueByUrlForWritePreRead = (url: string): Promise<Issue | null> =>
    this.getIssueByUrl(url);
  addIssueToProject = async (
    project: Project,
    issueUrl: string,
  ): Promise<string> => {
    const result = await this.graphqlProjectItemRepository.addIssueToProject(
      project.id,
      issueUrl,
    );
    this.pendingCacheUpdateByIssueUrl.set(issueUrl, project.id);
    return result;
  };
  appendIssueToProjectCache = async (
    projectId: Project['id'],
    issue: Issue,
  ): Promise<void> => {
    await this.projectIssuesCacheRepository.withLock(
      projectId,
      async (session) => {
        const cached = await session.read();
        if (cached === null) {
          return;
        }
        const alreadyPresent = cached.issues.some((i) => i.url === issue.url);
        if (alreadyPresent) {
          return;
        }
        const storyOptionIdUnresolved =
          issue.storyOptionId === null || issue.storyOptionId === undefined;
        const matchedStoryOption =
          storyOptionIdUnresolved && issue.story !== null
            ? (cached.project.story?.stories ?? []).find(
                (storyOption) => storyOption.name === issue.story,
              )
            : undefined;
        const issueToAppend: Issue =
          matchedStoryOption === undefined
            ? issue
            : { ...issue, storyOptionId: matchedStoryOption.id };
        const updatedIssues = [...cached.issues, issueToAppend];
        await session.write({
          ...cached,
          issues: updatedIssues,
          storyIssueUrlByOptionName: buildStoryIssueUrlByOptionName(
            updatedIssues,
            cached.project.story?.stories ?? [],
          ),
        });
      },
    );
  };
  removeIssueFromProjectCache = async (
    projectId: Project['id'],
    issue: Issue,
  ): Promise<void> => {
    this.getAllIssuesRefreshMemo.delete(projectId);
    await this.projectIssuesCacheRepository.removeIssueByItemId(
      projectId,
      issue.itemId,
    );
  };
  updateStoryByProjectItemId = async (
    project: Project & { story: NonNullable<Project['story']> },
    projectItemId: string,
    storyOptionId: string,
  ): Promise<void> => {
    try {
      await this.graphqlProjectItemRepository.updateProjectField(
        project.id,
        project.story.fieldId,
        projectItemId,
        { singleSelectOptionId: storyOptionId },
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        projectItemId,
      );
    }
  };
  setDependedIssueUrl = async (
    prUrl: string,
    project: Project,
    issueUrl: string,
  ): Promise<void> => {
    const dependedIssueUrlField = project.dependedIssueUrlSeparatedByComma;
    if (!dependedIssueUrlField) {
      return;
    }
    const existingProjectItem =
      await this.graphqlProjectItemRepository.fetchProjectItemByUrl(
        prUrl,
        project.id,
      );
    const existingValue = existingProjectItem?.customFields.find(
      (field) => field.name === dependedIssueUrlField.name,
    )?.value;
    if (existingValue) {
      return;
    }
    if (!existingProjectItem && this.parseIssueUrl(prUrl).isPr) {
      console.info(
        `ApiV3CheerioRestIssueRepository: skipping project item creation for pull request not already on the board. prUrl: ${prUrl}`,
      );
      return;
    }
    const projectItemId =
      existingProjectItem?.id ??
      (await this.graphqlProjectItemRepository.addIssueToProject(
        project.id,
        prUrl,
      ));
    await this.logDependedIssueUrlFieldWriteLiveItemIdCrossCheck(
      project,
      dependedIssueUrlField.fieldId,
      prUrl,
      projectItemId,
      'update',
    );
    await this.graphqlProjectItemRepository.updateProjectTextField(
      project.id,
      dependedIssueUrlField.fieldId,
      projectItemId,
      issueUrl,
    );
  };

  replaceDependedIssueUrlField = async (
    project: Project,
    issue: Issue,
    dependedIssueUrl: string | null,
    cacheRefusedWrite = true,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    const dependedIssueUrlField = project.dependedIssueUrlSeparatedByComma;
    if (!dependedIssueUrlField) {
      return;
    }
    if (dependedIssueUrl === null) {
      return await this.clearProjectField(
        project,
        dependedIssueUrlField.fieldId,
        issue,
        cacheRefusedWrite,
      );
    }
    await this.logDependedIssueUrlFieldWriteLiveItemIdCrossCheck(
      project,
      dependedIssueUrlField.fieldId,
      issue.url,
      issue.itemId,
      'update',
    );
    let outcome: ProjectFieldWriteOutcome | void = undefined;
    try {
      outcome = await this.graphqlProjectItemRepository.updateProjectTextField(
        project.id,
        dependedIssueUrlField.fieldId,
        issue.itemId,
        dependedIssueUrl,
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        issue.itemId,
      );
    }
    if (outcome === 'skipped' && !cacheRefusedWrite) return 'skipped';
    await this.applyDependedIssueUrlFieldWriteToLaterReads(
      project,
      dependedIssueUrlField.fieldId,
      issue,
      parseDependedIssueUrls(dependedIssueUrl),
    );
    return outcome;
  };

  setIssueAgentField = async (
    issueUrl: string,
    project: Project,
    agentOptionId: string,
  ): Promise<ProjectFieldWriteOutcome> => {
    if (!project.agent) {
      return 'skipped';
    }
    const existingProjectItem =
      await this.graphqlProjectItemRepository.fetchProjectItemByUrl(
        issueUrl,
        project.id,
      );
    if (!existingProjectItem && this.parseIssueUrl(issueUrl).isPr) {
      console.info(
        `ApiV3CheerioRestIssueRepository: skipping project item creation for pull request not already on the board. issueUrl: ${issueUrl}`,
      );
      return 'skipped';
    }
    const projectItemId =
      existingProjectItem?.id ??
      (await this.graphqlProjectItemRepository.addIssueToProject(
        project.id,
        issueUrl,
      ));
    let outcome: ProjectFieldWriteOutcome;
    try {
      outcome = await this.graphqlProjectItemRepository.updateProjectField(
        project.id,
        project.agent.fieldId,
        projectItemId,
        { singleSelectOptionId: agentOptionId },
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        projectItemId,
      );
      throw error;
    }
    if (outcome === 'applied') {
      const agentOption = project.agent.options.find(
        (option) => option.id === agentOptionId,
      );
      if (agentOption) {
        await this.applyIssueFieldsToLaterReads(project.id, projectItemId, {
          agent: agentOption.name,
          agentOptionId,
        });
      }
    }
    return outcome;
  };

  removeIssueFromProject = async (
    project: Project,
    issueUrl: string,
  ): Promise<void> => {
    await this.graphqlProjectItemRepository.removeItemFromProjectByIssueUrl(
      issueUrl,
      project.id,
    );
    this.pendingCacheUpdateByIssueUrl.delete(issueUrl);
  };

  updateNextActionDate = async (
    issueUrl: string,
    project: Project,
    date: Date,
    projectItemId?: string,
    cacheRefusedWrite = true,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    console.log(
      `updateNextActionDate: issueUrl=${issueUrl} date=${date.toISOString().split('T')[0]}`,
    );
    if (!project.nextActionDate) {
      return 'skipped';
    }
    // When the caller already knows the project item id (e.g. the console,
    // which receives it in the request body), use it directly and skip the
    // GraphQL fetchProjectItemByUrl lookup. Fall back to the lookup only when
    // no id was supplied, preserving the original behavior for other callers.
    const itemId =
      projectItemId ??
      (
        await this.graphqlProjectItemRepository.fetchProjectItemByUrl(
          issueUrl,
          project.id,
        )
      )?.id;
    if (!itemId) {
      return 'skipped';
    }
    let outcome: ProjectFieldWriteOutcome;
    try {
      outcome = await this.graphqlProjectItemRepository.updateProjectField(
        project.id,
        project.nextActionDate.fieldId,
        itemId,
        { date: date.toISOString().split('T')[0] },
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        itemId,
      );
      throw error;
    }
    if (outcome === 'skipped' && !cacheRefusedWrite) return 'skipped';
    await this.applyIssueFieldsToLaterReads(project.id, itemId, {
      nextActionDate: new Date(date.toISOString().split('T')[0]),
    });
    if (outcome === 'skipped') return 'skipped';
  };
  updateNextActionHour = async (
    project: Project & {
      nextActionHour: NonNullable<Project['nextActionHour']>;
    },
    issue: Issue,
    hour: number,
    cacheRefusedWrite = true,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    const option = project.nextActionHour.options.find(
      (o) => o.name === String(hour),
    );
    const value = option
      ? { singleSelectOptionId: option.id }
      : { number: hour };
    let outcome: ProjectFieldWriteOutcome;
    try {
      outcome = await this.graphqlProjectItemRepository.updateProjectField(
        project.id,
        project.nextActionHour.fieldId,
        issue.itemId,
        value,
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        issue.itemId,
      );
      throw error;
    }
    if (outcome === 'skipped' && !cacheRefusedWrite) return 'skipped';
    await this.applyIssueFieldsToLaterReads(project.id, issue.itemId, {
      nextActionHour: hour,
    });
    if (outcome === 'skipped') return 'skipped';
  };
  updateStory = async (
    project: Project & { story: NonNullable<Project['story']> },
    issue: Issue,
    storyOptionId: string,
    cacheRefusedWrite = true,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    let outcome: ProjectFieldWriteOutcome;
    try {
      outcome = await this.graphqlProjectItemRepository.updateProjectField(
        project.id,
        project.story.fieldId,
        issue.itemId,
        { singleSelectOptionId: storyOptionId },
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        issue.itemId,
      );
      throw error;
    }
    if (outcome === 'skipped' && !cacheRefusedWrite) return 'skipped';
    const storyName = project.story.stories.find(
      (s) => s.id === storyOptionId,
    )?.name;
    if (storyName === undefined) {
      return outcome === 'skipped' ? 'skipped' : undefined;
    }
    await this.applyIssueFieldsToLaterReads(project.id, issue.itemId, {
      story: storyName,
      storyOptionId,
    });
    return outcome === 'skipped' ? 'skipped' : undefined;
  };
  updateStoryOptionColor = async (
    project: Project & { story: NonNullable<Project['story']> },
    storyOptionId: string,
    newColor: FieldOption['color'],
  ): Promise<void> => {
    const mutation = `mutation UpdateStoryOptionColor($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
  updateProjectV2Field(input: {
    fieldId: $fieldId
    singleSelectOptions: $options
  }) {
    projectV2Field {
      ... on ProjectV2SingleSelectField {
        options { id name color description }
      }
    }
  }
}`;
    const options = project.story.stories.map((opt) => ({
      id: opt.id,
      name: opt.name,
      color: opt.id === storyOptionId ? newColor : opt.color,
      description: opt.description,
    }));
    console.log(
      `updateStoryOptionColor: fieldId=${project.story.fieldId} optionCount=${options.length} names=${JSON.stringify(options.map((o) => o.name))}`,
    );
    const response = await postGithubGraphqlJson<{
      errors?: { message: string }[];
      data?: {
        updateProjectV2Field?: {
          projectV2Field?: { options?: FieldOption[] };
        };
      };
    }>({
      ghToken: this.ghToken,
      query: mutation,
      variables: { fieldId: project.story.fieldId, options },
    });
    if (response.errors && response.errors.length > 0) {
      throw new Error(response.errors.map((e) => e.message).join('; '));
    }
    const storedOptions =
      response.data?.updateProjectV2Field?.projectV2Field?.options;
    if (!storedOptions) {
      throw new Error(
        'GitHub GraphQL API returned no options for updateStoryOptionColor; the server cache was not updated',
      );
    }
    // Persist what GitHub now stores, so the server cache that later reads
    // (and the console UI after a reload) return the new color.
    await this.projectIssuesCacheRepository.updateFieldOptions(
      project.id,
      project.story.fieldId,
      storedOptions,
    );
  };
  private logDependedIssueUrlFieldWriteLiveItemIdCrossCheck = async (
    project: Project,
    fieldId: string,
    issueUrl: string,
    itemId: string,
    operation: 'clear' | 'update',
  ): Promise<void> => {
    if (project.dependedIssueUrlSeparatedByComma?.fieldId !== fieldId) {
      return;
    }
    try {
      const liveItem =
        await this.graphqlProjectItemRepository.fetchProjectItemByUrl(
          issueUrl,
          project.id,
        );
      const liveItemId = liveItem?.id ?? 'null';
      console.log(
        `Depended issue URL field write live itemId cross-check: operation=${operation} issueUrl=${issueUrl} itemId=${itemId} liveItemId=${liveItemId}`,
      );
      if (liveItemId !== itemId) {
        console.warn(
          `ITEM_ID_MISMATCH: operation=${operation} issueUrl=${issueUrl} itemId=${itemId} liveItemId=${liveItemId}`,
        );
      }
    } catch (error) {
      console.warn(
        `Depended issue URL field write live itemId cross-check failed: operation=${operation} issueUrl=${issueUrl} itemId=${itemId} error=${String(error)}`,
      );
    }
  };
  clearProjectField = async (
    project: Project,
    fieldId: string,
    issue: Issue,
    cacheRefusedWrite = true,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    await this.logDependedIssueUrlFieldWriteLiveItemIdCrossCheck(
      project,
      fieldId,
      issue.url,
      issue.itemId,
      'clear',
    );
    let outcome: ProjectFieldWriteOutcome | void = undefined;
    try {
      outcome = await this.graphqlProjectItemRepository.clearProjectField(
        project.id,
        fieldId,
        issue.itemId,
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        issue.itemId,
      );
    }
    if (outcome === 'skipped' && !cacheRefusedWrite) return 'skipped';
    await this.applyDependedIssueUrlFieldWriteToLaterReads(
      project,
      fieldId,
      issue,
      [],
    );
    if (project.nextActionDate?.fieldId === fieldId) {
      await this.applyIssueFieldsToLaterReads(project.id, issue.itemId, {
        nextActionDate: null,
      });
    }
    if (project.nextActionHour?.fieldId === fieldId) {
      await this.applyIssueFieldsToLaterReads(project.id, issue.itemId, {
        nextActionHour: null,
      });
    }
    if (project.agent?.fieldId === fieldId) {
      await this.applyIssueFieldsToLaterReads(project.id, issue.itemId, {
        agent: null,
        agentOptionId: null,
      });
    }
    return outcome;
  };
  createComment = async (issue: Issue, comment: string): Promise<void> => {
    await this.restIssueRepository.createComment(issue.url, comment);
    await this.markStoredIssueCommentListForRevalidation(issue.url);
  };
  private markStoredIssueCommentListForRevalidation = async (
    url: string,
  ): Promise<void> => {
    try {
      const { owner, repo, issueNumber } = this.parseIssueUrl(url);
      const storedIssueCommentListKey = buildStoredIssueCommentListKey(
        owner,
        repo,
        issueNumber,
      );
      await this.localStorageCacheRepository.withLock(
        storedIssueCommentListKey,
        async () => {
          const storedValue: unknown =
            await this.localStorageCacheRepository.getSingle(
              storedIssueCommentListKey,
            );
          await this.localStorageCacheRepository.setSingle(
            storedIssueCommentListKey,
            {
              issueUpdatedAt: null,
              pages: isStoredIssueCommentList(storedValue)
                ? storedValue.pages
                : [],
              revalidationRevision:
                readStoredIssueCommentListRevalidationRevision(storedValue) + 1,
            },
          );
        },
      );
    } catch (error) {
      console.warn(
        `Stored comment list revalidation marking failed: issueUrl=${url} error=${String(error)}`,
      );
    }
  };
  updateProjectTextField = async (
    project: Project,
    fieldId: string,
    issue: Issue,
    text: string,
    cacheRefusedWrite = true,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    await this.logDependedIssueUrlFieldWriteLiveItemIdCrossCheck(
      project,
      fieldId,
      issue.url,
      issue.itemId,
      'update',
    );
    let outcome: ProjectFieldWriteOutcome | void = undefined;
    try {
      outcome = await this.graphqlProjectItemRepository.updateProjectTextField(
        project.id,
        fieldId,
        issue.itemId,
        text,
      );
    } catch (error) {
      await this.evictAndThrowStaleProjectItemErrorOrRethrow(
        error,
        project,
        issue.itemId,
      );
    }
    if (outcome === 'skipped' && !cacheRefusedWrite) return 'skipped';
    await this.applyDependedIssueUrlFieldWriteToLaterReads(
      project,
      fieldId,
      issue,
      parseDependedIssueUrls(text),
    );
    return outcome;
  };
  private applyDependedIssueUrlFieldWriteToLaterReads = async (
    project: Project,
    fieldId: string,
    issue: Issue,
    writtenDependedIssueUrls: Issue['dependedIssueUrls'],
  ): Promise<void> => {
    if (project.dependedIssueUrlSeparatedByComma?.fieldId !== fieldId) {
      return;
    }
    await this.applyIssueFieldsToLaterReads(project.id, issue.itemId, {
      dependedIssueUrls: [...writtenDependedIssueUrls],
    });
  };

  private findPreviousStatus = async (
    projectId: string,
    itemId: string,
  ): Promise<Pick<Issue, 'status'> | undefined> => {
    const cached = await this.projectIssuesCacheRepository.read(projectId);
    const cachedIssue = cached?.issues.find((i) => i.itemId === itemId);
    const storedStatus = this.getAllIssuesRefreshMemo
      .get(projectId)
      ?.statusByItemId.get(itemId);
    return (
      cachedIssue ??
      (storedStatus === undefined ? undefined : { status: storedStatus })
    );
  };

  // Mirrors a successful single-item field write into the in-process memo and
  // the on-disk project issues cache, so later reads see the written value
  // instead of the value fetched before the write.
  private applyIssueFieldsToLaterReads = async (
    projectId: string,
    itemId: string,
    patch:
      | IssueFieldsPatch
      | ((previous: Pick<Issue, 'status'> | undefined) => IssueFieldsPatch),
  ): Promise<void> => {
    const previous: Pick<Issue, 'status'> | undefined =
      typeof patch === 'function'
        ? await this.findPreviousStatus(projectId, itemId)
        : undefined;
    const resolvedPatch = typeof patch === 'function' ? patch(previous) : patch;
    const memoized = this.getAllIssuesRefreshMemo.get(projectId);
    if (memoized) {
      if (resolvedPatch.status !== undefined) {
        memoized.statusByItemId.set(itemId, resolvedPatch.status);
      }
      this.getAllIssuesRefreshMemo.set(projectId, {
        ...memoized,
        issues: memoized.issues.map((memoizedIssue) =>
          memoizedIssue.itemId === itemId
            ? { ...memoizedIssue, ...resolvedPatch }
            : memoizedIssue,
        ),
      });
    }
    await this.projectIssuesCacheRepository.patchIssueFields(
      projectId,
      itemId,
      resolvedPatch,
    );
  };

  updateLabels = (issue: Issue, labels: Issue['labels']): Promise<void> => {
    return this.restIssueRepository.updateLabels(issue, labels);
  };
  removeLabel = (issue: Issue, label: string): Promise<void> => {
    return this.restIssueRepository.removeLabel(issue, label);
  };
  getOrCreateLabel = (
    org: string,
    repo: string,
    labelName: string,
  ): Promise<void> => {
    return this.restIssueRepository.getOrCreateLabel(org, repo, labelName);
  };
  updateAssigneeList = (
    issue: Pick<Issue, 'org' | 'repo' | 'number'>,
    assigneeList: Member['name'][],
  ): Promise<void> => {
    return this.restIssueRepository.updateAssigneeList(issue, assigneeList);
  };
  searchIssues = (query: string): Promise<SearchedIssue[]> => {
    return this.restIssueRepository.searchIssues(query);
  };
  isRepositoryArchived = (org: string, repo: string): Promise<boolean> => {
    return this.restIssueRepository.isRepositoryArchived(org, repo);
  };
  getIssueSummariesByLabelAndState: IssueRepository['getIssueSummariesByLabelAndState'] =
    (params) => {
      return this.restIssueRepository.getIssueSummariesByLabelAndState(params);
    };
  get = async (issueUrl: string, project: Project): Promise<Issue | null> => {
    const projectItem =
      await this.graphqlProjectItemRepository.fetchProjectItemByUrl(
        issueUrl,
        project.id,
      );
    if (!projectItem) {
      return null;
    }
    return this.convertProjectItemToIssue(projectItem);
  };
  update = async (issue: Issue, _project: Project): Promise<void> => {
    await this.updateIssue(issue);
  };
  private parseIssueUrl = (
    issueUrl: string,
  ): {
    owner: string;
    repo: string;
    issueNumber: number;
    isPr: boolean;
  } => {
    const urlMatch = issueUrl.match(
      /github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/,
    );
    if (!urlMatch) {
      throw new Error(`Invalid GitHub issue URL: ${issueUrl}`);
    }
    return {
      owner: urlMatch[1],
      repo: urlMatch[2],
      issueNumber: parseInt(urlMatch[4], 10),
      isPr: urlMatch[3] === 'pull',
    };
  };

  private computePrStatus = (
    prUrl: string,
    headRefName: string | undefined,
    data: PrStatusComputationData,
  ): RelatedPullRequest => {
    const isConflicted = data.mergeable === 'CONFLICTING';
    const hasStatusCheckRollup = data.ciContexts.length > 0;
    const contexts = data.ciContexts;

    const requiredCheckNames = data.requiredCheckNames;
    const seenContextNames = new Set<string>();
    for (const ctx of contexts) {
      if ('name' in ctx) {
        seenContextNames.add(ctx.name);
      }
      if ('context' in ctx) {
        seenContextNames.add(ctx.context);
      }
    }

    const missingRequiredCheckNames = requiredCheckNames.filter(
      (name) => !seenContextNames.has(name),
    );
    const allRequiredChecksPassed = missingRequiredCheckNames.length === 0;

    const latestCheckRunByName = new Map<
      string,
      { conclusion: string | null; databaseId: number }
    >();
    for (const ctx of contexts) {
      if (ctx.__typename === 'CheckRun') {
        const existing = latestCheckRunByName.get(ctx.name);
        if (!existing || ctx.databaseId > existing.databaseId) {
          latestCheckRunByName.set(ctx.name, {
            conclusion: ctx.conclusion,
            databaseId: ctx.databaseId,
          });
        }
      }
    }
    const failureConclusions = new Set([
      'FAILURE',
      'CANCELLED',
      'TIMED_OUT',
      'ACTION_REQUIRED',
      'STARTUP_FAILURE',
      'STALE',
    ]);
    const latestRuns = [...latestCheckRunByName.values()];
    const statusContexts = contexts.filter(
      (
        ctx,
      ): ctx is {
        __typename: 'StatusContext';
        context: string;
        state: string;
      } => ctx.__typename === 'StatusContext',
    );
    const hasFailure =
      latestRuns.some(
        (r) => r.conclusion !== null && failureConclusions.has(r.conclusion),
      ) ||
      statusContexts.some(
        (ctx) => ctx.state === 'FAILURE' || ctx.state === 'ERROR',
      );
    const isCiStateSuccess = (() => {
      if (!hasStatusCheckRollup) return false;
      if (hasFailure) return false;
      const hasPending =
        latestRuns.some((r) => r.conclusion === null) ||
        statusContexts.some((ctx) => ctx.state === 'PENDING');
      return !hasPending;
    })();
    const isPassedAllCiJob =
      (isCiStateSuccess && allRequiredChecksPassed) ||
      data.isCiAbsentFromRepository === true;
    const isCiFailing = hasStatusCheckRollup && hasFailure;

    const reviewThreads = data.reviewThreads;
    const isResolvedAllReviewComments =
      reviewThreads.length === 0 ||
      reviewThreads.every((thread) => thread.isResolved);

    return {
      url: prUrl,
      branchName: headRefName ?? null,
      createdAt: new Date(0),
      isDraft: data.isDraft === true,
      isConflicted,
      mergeable: data.mergeable ?? null,
      isPassedAllCiJob,
      isCiStateSuccess,
      isCiFailing,
      isResolvedAllReviewComments,
      isBranchOutOfDate: false,
      missingRequiredCheckNames,
      reviewDecision: data.reviewDecision ?? null,
      ciStatusAvailability: 'AVAILABLE',
    };
  };

  private readonly requiredCheckNamesCache = new Map<
    string,
    {
      fetchedAtMs: number;
      names: string[];
      unreadable?: boolean;
    }
  >();

  private requiredCheckNamesDiskCacheKey = (
    owner: string,
    repo: string,
    branch: string,
  ): string => `requiredCheckNames/${owner}/${repo}/${branch}`;

  private isCiAbsentFromRepository = async (
    owner: string,
    repo: string,
    prNumber: number,
    baseBranch: string,
    headSha: string,
    requiredCheckNames: string[],
    ciContexts: CiContextNode[],
    unreadable: boolean,
  ): Promise<boolean> => {
    if (unreadable || requiredCheckNames.length > 0 || ciContexts.length > 0)
      return false;

    try {
      const ownerSegment = encodeURIComponent(owner);
      const repoSegment = encodeURIComponent(repo);
      const readWorkflowList = async (): Promise<Map<string, string>> => {
        const workflowStates = new Map<string, string>();
        for (let page = 1; ; page += 1) {
          const listUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/actions/workflows?per_page=100&page=${page}`;
          const response = await this.fetchReadWithRateLimitRetry((token) =>
            fetch(listUrl, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
              },
            }),
          );
          if (!response.ok) {
            await this.throwGitHubError(
              `Failed to fetch workflow list for ${owner}/${repo}`,
              response,
            );
          }
          const body: unknown = await response.json();
          if (!isWorkflowListResponse(body)) {
            throw new Error(
              `Unexpected workflow list shape for ${owner}/${repo}`,
            );
          }
          for (const workflow of body.workflows) {
            workflowStates.set(workflow.path, workflow.state);
          }
          if (body.workflows.length < 100) return workflowStates;
        }
      };
      const workflowStates = await readWorkflowList();
      const readWorkflowDirectory = async (
        ref: string,
      ): Promise<Set<string>> => {
        const directoryUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/contents/.github/workflows?ref=${encodeURIComponent(ref)}`;
        const response = await this.fetchReadWithRateLimitRetry((token) =>
          fetch(directoryUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        );
        if (response.status === 404) return new Set();
        if (!response.ok) {
          await this.throwGitHubError(
            `Failed to fetch workflow directory for ${owner}/${repo}@${ref}`,
            response,
          );
        }
        const body: unknown = await response.json();
        if (!Array.isArray(body)) {
          throw new Error(
            `Unexpected workflow directory shape for ${owner}/${repo}@${ref}`,
          );
        }
        return new Set(
          body.flatMap((entry) => {
            if (!isRecord(entry) || typeof entry.path !== 'string') return [];
            if (
              !/^\.github\/workflows\/[^/]+\.(?:yml|yaml)$/.test(entry.path)
            ) {
              return [];
            }
            const workflowState = workflowStates.get(entry.path);
            return workflowState === undefined || workflowState === 'active'
              ? [entry.path]
              : [];
          }),
        );
      };

      const headWorkflowPaths = await readWorkflowDirectory(headSha);
      const baseWorkflowPaths = await readWorkflowDirectory(baseBranch);
      const workflowPaths = new Set([
        ...headWorkflowPaths,
        ...baseWorkflowPaths,
      ]);
      if (workflowPaths.size === 0) return true;

      const changedFiles = await this.getChangedFilesForWorkflowTrigger(
        owner,
        repo,
        prNumber,
      );
      const readWorkflowFile = async (
        workflowPath: string,
        ref: string,
      ): Promise<string> => {
        const encodedPath = workflowPath
          .split('/')
          .map((segment) => encodeURIComponent(segment))
          .join('/');
        const fileUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
        const response = await this.fetchReadWithRateLimitRetry((token) =>
          fetch(fileUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        );
        if (!response.ok) {
          await this.throwGitHubError(
            `Failed to fetch workflow file ${workflowPath} for ${owner}/${repo}@${ref}`,
            response,
          );
        }
        const body: unknown = await response.json();
        if (!isWorkflowFileResponse(body)) {
          throw new Error(
            `Unexpected workflow file shape for ${workflowPath} in ${owner}/${repo}@${ref}`,
          );
        }
        return Buffer.from(body.content, 'base64').toString('utf8');
      };

      for (const workflowPath of workflowPaths) {
        const baseWorkflowText = baseWorkflowPaths.has(workflowPath)
          ? await readWorkflowFile(workflowPath, baseBranch)
          : null;
        if (baseWorkflowText !== null) {
          if (
            isPullRequestWorkflowTriggered(baseWorkflowText, {
              baseBranch,
              changedFiles,
            })
          ) {
            return false;
          }
        }
        if (headWorkflowPaths.has(workflowPath)) {
          const headWorkflowText = await readWorkflowFile(
            workflowPath,
            headSha,
          );
          if (
            isPullRequestWorkflowTriggered(headWorkflowText, {
              baseBranch,
              changedFiles,
            })
          ) {
            return false;
          }
        }
      }
      return true;
    } catch (error) {
      console.warn(
        `ApiV3CheerioRestIssueRepository: workflow-based CI absence check failed for ${owner}/${repo}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  };

  private getChangedFilesForWorkflowTrigger = async (
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<string[]> => {
    const changedFiles: string[] = [];
    for (let page = 1; ; page += 1) {
      const filesUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?per_page=100&page=${page}`;
      const response = await this.fetchReadWithRateLimitRetry((token) =>
        fetch(filesUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch changed files for ${owner}/${repo}#${prNumber}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isPullRequestFilesResponse(body)) {
        throw new Error(
          `Unexpected changed-file response for ${owner}/${repo}`,
        );
      }
      changedFiles.push(...body.map((file) => file.filename));
      if (changedFiles.length >= 3000) {
        throw new Error('Changed-file list reached the GitHub page limit');
      }
      if (body.length < 100) return changedFiles;
    }
  };

  private getRequiredCheckNames = async (
    owner: string,
    repo: string,
    branch: string,
    rejectForbidden = false,
  ): Promise<{ names: string[]; unreadable: boolean }> => {
    const inMemoryCacheKey = `${owner}/${repo}/${branch}`;
    const nowMs = (await this.dateRepository.now()).getTime();

    const inMemoryCached = this.requiredCheckNamesCache.get(inMemoryCacheKey);
    if (
      !rejectForbidden &&
      inMemoryCached &&
      nowMs - inMemoryCached.fetchedAtMs < REQUIRED_CHECKS_CACHE_TTL_MS
    ) {
      return {
        names: inMemoryCached.names,
        unreadable: inMemoryCached.unreadable === true,
      };
    }

    const diskCacheKey = this.requiredCheckNamesDiskCacheKey(
      owner,
      repo,
      branch,
    );
    const diskCacheRaw =
      await this.localStorageCacheRepository.getSingle(diskCacheKey);
    if (!rejectForbidden && isRequiredCheckNamesDiskCache(diskCacheRaw)) {
      if (nowMs - diskCacheRaw.fetchedAtMs < REQUIRED_CHECKS_CACHE_TTL_MS) {
        this.requiredCheckNamesCache.set(inMemoryCacheKey, {
          fetchedAtMs: diskCacheRaw.fetchedAtMs,
          names: diskCacheRaw.names,
          unreadable: diskCacheRaw.unreadable,
        });
        return {
          names: diskCacheRaw.names,
          unreadable: diskCacheRaw.unreadable === true,
        };
      }
    }

    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    const branchSegment = encodeURIComponent(branch);
    const requiredCheckNamesSet = new Set<string>();
    let unreadable = false;

    const rulesUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/rules/branches/${branchSegment}?per_page=100`;
    const rulesResponse = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(rulesUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(rulesUrl) },
    );
    if (rulesResponse.ok) {
      const rulesBody: unknown = await rulesResponse.json();
      if (!isBranchRulesResponse(rulesBody)) {
        throw new Error(
          `Unexpected response shape when fetching branch rules: ${owner}/${repo}/${branch}`,
        );
      }
      for (const rule of rulesBody) {
        if (rule.type !== 'required_status_checks') continue;
        for (const check of rule.parameters?.required_status_checks || []) {
          requiredCheckNamesSet.add(check.context);
        }
      }
    } else if (rulesResponse.status === 403 || rulesResponse.status === 404) {
      unreadable = true;
      if (rulesResponse.status === 403 || rejectForbidden) {
        const reason = await this.formatGitHubErrorWithStatus(rulesResponse);
        console.warn(
          `ApiV3CheerioRestIssueRepository: branch rules are not accessible for ${owner}/${repo}/${branch}, treating the required checks as unreadable. reason: ${reason}`,
        );
      }
      if (rejectForbidden) throw new Error('Branch rules are unreadable');
    } else if (rulesResponse.status !== 404) {
      await this.throwGitHubError(
        `Failed to fetch branch rules for ${owner}/${repo}/${branch}`,
        rulesResponse,
      );
    }

    const branchUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/branches/${branchSegment}`;
    const branchResponse = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(branchUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(branchUrl) },
    );
    if (branchResponse.ok) {
      const branchBody: unknown = await branchResponse.json();
      if (!isBranchDetailResponse(branchBody)) {
        throw new Error(
          `Unexpected response shape when fetching branch detail: ${owner}/${repo}/${branch}`,
        );
      }
      for (const context of branchBody.protection?.required_status_checks
        ?.contexts || []) {
        requiredCheckNamesSet.add(context);
      }
    } else if (branchResponse.status === 403 || branchResponse.status === 404) {
      unreadable = true;
      if (branchResponse.status === 403 || rejectForbidden) {
        const reason = await this.formatGitHubErrorWithStatus(branchResponse);
        console.warn(
          `ApiV3CheerioRestIssueRepository: branch detail (classic protection) is not accessible for ${owner}/${repo}/${branch}, treating the required checks as unreadable. reason: ${reason}`,
        );
      }
      if (rejectForbidden) throw new Error('Branch detail is unreadable');
    } else {
      await this.throwGitHubError(
        `Failed to fetch branch detail for ${owner}/${repo}/${branch}`,
        branchResponse,
      );
    }

    const names = Array.from(requiredCheckNamesSet);
    await this.localStorageCacheRepository.setSingle(diskCacheKey, {
      fetchedAtMs: nowMs,
      names,
      unreadable,
    });
    this.requiredCheckNamesCache.set(inMemoryCacheKey, {
      fetchedAtMs: nowMs,
      names,
      unreadable,
    });
    return { names, unreadable };
  };

  private ciContextDiskCacheKey = (
    owner: string,
    repo: string,
    sha: string,
  ): string => `ciContexts/${owner}-${repo}-${sha}`;

  private readCiContextDiskCache = async (
    owner: string,
    repo: string,
    sha: string,
  ): Promise<CiContextDiskCache | null> => {
    const raw = await this.localStorageCacheRepository.getSingle(
      this.ciContextDiskCacheKey(owner, repo, sha),
    );
    if (!isCiContextDiskCache(raw)) return null;
    return raw;
  };

  private writeCiContextDiskCache = async (
    owner: string,
    repo: string,
    sha: string,
    etag: string | null,
    contexts: CiContextNode[],
    combinedStatusEtag: string | null = null,
    unreadable = false,
  ): Promise<void> => {
    await this.localStorageCacheRepository.setSingle(
      this.ciContextDiskCacheKey(owner, repo, sha),
      {
        etag,
        combinedStatusEtag,
        contexts,
        fetchedAt: new Date().toISOString(),
        unreadable,
      },
    );
  };

  private getCheckRunsViaCheckSuitesFallback = async (
    owner: string,
    repo: string,
    commitSha: string,
  ): Promise<CiContextNode[]> => {
    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    const shaSegment = encodeURIComponent(commitSha);

    const checkSuitesUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/commits/${shaSegment}/check-suites`;
    const checkSuitesResponse = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(checkSuitesUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(checkSuitesUrl) },
    );

    if (!checkSuitesResponse.ok) {
      if (checkSuitesResponse.status === 404) {
        console.warn(
          `ApiV3CheerioRestIssueRepository: commits/${commitSha}/check-suites returned 404 for ${owner}/${repo}, treating as no check runs.`,
        );
        return [];
      }
      await this.throwGitHubError(
        `Failed to fetch check suites for ${owner}/${repo}@${commitSha}`,
        checkSuitesResponse,
      );
    }

    const checkSuitesBody: unknown = await checkSuitesResponse.json();
    if (!isCheckSuitesResponse(checkSuitesBody)) {
      throw new Error(
        `Unexpected response shape when fetching check suites: ${owner}/${repo}@${commitSha}`,
      );
    }

    const contexts: CiContextNode[] = [];
    const perPage = 100;
    for (const suite of checkSuitesBody.check_suites) {
      let page = 1;
      let hasMore = true;
      while (hasMore) {
        const runsUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/check-suites/${suite.id}/check-runs?per_page=${perPage}&page=${page}`;
        const runsResponse = await this.fetchReadWithRateLimitRetry(
          (token) =>
            fetch(runsUrl, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
              },
            }),
          { method: 'GET', path: sanitizeRestPath(runsUrl) },
        );
        if (!runsResponse.ok) {
          await this.throwGitHubError(
            `Failed to fetch check runs for suite ${suite.id} in ${owner}/${repo}`,
            runsResponse,
          );
        }
        const runsBody: unknown = await runsResponse.json();
        if (!isCheckRunsResponse(runsBody)) {
          throw new Error(
            `Unexpected response shape when fetching check runs for suite ${suite.id}: ${owner}/${repo}@${commitSha}`,
          );
        }
        for (const checkRun of runsBody.check_runs) {
          contexts.push({
            __typename: 'CheckRun',
            name: checkRun.name,
            conclusion: checkRun.conclusion
              ? checkRun.conclusion.toUpperCase()
              : null,
            databaseId: checkRun.id,
          });
        }
        if (
          runsBody.check_runs.length < perPage ||
          page * perPage >= runsBody.total_count
        ) {
          hasMore = false;
        } else {
          page += 1;
        }
      }
    }
    return contexts;
  };

  private getCommitCiContexts = async (
    owner: string,
    repo: string,
    commitSha: string,
    rejectWhenBothEndpointsMissing = false,
  ): Promise<{ contexts: CiContextNode[]; unreadable: boolean }> => {
    const inMemoryCacheKey = `${owner}/${repo}/${commitSha}`;
    const inMemoryCached =
      this.commitCiContextsInMemoryCache.get(inMemoryCacheKey);
    if (
      !rejectWhenBothEndpointsMissing &&
      inMemoryCached &&
      inMemoryCached.contexts.length > 0
    ) {
      return {
        contexts: inMemoryCached.contexts,
        unreadable: inMemoryCached.unreadable === true,
      };
    }

    const diskCache = await this.readCiContextDiskCache(owner, repo, commitSha);
    if (
      !rejectWhenBothEndpointsMissing &&
      diskCache &&
      diskCache.contexts.length > 0 &&
      diskCache.contexts.every(
        (ctx) =>
          ctx.__typename === 'StatusContext' ||
          (ctx.__typename === 'CheckRun' && ctx.conclusion !== null),
      )
    ) {
      this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
        contexts: diskCache.contexts,
        unreadable: diskCache.unreadable,
      });
      return {
        contexts: diskCache.contexts,
        unreadable: diskCache.unreadable === true,
      };
    }

    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    const shaSegment = encodeURIComponent(commitSha);

    const page1Headers: Record<string, string> = {
      Authorization: `Bearer ${this.ghToken}`,
      Accept: 'application/vnd.github+json',
    };
    if (diskCache?.etag && diskCache.contexts.length > 0) {
      page1Headers['If-None-Match'] = diskCache.etag;
    }

    const page1Url = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/commits/${shaSegment}/check-runs?per_page=100&page=1`;
    const page1Response = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(page1Url, {
          method: 'GET',
          headers: { ...page1Headers, Authorization: `Bearer ${token}` },
        }),
      { method: 'GET', path: sanitizeRestPath(page1Url) },
    );

    if (
      !page1Response.ok &&
      hasRateLimitSignals(
        page1Response.status,
        page1Response.headers,
        await page1Response.clone().text(),
      )
    ) {
      if (diskCache) {
        const ageSeconds = Math.round(
          (Date.now() - new Date(diskCache.fetchedAt).getTime()) / 1000,
        );
        console.warn(
          `Rate limited fetching CI contexts for ${owner}/${repo}@${commitSha}; returning cached state from ${ageSeconds}s ago`,
        );
        const cachedStateUnreadable =
          diskCache.unreadable === true || diskCache.contexts.length === 0;
        this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
          contexts: diskCache.contexts,
          unreadable: cachedStateUnreadable,
        });
        return {
          contexts: diskCache.contexts,
          unreadable: cachedStateUnreadable,
        };
      }
      const formatted = await this.formatGitHubErrorWithStatus(page1Response);
      throw new GitHubRateLimitError(
        `Failed to fetch check runs for ${owner}/${repo}@${commitSha}: ${formatted}`,
        computeRateLimitResetIso(page1Response.headers),
      );
    }

    if (page1Response.status === 304 && diskCache) {
      this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
        contexts: diskCache.contexts,
        unreadable: diskCache.unreadable,
      });
      return {
        contexts: diskCache.contexts,
        unreadable: diskCache.unreadable === true,
      };
    }

    const newEtag = page1Response.headers.get('etag');

    if (!page1Response.ok && page1Response.status === 404) {
      const fallbackContexts = await this.getCheckRunsViaCheckSuitesFallback(
        owner,
        repo,
        commitSha,
      );
      if (rejectWhenBothEndpointsMissing && fallbackContexts.length === 0) {
        throw new Error(
          `Check runs are unreadable for ${owner}/${repo}@${commitSha}`,
        );
      }
      await this.writeCiContextDiskCache(
        owner,
        repo,
        commitSha,
        null,
        fallbackContexts,
        null,
        fallbackContexts.length === 0,
      );
      this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
        contexts: fallbackContexts,
        unreadable: fallbackContexts.length === 0,
      });
      return {
        contexts: fallbackContexts,
        unreadable: fallbackContexts.length === 0,
      };
    }

    if (!page1Response.ok) {
      const reason = await this.formatGitHubErrorWithStatus(page1Response);
      throw new Error(
        `Failed to fetch check runs for ${owner}/${repo}@${commitSha}: ${reason}`,
      );
    }

    const page1Body: unknown = await page1Response.json();
    if (!isCheckRunsResponse(page1Body)) {
      throw new Error(
        `Unexpected response shape when fetching check runs: ${owner}/${repo}@${commitSha}`,
      );
    }

    const contexts: CiContextNode[] = [];
    for (const checkRun of page1Body.check_runs) {
      contexts.push({
        __typename: 'CheckRun',
        name: checkRun.name,
        conclusion: checkRun.conclusion
          ? checkRun.conclusion.toUpperCase()
          : null,
        databaseId: checkRun.id,
      });
    }

    const perPage = 100;
    let page = 2;
    let hasMore =
      page1Body.check_runs.length >= perPage && perPage < page1Body.total_count;

    while (hasMore) {
      const pageUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/commits/${shaSegment}/check-runs?per_page=${perPage}&page=${page}`;
      const pageResponse = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(pageUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(pageUrl) },
      );

      if (
        !pageResponse.ok &&
        hasRateLimitSignals(
          pageResponse.status,
          pageResponse.headers,
          await pageResponse.clone().text(),
        )
      ) {
        if (diskCache) {
          const ageSeconds = Math.round(
            (Date.now() - new Date(diskCache.fetchedAt).getTime()) / 1000,
          );
          console.warn(
            `Rate limited fetching CI context page ${page} for ${owner}/${repo}@${commitSha}; returning cached state from ${ageSeconds}s ago`,
          );
          const cachedStateUnreadable =
            diskCache.unreadable === true || diskCache.contexts.length === 0;
          this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
            contexts: diskCache.contexts,
            unreadable: cachedStateUnreadable,
          });
          return {
            contexts: diskCache.contexts,
            unreadable: cachedStateUnreadable,
          };
        }
        const formatted = await this.formatGitHubErrorWithStatus(pageResponse);
        throw new GitHubRateLimitError(
          `Failed to fetch check runs for ${owner}/${repo}@${commitSha}: ${formatted}`,
          computeRateLimitResetIso(pageResponse.headers),
        );
      }

      if (!pageResponse.ok) {
        const reason = await this.formatGitHubErrorWithStatus(pageResponse);
        throw new Error(
          `Failed to fetch check runs for ${owner}/${repo}@${commitSha}: ${reason}`,
        );
      }

      const pageBody: unknown = await pageResponse.json();
      if (!isCheckRunsResponse(pageBody)) {
        throw new Error(
          `Unexpected response shape when fetching check runs: ${owner}/${repo}@${commitSha}`,
        );
      }
      for (const checkRun of pageBody.check_runs) {
        contexts.push({
          __typename: 'CheckRun',
          name: checkRun.name,
          conclusion: checkRun.conclusion
            ? checkRun.conclusion.toUpperCase()
            : null,
          databaseId: checkRun.id,
        });
      }
      if (
        pageBody.check_runs.length < perPage ||
        page * perPage >= pageBody.total_count
      ) {
        hasMore = false;
      } else {
        page += 1;
      }
    }

    const combinedStatusHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
    };
    if (diskCache?.combinedStatusEtag) {
      combinedStatusHeaders['If-None-Match'] = diskCache.combinedStatusEtag;
    }

    const combinedStatusUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/commits/${shaSegment}/status?per_page=100`;
    const combinedStatusResponse = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(combinedStatusUrl, {
          method: 'GET',
          headers: {
            ...combinedStatusHeaders,
            Authorization: `Bearer ${token}`,
          },
        }),
      { method: 'GET', path: sanitizeRestPath(combinedStatusUrl) },
    );

    if (
      !combinedStatusResponse.ok &&
      hasRateLimitSignals(
        combinedStatusResponse.status,
        combinedStatusResponse.headers,
        await combinedStatusResponse.clone().text(),
      )
    ) {
      if (diskCache) {
        const ageSeconds = Math.round(
          (Date.now() - new Date(diskCache.fetchedAt).getTime()) / 1000,
        );
        console.warn(
          `Rate limited fetching combined status for ${owner}/${repo}@${commitSha}; returning cached state from ${ageSeconds}s ago`,
        );
        const cachedStateUnreadable =
          diskCache.unreadable === true || diskCache.contexts.length === 0;
        this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
          contexts: diskCache.contexts,
          unreadable: cachedStateUnreadable,
        });
        return {
          contexts: diskCache.contexts,
          unreadable: cachedStateUnreadable,
        };
      }
      const formatted = await this.formatGitHubErrorWithStatus(
        combinedStatusResponse,
      );
      throw new GitHubRateLimitError(
        `Failed to fetch combined status for ${owner}/${repo}@${commitSha}: ${formatted}`,
        computeRateLimitResetIso(combinedStatusResponse.headers),
      );
    }

    const newCombinedStatusEtag = combinedStatusResponse.headers.get('etag');

    if (combinedStatusResponse.status === 304 && diskCache) {
      const cachedStatusContexts = diskCache.contexts.filter(
        (ctx) => ctx.__typename === 'StatusContext',
      );
      for (const ctx of cachedStatusContexts) {
        contexts.push(ctx);
      }
      await this.writeCiContextDiskCache(
        owner,
        repo,
        commitSha,
        newEtag,
        contexts,
        diskCache.combinedStatusEtag ?? null,
      );
      this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
        contexts,
        unreadable: false,
      });
      return { contexts, unreadable: false };
    }

    if (!combinedStatusResponse.ok) {
      const reason = await this.formatGitHubErrorWithStatus(
        combinedStatusResponse,
      );
      if (
        !rejectWhenBothEndpointsMissing &&
        (combinedStatusResponse.status === 403 ||
          combinedStatusResponse.status === 404)
      ) {
        await this.writeCiContextDiskCache(
          owner,
          repo,
          commitSha,
          newEtag,
          contexts,
          newCombinedStatusEtag,
          true,
        );
        this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
          contexts,
          unreadable: true,
        });
        return { contexts, unreadable: true };
      }
      throw new Error(
        `Failed to fetch combined status for ${owner}/${repo}@${commitSha}: ${reason}`,
      );
    }

    const combinedStatusBody: unknown = await combinedStatusResponse.json();
    if (!isCombinedStatusResponse(combinedStatusBody)) {
      throw new Error(
        `Unexpected response shape when fetching combined status: ${owner}/${repo}@${commitSha}`,
      );
    }
    for (const status of combinedStatusBody.statuses) {
      contexts.push({
        __typename: 'StatusContext',
        context: status.context,
        state: status.state.toUpperCase(),
      });
    }

    await this.writeCiContextDiskCache(
      owner,
      repo,
      commitSha,
      newEtag,
      contexts,
      newCombinedStatusEtag,
    );
    this.commitCiContextsInMemoryCache.set(inMemoryCacheKey, {
      contexts,
      unreadable: false,
    });
    return { contexts, unreadable: false };
  };

  private fetchSlimPullRequest = async (
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<SlimPullRequest | null> => {
    const query = `
      query PullRequestSlimStatus($owner: String!, $repo: String!, $prNumber: Int!, $reviewThreadsAfter: String) {
        repository(owner: $owner, name: $repo) {
          pullRequest(number: $prNumber) {
            url
            state
            isDraft
            headRefName
            baseRefName
            mergeable
            headRefOid
            reviewDecision
            reviewThreads(first: 100, after: $reviewThreadsAfter) {
              pageInfo {
                endCursor
                hasNextPage
              }
              nodes {
                isResolved
              }
            }
          }
        }
      }
    `;

    let slimPullRequest: SlimPullRequest | null = null;
    let reviewThreadsAfter: string | null = null;
    let hasNextPage = true;

    while (hasNextPage) {
      const response = await this.fetchWithRateLimitRetry(() =>
        fetchGithubGraphql({
          ghToken: this.ghToken,
          query,
          variables: { owner, repo, prNumber, reviewThreadsAfter },
        }),
      );

      if (!response.ok) {
        throw new Error(
          `Failed to fetch pull request from GitHub GraphQL API: HTTP ${response.status}`,
        );
      }

      const responseData: unknown = await response.json();
      if (!isSlimPullRequestResponse(responseData)) {
        throw new Error('Unexpected response shape when fetching pull request');
      }

      if (responseData.errors && responseData.errors.length > 0) {
        throw new Error(
          `GraphQL errors: ${JSON.stringify(responseData.errors)}`,
        );
      }

      const pr = responseData.data?.repository?.pullRequest;
      if (!pr) {
        return null;
      }

      if (!slimPullRequest) {
        slimPullRequest = {
          url: pr.url,
          state: pr.state,
          isDraft: pr.isDraft,
          headRefName: pr.headRefName,
          baseRefName: pr.baseRefName,
          mergeable: pr.mergeable,
          headRefOid: pr.headRefOid,
          reviewDecision: pr.reviewDecision,
          reviewThreads: [],
        };
      }
      for (const thread of pr.reviewThreads?.nodes || []) {
        slimPullRequest.reviewThreads.push({ isResolved: thread.isResolved });
      }

      hasNextPage = pr.reviewThreads?.pageInfo.hasNextPage === true;
      reviewThreadsAfter = pr.reviewThreads?.pageInfo.endCursor ?? null;
    }

    return slimPullRequest;
  };

  private buildRelatedPullRequestFromSlim = async (
    owner: string,
    repo: string,
    prNumber: number,
    slimPullRequest: SlimPullRequest,
    applyCiAbsenceGate = false,
    rejectForbidden = applyCiAbsenceGate,
  ): Promise<RelatedPullRequest> => {
    const ciContextResult = slimPullRequest.headRefOid
      ? await this.getCommitCiContexts(
          owner,
          repo,
          slimPullRequest.headRefOid,
          rejectForbidden,
        )
      : { contexts: [], unreadable: false };
    const requiredCheckResult = slimPullRequest.baseRefName
      ? await this.getRequiredCheckNames(
          owner,
          repo,
          slimPullRequest.baseRefName,
          rejectForbidden && ciContextResult.contexts.length === 0,
        )
      : { names: [], unreadable: false };
    const isCiAbsentFromRepository =
      applyCiAbsenceGate &&
      slimPullRequest.baseRefName &&
      slimPullRequest.headRefOid
        ? await this.isCiAbsentFromRepository(
            owner,
            repo,
            prNumber,
            slimPullRequest.baseRefName,
            slimPullRequest.headRefOid,
            requiredCheckResult.names,
            ciContextResult.contexts,
            requiredCheckResult.unreadable || ciContextResult.unreadable,
          )
        : false;
    return this.computePrStatus(
      slimPullRequest.url,
      slimPullRequest.headRefName,
      {
        isDraft: slimPullRequest.isDraft,
        mergeable: slimPullRequest.mergeable,
        reviewDecision: slimPullRequest.reviewDecision,
        requiredCheckNames: requiredCheckResult.names,
        ciContexts: ciContextResult.contexts,
        reviewThreads: slimPullRequest.reviewThreads,
        isCiAbsentFromRepository,
      },
    );
  };

  private buildRelatedPullRequestWithUnknownCiStatus = (
    slimPullRequest: SlimPullRequest,
  ): RelatedPullRequest => ({
    ...this.computePrStatus(slimPullRequest.url, slimPullRequest.headRefName, {
      isDraft: slimPullRequest.isDraft,
      mergeable: slimPullRequest.mergeable,
      reviewDecision: slimPullRequest.reviewDecision,
      requiredCheckNames: [],
      ciContexts: [],
      reviewThreads: slimPullRequest.reviewThreads,
    }),
    isPassedAllCiJob: false,
    isCiStateSuccess: false,
    missingRequiredCheckNames: [],
    ciStatusAvailability: 'UNAVAILABLE',
  });

  private resolveMergeabilityWithRetry = async (
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<{
    mergeable: string | null;
    mergeStateStatus: string | null;
  } | null> => {
    const query = `
      query PullRequestMergeability($owner: String!, $repo: String!, $prNumber: Int!) {
        repository(owner: $owner, name: $repo) {
          pullRequest(number: $prNumber) {
            mergeable
            mergeStateStatus
          }
        }
      }
    `;

    const maxAttempts = 3;
    const retryDelayMilliseconds = 1000;
    let lastResult: {
      mergeable: string | null;
      mergeStateStatus: string | null;
    } | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0) {
        await this.sleep(retryDelayMilliseconds);
      }

      const response = await this.fetchWithRateLimitRetry(() =>
        fetchGithubGraphql({
          ghToken: this.ghToken,
          query,
          variables: { owner, repo, prNumber },
        }),
      );

      if (!response.ok) {
        throw new Error(
          `Failed to fetch pull request mergeability from GitHub GraphQL API: HTTP ${response.status}`,
        );
      }

      const responseData: unknown = await response.json();
      if (!isPullRequestMergeabilityResponse(responseData)) {
        throw new Error(
          `Unexpected response shape when fetching pull request mergeability: ${owner}/${repo}#${prNumber}`,
        );
      }

      if (responseData.errors && responseData.errors.length > 0) {
        throw new Error(
          `GraphQL errors: ${JSON.stringify(responseData.errors)}`,
        );
      }

      const pr = responseData.data?.repository?.pullRequest;
      if (!pr) {
        return null;
      }

      lastResult = {
        mergeable: pr.mergeable ?? null,
        mergeStateStatus: pr.mergeStateStatus ?? null,
      };

      if (lastResult.mergeable !== null && lastResult.mergeable !== 'UNKNOWN') {
        return lastResult;
      }
    }

    return lastResult;
  };

  findRelatedOpenPRs = async (
    issueUrl: string,
    options?: {
      bypassCache?: boolean;
      includeCiStatusUnavailable?: boolean;
      includeClosedPullRequests?: boolean;
    },
  ): Promise<RelatedPullRequest[]> => {
    const { owner, repo, issueNumber, isPr } = this.parseIssueUrl(issueUrl);
    if (isPr) {
      throw new Error(
        'findRelatedOpenPRs only supports issue URLs, not pull request URLs',
      );
    }
    const includeCiStatusUnavailable =
      options?.includeCiStatusUnavailable === true;
    const includeClosedPullRequests =
      options?.includeClosedPullRequests === true;

    const nowMs = (await this.dateRepository.now()).getTime();
    const cacheKey = `related-open-prs/${owner}/${repo}/${issueNumber}`;
    const cachedRaw =
      await this.localStorageCacheRepository.getSingle(cacheKey);
    if (
      !options?.bypassCache &&
      !includeClosedPullRequests &&
      isCachedRelatedOpenPrs(cachedRaw) &&
      nowMs - cachedRaw.fetchedAtMs < RELATED_OPEN_PRS_CACHE_TTL_MS
    ) {
      return filterRelatedOpenPrsByCiStatusAvailability(
        cachedRaw.prs.map((pr) => ({
          ...pr,
          createdAt: new Date(pr.createdAt),
        })),
        includeCiStatusUnavailable,
      );
    }

    const query = `
      query IssueRelatedOpenPullRequests($owner: String!, $repo: String!, $issueNumber: Int!, $after: String, $commentsAfter: String) {
        repository(owner: $owner, name: $repo) {
          issue(number: $issueNumber) {
            comments(first: 100, after: $commentsAfter) {
              pageInfo {
                endCursor
                hasNextPage
              }
              nodes {
                body
              }
            }
            timelineItems(first: 100, after: $after, itemTypes: [CROSS_REFERENCED_EVENT]) {
              pageInfo {
                endCursor
                hasNextPage
              }
              nodes {
                __typename
                ... on CrossReferencedEvent {
                  willCloseTarget
                  source {
                    __typename
                    ... on PullRequest {
                      url
                      number
                      body
                      state
                      createdAt
                      isDraft
                      mergeable
                      headRefName
                      baseRefName
                      baseRef {
                        name
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    `;

    const relatedPRsMap: Map<string, RelatedPullRequest> = new Map();
    let after: string | null = null;
    let hasNextPage = true;
    let commentsAfter: string | null = null;
    let commentsHasNextPage = true;
    const taskCommentBodies: string[] = [];
    const timelinePullRequests: NonNullable<TimelineItem['source']>[] = [];

    while (hasNextPage || commentsHasNextPage) {
      const response = await this.fetchWithRateLimitRetry(() =>
        fetchGithubGraphql({
          ghToken: this.ghToken,
          query,
          variables: { owner, repo, issueNumber, after, commentsAfter },
        }),
      );

      if (!response.ok) {
        await this.throwGitHubError(
          'Failed to fetch issue timeline from GitHub GraphQL API',
          response,
        );
      }

      const responseData: unknown = await response.json();
      if (!isIssueTimelineResponse(responseData)) {
        throw new Error(
          `Unexpected response shape when fetching issue timeline: ${issueUrl}`,
        );
      }

      const issueData = responseData.data?.repository?.issue;
      if (!issueData) {
        console.info(
          `ApiV3CheerioRestIssueRepository: issue not found when fetching timeline, returning empty related PRs. issueUrl: ${issueUrl}`,
        );
        return [];
      }

      if (commentsHasNextPage) {
        taskCommentBodies.push(
          ...(issueData.comments?.nodes ?? []).flatMap((node) =>
            node?.body ? [node.body] : [],
          ),
        );
        commentsHasNextPage =
          issueData.comments?.pageInfo?.hasNextPage ?? false;
        commentsAfter = issueData.comments?.pageInfo?.endCursor ?? null;
      }

      const timelineNodes = hasNextPage
        ? (issueData.timelineItems?.nodes ?? [])
        : [];
      for (const item of timelineNodes) {
        if (!item) {
          console.warn(
            `ApiV3CheerioRestIssueRepository: skipping null timeline node returned by GitHub GraphQL API. issueUrl: ${issueUrl}`,
          );
          continue;
        }
        if (
          !this.isRelatedOpenPullRequestTimelineItem(
            item,
            issueUrl,
            includeClosedPullRequests,
          )
        )
          continue;

        timelinePullRequests.push(item.source);
      }

      if (hasNextPage) {
        hasNextPage = issueData.timelineItems?.pageInfo?.hasNextPage ?? false;
        after = issueData.timelineItems?.pageInfo?.endCursor ?? null;
      }
    }

    const recordedPrUrls = pullRequestUrlsFromCommentBodies(taskCommentBodies);
    const statesByUrl = await this.fetchSlimPullRequestStatesByUrl([
      ...timelinePullRequests.flatMap((pr) =>
        pr.url && pr.number !== undefined ? [pr.url] : [],
      ),
      ...recordedPrUrls,
    ]);

    for (const pr of timelinePullRequests) {
      await this.relatedOpenPullRequestRecord(
        pr,
        relatedPRsMap,
        statesByUrl,
        includeClosedPullRequests,
      );
    }

    for (const recordedUrl of recordedPrUrls) {
      if (relatedPRsMap.has(recordedUrl)) continue;
      await this.relatedOpenPullRequestRecord(
        {
          __typename: 'PullRequest',
          url: recordedUrl,
          number: Number(recordedUrl.split('/').pop()),
          body: null,
          state: 'OPEN',
        },
        relatedPRsMap,
        statesByUrl,
        includeClosedPullRequests,
      );
    }

    const prs = Array.from(relatedPRsMap.values());
    if (!includeClosedPullRequests) {
      await this.localStorageCacheRepository.setSingle(cacheKey, {
        fetchedAtMs: nowMs,
        prs: prs.map((pr) => ({
          ...pr,
          createdAt: pr.createdAt.toISOString(),
        })),
      });
    }
    return filterRelatedOpenPrsByCiStatusAvailability(
      prs,
      includeCiStatusUnavailable,
    );
  };

  private relatedOpenPullRequestRecord = async (
    pr: NonNullable<TimelineItem['source']>,
    relatedPRsMap: Map<string, RelatedPullRequest>,
    prefetchedSlimPullRequests: Map<string, SlimPullRequest | null> = new Map(),
    includeClosedPullRequests = false,
  ): Promise<void> => {
    const prUrl = pr.url || '';

    if (!prUrl) return;

    const { owner: prOwner, repo: prRepo } = this.parseIssueUrl(prUrl);

    let isConflicted = pr.mergeable === 'CONFLICTING';
    let mergeable: string | null = pr.mergeable ?? null;
    if (
      pr.number !== undefined &&
      (pr.mergeable === undefined ||
        pr.mergeable === null ||
        pr.mergeable === 'UNKNOWN')
    ) {
      const prefetchedSlimPullRequest = prefetchedSlimPullRequests.has(prUrl)
        ? (prefetchedSlimPullRequests.get(prUrl) ?? null)
        : null;
      if (
        pr.mergeable === undefined &&
        prefetchedSlimPullRequest &&
        prefetchedSlimPullRequest.mergeable !== null &&
        prefetchedSlimPullRequest.mergeable !== undefined &&
        prefetchedSlimPullRequest.mergeable !== 'UNKNOWN'
      ) {
        mergeable = prefetchedSlimPullRequest.mergeable;
        isConflicted =
          mergeable === 'CONFLICTING' ||
          prefetchedSlimPullRequest.mergeStateStatus === 'DIRTY';
      } else {
        let resolved: {
          mergeable: string | null;
          mergeStateStatus: string | null;
        } | null;
        try {
          resolved = await this.resolveMergeabilityWithRetry(
            prOwner,
            prRepo,
            pr.number,
          );
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          if (errorMessage.includes('NOT_FOUND')) {
            console.info(
              `ApiV3CheerioRestIssueRepository: pull request no longer exists, excluding it from related open PRs. prUrl: ${prUrl}`,
            );
          } else {
            console.warn(
              `ApiV3CheerioRestIssueRepository: resolveMergeabilityWithRetry failed, skipping PR for this cycle. prUrl: ${prUrl} error: ${errorMessage}`,
            );
          }
          return;
        }
        if (resolved !== null) {
          mergeable = resolved.mergeable;
          isConflicted =
            resolved.mergeable === 'CONFLICTING' ||
            resolved.mergeStateStatus === 'DIRTY';
        }
      }
    }

    if (pr.number === undefined) return;

    let slimPullRequest: SlimPullRequest;
    try {
      const fetchedSlimPullRequest = prefetchedSlimPullRequests.has(prUrl)
        ? (prefetchedSlimPullRequests.get(prUrl) ?? null)
        : await this.fetchSlimPullRequest(prOwner, prRepo, pr.number);
      if (
        !fetchedSlimPullRequest ||
        !isAcceptedRelatedPullRequestState(
          fetchedSlimPullRequest.state,
          includeClosedPullRequests,
        )
      ) {
        console.info(
          `ApiV3CheerioRestIssueRepository: pull request is no longer open, excluding it from related open PRs. prUrl: ${prUrl}`,
        );
        return;
      }
      slimPullRequest = fetchedSlimPullRequest;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.warn(
        `ApiV3CheerioRestIssueRepository: fetching pull request status failed, skipping PR for this cycle. prUrl: ${prUrl} error: ${errorMessage}`,
      );
      return;
    }
    const baseRefName =
      slimPullRequest.baseRefName ?? pr.baseRefName ?? pr.baseRef?.name;
    const slimPullRequestWithRefs: SlimPullRequest = {
      ...slimPullRequest,
      url: slimPullRequest.url || prUrl,
      headRefName: slimPullRequest.headRefName ?? pr.headRefName,
      baseRefName,
    };
    let prStatus: RelatedPullRequest;
    try {
      prStatus = await this.buildRelatedPullRequestFromSlim(
        prOwner,
        prRepo,
        pr.number,
        slimPullRequestWithRefs,
        true,
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.warn(
        `ApiV3CheerioRestIssueRepository: fetching pull request CI status failed, keeping PR with unknown CI status. prUrl: ${prUrl} error: ${errorMessage}`,
      );
      prStatus = this.buildRelatedPullRequestWithUnknownCiStatus(
        slimPullRequestWithRefs,
      );
    }

    relatedPRsMap.set(prUrl, {
      ...prStatus,
      isConflicted,
      mergeable,
      createdAt: pr.createdAt ? new Date(pr.createdAt) : new Date(0),
    });
  };

  private isRelatedOpenPullRequestTimelineItem = (
    item: TimelineItem | null,
    issueUrl: string,
    includeClosedPullRequests = false,
  ): item is TimelineItem & {
    source: NonNullable<TimelineItem['source']>;
  } => {
    if (!item) return false;
    if (item.__typename !== 'CrossReferencedEvent') return false;
    if (!item.source || item.source.__typename !== 'PullRequest') return false;
    if (
      item.source.state === undefined ||
      !isAcceptedRelatedPullRequestState(
        item.source.state,
        includeClosedPullRequests,
      )
    ) {
      return false;
    }
    return isPullRequestRelatedToIssue({
      willCloseTarget: item.willCloseTarget === true,
      prBody: item.source.body ?? null,
      prUrl: item.source.url ?? '',
      issueUrl,
    });
  };

  findRelatedOpenPrUrls = async (
    issueUrls: string[],
  ): Promise<Map<string, string[]>> => {
    const references: RelatedOpenPrUrlReference[] = [];
    for (const issueUrl of Array.from(new Set(issueUrls))) {
      const parsedUrl = this.parseIssueUrl(issueUrl);
      if (parsedUrl.isPr) {
        continue;
      }
      references.push({
        issueUrl,
        owner: parsedUrl.owner,
        repo: parsedUrl.repo,
        issueNumber: parsedUrl.issueNumber,
      });
    }

    const lookups: RelatedOpenPrUrlLookup[] = [];
    for (
      let start = 0;
      start < references.length;
      start += RELATED_OPEN_PULL_REQUEST_URLS_BATCH_SIZE
    ) {
      const batchReferences = references.slice(
        start,
        start + RELATED_OPEN_PULL_REQUEST_URLS_BATCH_SIZE,
      );
      lookups.push(
        ...(await this.collectRelatedOpenPrLookupsByBisectingFailedBatches(
          batchReferences,
        )),
      );
    }

    const statesByUrl = await this.fetchSlimPullRequestStatesByUrl(
      recordedPrUrlsOfLookups(lookups),
    );
    const resolved = new Map<string, string[]>();
    for (const lookup of lookups) {
      try {
        resolved.set(
          lookup.reference.issueUrl,
          await this.resolveRelatedOpenPrUrlsOfLookup(lookup, statesByUrl),
        );
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        console.info(
          `ApiV3CheerioRestIssueRepository: recorded pull request state resolution failed for issue ${lookup.reference.issueUrl}, retrying that issue alone. error: ${errorMessage}`,
        );
        const retriedResolved = await this.resolveRelatedOpenPrUrlsForOneIssue(
          lookup.reference,
        );
        for (const [issueUrl, prUrls] of retriedResolved) {
          resolved.set(issueUrl, prUrls);
        }
      }
    }
    return resolved;
  };

  private collectRelatedOpenPrLookupsByBisectingFailedBatches = async (
    references: RelatedOpenPrUrlReference[],
  ): Promise<RelatedOpenPrUrlLookup[]> => {
    try {
      return await this.collectRelatedOpenPrLookupsInOneQuery(references);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      if (references.length === 1) {
        console.warn(
          `ApiV3CheerioRestIssueRepository: related open pull request query failed for issue ${references[0].issueUrl}, leaving it unresolved. error: ${errorMessage}`,
        );
        return [];
      }
      const splitPoint = Math.ceil(references.length / 2);
      const firstHalfLookups =
        await this.collectRelatedOpenPrLookupsByBisectingFailedBatches(
          references.slice(0, splitPoint),
        );
      const secondHalfLookups =
        await this.collectRelatedOpenPrLookupsByBisectingFailedBatches(
          references.slice(splitPoint),
        );
      return [...firstHalfLookups, ...secondHalfLookups];
    }
  };

  private resolveRelatedOpenPrUrlsForOneIssue = async (
    reference: RelatedOpenPrUrlReference,
  ): Promise<Map<string, string[]>> => {
    try {
      return await this.fetchRelatedOpenPrUrlsInOneQuery([reference]);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.warn(
        `ApiV3CheerioRestIssueRepository: related open pull request query failed for issue ${reference.issueUrl}, leaving it unresolved. error: ${errorMessage}`,
      );
      return new Map<string, string[]>();
    }
  };

  private fetchRelatedOpenPrUrlsInOneQuery = async (
    references: RelatedOpenPrUrlReference[],
  ): Promise<Map<string, string[]>> => {
    const lookups =
      await this.collectRelatedOpenPrLookupsInOneQuery(references);
    const statesByUrl = await this.fetchSlimPullRequestStatesByUrl(
      recordedPrUrlsOfLookups(lookups),
    );
    const prUrlsByIssueUrl = new Map<string, string[]>();
    for (const lookup of lookups) {
      prUrlsByIssueUrl.set(
        lookup.reference.issueUrl,
        await this.resolveRelatedOpenPrUrlsOfLookup(lookup, statesByUrl),
      );
    }
    return prUrlsByIssueUrl;
  };

  private resolveRelatedOpenPrUrlsOfLookup = async (
    lookup: RelatedOpenPrUrlLookup,
    statesByUrl: Map<string, SlimPullRequest | null>,
  ): Promise<string[]> => {
    if (lookup.kind === 'decided') {
      return lookup.prUrls;
    }
    const openRecordedPrUrls = await this.resolveOpenRecordedPrUrls(
      lookup.recordedPrUrls,
      statesByUrl,
    );
    return Array.from(
      new Set([...lookup.timelinePrUrls, ...openRecordedPrUrls]),
    );
  };

  private collectRelatedOpenPrLookupsInOneQuery = async (
    references: RelatedOpenPrUrlReference[],
  ): Promise<RelatedOpenPrUrlLookup[]> => {
    const aliasOf = (index: number): string => `issue${index}`;
    const variableDeclarations = references
      .map(
        (_, index) =>
          `$owner${index}: String!, $repo${index}: String!, $issueNumber${index}: Int!`,
      )
      .join(', ');
    const selections = references
      .map(
        (
          _,
          index,
        ) => `  ${aliasOf(index)}: repository(owner: $owner${index}, name: $repo${index}) {
    issue(number: $issueNumber${index}) {
      comments(first: 100) {
        pageInfo {
          endCursor
          hasNextPage
        }
        nodes {
          body
        }
      }
      timelineItems(first: ${RELATED_OPEN_PULL_REQUEST_URLS_TIMELINE_PAGE_SIZE}, itemTypes: [CROSS_REFERENCED_EVENT]) {
        pageInfo {
          endCursor
          hasNextPage
        }
        nodes {
          __typename
          ... on CrossReferencedEvent {
            willCloseTarget
            source {
              __typename
              ... on PullRequest {
                url
                state
                body
              }
            }
          }
        }
      }
    }
  }`,
      )
      .join('\n');
    const query = `query IssueRelatedOpenPullRequestUrlsBatch(${variableDeclarations}) {\n${selections}\n}`;
    const variables: Record<string, string | number> = {};
    references.forEach((reference, index) => {
      variables[`owner${index}`] = reference.owner;
      variables[`repo${index}`] = reference.repo;
      variables[`issueNumber${index}`] = reference.issueNumber;
    });

    const response = await this.fetchWithRateLimitRetry(() =>
      fetchGithubGraphql({ ghToken: this.ghToken, query, variables }),
    );
    if (!response.ok) {
      throw new Error(
        `Failed to fetch issue timelines from GitHub GraphQL API: HTTP ${response.status}`,
      );
    }
    const responseData: unknown = await response.json();
    if (!isIssueRelatedOpenPullRequestUrlsBatchResponse(responseData)) {
      throw new Error(
        'Unexpected response shape when fetching issue timelines',
      );
    }
    const errors = responseData.errors || [];
    const notFoundAliases = new Set(
      errors
        .filter((error) => error.type === 'NOT_FOUND')
        .map((error) => String(error.path?.[0] ?? '')),
    );
    const otherErrorAliases = new Set(
      errors
        .filter((error) => error.type !== 'NOT_FOUND')
        .map((error) => String(error.path?.[0] ?? '')),
    );
    if (!responseData.data) {
      throw new Error(`GraphQL errors: ${JSON.stringify(errors)}`);
    }
    const unattributedError = errors.some(
      (error) => error.type !== 'NOT_FOUND' && !error.path,
    );
    if (unattributedError) {
      throw new Error(`GraphQL errors: ${JSON.stringify(errors)}`);
    }

    const lookups: RelatedOpenPrUrlLookup[] = [];
    for (const [index, reference] of references.entries()) {
      const alias = aliasOf(index);
      if (otherErrorAliases.has(alias)) {
        continue;
      }
      const issueNode = responseData.data?.[alias]?.issue ?? null;
      if (!issueNode) {
        if (notFoundAliases.has(alias) || !errors.length) {
          lookups.push({
            kind: 'decided',
            reference,
            prUrls: [],
          });
        }
        continue;
      }
      if (issueNode.timelineItems.pageInfo.hasNextPage) {
        continue;
      }
      const timelinePrUrls = new Set<string>();
      for (const item of issueNode.timelineItems.nodes) {
        if (
          !this.isRelatedOpenPullRequestTimelineItem(item, reference.issueUrl)
        ) {
          continue;
        }
        const prUrl = item.source.url || '';
        if (!prUrl) continue;
        timelinePrUrls.add(prUrl);
      }
      const comments = issueNode.comments;
      const recordedPrUrls = comments
        ? await this.fetchRecordedPrUrls(
            reference,
            comments.nodes.flatMap((node) => (node?.body ? [node.body] : [])),
            comments.pageInfo.hasNextPage ? comments.pageInfo.endCursor : null,
          )
        : [];
      lookups.push({
        kind: 'recorded',
        reference,
        timelinePrUrls: Array.from(timelinePrUrls),
        recordedPrUrls,
      });
    }
    return lookups;
  };

  private fetchRecordedPrUrls = async (
    reference: {
      issueUrl: string;
      owner: string;
      repo: string;
      issueNumber: number;
    },
    commentBodies: string[],
    commentsAfter: string | null,
  ): Promise<string[]> => {
    let nextCursor = commentsAfter;
    while (nextCursor !== null) {
      const query = `
        query IssueRecordedPullRequestComments($owner: String!, $repo: String!, $issueNumber: Int!, $after: String) {
          repository(owner: $owner, name: $repo) {
            issue(number: $issueNumber) {
              comments(first: 100, after: $after) {
                pageInfo {
                  endCursor
                  hasNextPage
                }
                nodes {
                  body
                }
              }
            }
          }
        }
      `;
      const response = await this.fetchWithRateLimitRetry(() =>
        fetchGithubGraphql({
          ghToken: this.ghToken,
          query,
          variables: {
            owner: reference.owner,
            repo: reference.repo,
            issueNumber: reference.issueNumber,
            after: nextCursor,
          },
        }),
      );
      if (!response.ok) {
        throw new Error(
          `Failed to fetch issue comments from GitHub GraphQL API: HTTP ${response.status}`,
        );
      }
      const responseData: unknown = await response.json();
      if (!isIssueTimelineResponse(responseData)) {
        throw new Error(
          `Unexpected response shape when fetching issue comments: ${reference.issueUrl}`,
        );
      }
      const issue = responseData.data?.repository?.issue;
      if (!issue) return [];
      commentBodies.push(
        ...(issue.comments?.nodes ?? []).flatMap((node) =>
          node?.body ? [node.body] : [],
        ),
      );
      nextCursor = issue.comments?.pageInfo?.hasNextPage
        ? (issue.comments.pageInfo.endCursor ?? null)
        : null;
    }

    return pullRequestUrlsFromCommentBodies(commentBodies);
  };

  private resolveOpenRecordedPrUrls = async (
    recordedPrUrls: string[],
    statesByUrl: Map<string, SlimPullRequest | null>,
  ): Promise<string[]> => {
    const openPrUrls: string[] = [];
    const failedPrUrls: { prUrl: string; message: string }[] = [];
    for (const prUrl of recordedPrUrls) {
      let pullRequest: SlimPullRequest | null;
      if (statesByUrl.has(prUrl)) {
        pullRequest = statesByUrl.get(prUrl) ?? null;
        if (pullRequest === null) {
          console.info(
            `ApiV3CheerioRestIssueRepository: recorded pull request is not found, excluding it from open PR URLs. prUrl: ${prUrl}`,
          );
        }
      } else {
        const { owner, repo, issueNumber } = this.parseIssueUrl(prUrl);
        try {
          pullRequest = await this.fetchSlimPullRequest(
            owner,
            repo,
            issueNumber,
          );
        } catch (error) {
          failedPrUrls.push({
            prUrl,
            message: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
      }
      if (pullRequest?.state === 'OPEN') {
        openPrUrls.push(prUrl);
      }
    }
    if (failedPrUrls.length > 0) {
      throw new Error(
        `Failed to fetch status of ${failedPrUrls.length} recorded pull request(s): ${failedPrUrls.map(({ prUrl, message }) => `${prUrl} (${message})`).join('; ')}`,
      );
    }
    return openPrUrls;
  };

  getAllOpened = async (project: Project): Promise<Issue[]> => {
    const { issues } = await this.getAllIssues(project.id);
    return issues.filter((issue) => !issue.isClosed);
  };

  getStoryObjectMap = async (project: Project): Promise<StoryObjectMap> => {
    const { issues } = await this.getAllIssues(project.id);
    return buildStoryObjectMap({ project, issues });
  };

  getOpenPullRequest = async (
    prUrl: string,
  ): Promise<RelatedPullRequest | null> => {
    const parsedUrl = this.parseIssueUrl(prUrl);
    if (!parsedUrl.isPr) {
      return null;
    }
    const { owner, repo, issueNumber: prNumber } = parsedUrl;

    const slimPullRequest = await this.fetchSlimPullRequest(
      owner,
      repo,
      prNumber,
    );
    if (!slimPullRequest || slimPullRequest.state !== 'OPEN') {
      return null;
    }

    return this.buildRelatedPullRequestFromSlim(
      owner,
      repo,
      prNumber,
      slimPullRequest,
      true,
      false,
    );
  };

  private fetchRestPullRequestCiStatus = async (
    owner: string,
    repo: string,
    prNumber: number,
    prUrl: string,
  ): Promise<RestPullRequestCiStatusResponse | null> => {
    const maxAttempts = 3;
    const retryDelayMilliseconds = 1000;
    let lastPullRequest: RestPullRequestCiStatusResponse | null = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0) {
        await this.sleep(retryDelayMilliseconds);
      }
      const prStatusUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(prStatusUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(prStatusUrl) },
      );
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch pull request status for ${prUrl}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isRestPullRequestCiStatusResponse(body)) {
        throw new Error(
          `Unexpected response shape when fetching pull request status for ${prUrl}`,
        );
      }
      lastPullRequest = body;
      if (body.state !== 'open' || body.mergeable !== null) {
        return body;
      }
    }
    return lastPullRequest;
  };

  getOpenPullRequestCiStatus = async (
    prUrl: string,
  ): Promise<OpenPullRequestCiStatus | null> => {
    const parsedUrl = this.parseIssueUrl(prUrl);
    if (!parsedUrl.isPr) {
      return null;
    }
    const { owner, repo, issueNumber: prNumber } = parsedUrl;

    const pullRequest = await this.fetchRestPullRequestCiStatus(
      owner,
      repo,
      prNumber,
      prUrl,
    );
    if (!pullRequest || pullRequest.state !== 'open') {
      return null;
    }

    let requiredCheckNames: string[] = [];
    let branchRulesReadable = true;
    let requiredChecksUnreadable = false;
    try {
      const requiredCheckResult = await this.getRequiredCheckNames(
        owner,
        repo,
        pullRequest.base.ref,
        true,
      );
      requiredCheckNames = requiredCheckResult.names;
      requiredChecksUnreadable = requiredCheckResult.unreadable;
    } catch (error) {
      branchRulesReadable = false;
      console.warn(
        `ApiV3CheerioRestIssueRepository: CI gate read failed for ${prUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    let ciContexts: CiContextNode[] = [];
    let checkRunsReadable = true;
    let ciContextsUnreadable = false;
    try {
      const ciContextResult = await this.getCommitCiContexts(
        owner,
        repo,
        pullRequest.head.sha,
        true,
      );
      ciContexts = ciContextResult.contexts;
      ciContextsUnreadable = ciContextResult.unreadable;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      if (
        errorMessage.startsWith('Check runs are unreadable for ') ||
        errorMessage.includes('Failed to fetch combined status for ')
      ) {
        checkRunsReadable = false;
        console.warn(
          `ApiV3CheerioRestIssueRepository: CI gate read failed for ${prUrl}: ${errorMessage}`,
        );
      } else {
        throw error;
      }
    }
    const isCiAbsentFromRepository =
      branchRulesReadable &&
      checkRunsReadable &&
      (await this.isCiAbsentFromRepository(
        owner,
        repo,
        prNumber,
        pullRequest.base.ref,
        pullRequest.head.sha,
        requiredCheckNames,
        ciContexts,
        requiredChecksUnreadable || ciContextsUnreadable,
      ));
    const status = this.computePrStatus(
      pullRequest.html_url,
      pullRequest.head.ref,
      {
        isDraft: pullRequest.draft,
        mergeable: graphqlMergeableFromRestMergeable(pullRequest.mergeable),
        requiredCheckNames,
        ciContexts,
        reviewThreads: [],
        isCiAbsentFromRepository,
      },
    );
    return {
      url: status.url,
      branchName: pullRequest.head.ref,
      createdAt: pullRequest.created_at,
      isDraft: pullRequest.draft,
      isConflicted: status.isConflicted,
      mergeable: status.mergeable,
      isPassedAllCiJob: status.isPassedAllCiJob,
      isCiStateSuccess: status.isCiStateSuccess,
      isBranchOutOfDate: status.isBranchOutOfDate,
      missingRequiredCheckNames: status.missingRequiredCheckNames,
    };
  };

  // Resolves many pull requests with one GraphQL query per hundred instead of
  // one query per pull request. A URL this cannot settle is left out of the
  // returned map rather than mapped to null, so the caller falls back to
  // getOpenPullRequest for it and an unknown state is never mistaken for an
  // absent pull request.
  getOpenPullRequests = async (
    prUrls: string[],
  ): Promise<Map<string, RelatedPullRequest | null>> => {
    const resolved = new Map<string, RelatedPullRequest | null>();
    const parsedByUrl = new Map<
      string,
      { owner: string; repo: string; prNumber: number }
    >();
    for (const prUrl of Array.from(new Set(prUrls))) {
      const parsedUrl = this.parseIssueUrl(prUrl);
      if (!parsedUrl.isPr) {
        resolved.set(prUrl, null);
        continue;
      }
      parsedByUrl.set(prUrl, {
        owner: parsedUrl.owner,
        repo: parsedUrl.repo,
        prNumber: parsedUrl.issueNumber,
      });
    }

    const urlsToFetch = Array.from(parsedByUrl.keys());
    for (
      let start = 0;
      start < urlsToFetch.length;
      start += SLIM_PULL_REQUEST_BATCH_SIZE
    ) {
      const batchUrls = urlsToFetch.slice(
        start,
        start + SLIM_PULL_REQUEST_BATCH_SIZE,
      );
      let slimByUrl: Map<string, SlimPullRequest | null>;
      try {
        slimByUrl = await this.fetchSlimPullRequestsInOneQuery(
          batchUrls.map((prUrl) => ({
            prUrl,
            ...this.requireParsedPullRequest(parsedByUrl, prUrl),
          })),
        );
      } catch (error) {
        console.warn(
          `ApiV3CheerioRestIssueRepository: batched pull request status query failed, leaving ${batchUrls.length} pull request(s) to per-request resolution. error: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      for (const prUrl of batchUrls) {
        if (!slimByUrl.has(prUrl)) {
          continue;
        }
        const slimPullRequest = slimByUrl.get(prUrl) ?? null;
        if (!slimPullRequest || slimPullRequest.state !== 'OPEN') {
          resolved.set(prUrl, null);
          continue;
        }
        const parsed = this.requireParsedPullRequest(parsedByUrl, prUrl);
        try {
          resolved.set(
            prUrl,
            await this.buildRelatedPullRequestFromSlim(
              parsed.owner,
              parsed.repo,
              parsed.prNumber,
              slimPullRequest,
              true,
            ),
          );
        } catch (error) {
          console.warn(
            `ApiV3CheerioRestIssueRepository: building the pull request status failed, leaving it to per-request resolution. prUrl: ${prUrl} error: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return resolved;
  };

  private requireParsedPullRequest = (
    parsedByUrl: Map<string, { owner: string; repo: string; prNumber: number }>,
    prUrl: string,
  ): { owner: string; repo: string; prNumber: number } => {
    const parsed = parsedByUrl.get(prUrl);
    if (!parsed) {
      throw new Error(`Pull request URL was not parsed: ${prUrl}`);
    }
    return parsed;
  };

  // A pull request whose review threads do not fit the first page is omitted
  // from the returned map, so the caller resolves it through the paginating
  // single-pull-request path and the resolved-thread state stays complete.
  private fetchSlimPullRequestsInOneQuery = async (
    references: {
      prUrl: string;
      owner: string;
      repo: string;
      prNumber: number;
    }[],
    absentAliasUnresolved = false,
    pageReviewThreads = false,
  ): Promise<Map<string, SlimPullRequest | null>> => {
    const aliasOf = (index: number): string => `pullRequest${index}`;
    const variableDeclarations = references
      .map(
        (_, index) =>
          `$owner${index}: String!, $repo${index}: String!, $prNumber${index}: Int!`,
      )
      .join(', ');
    const selections = references
      .map(
        (
          _,
          index,
        ) => `  ${aliasOf(index)}: repository(owner: $owner${index}, name: $repo${index}) {
    pullRequest(number: $prNumber${index}) {
      url
      state
      isDraft
      headRefName
      baseRefName
      mergeable
      mergeStateStatus
      headRefOid
      reviewDecision
      reviewThreads(first: ${SLIM_PULL_REQUEST_REVIEW_THREADS_PAGE_SIZE}) {
        pageInfo {
          endCursor
          hasNextPage
        }
        nodes {
          isResolved
        }
      }
    }
  }`,
      )
      .join('\n');
    const query = `query PullRequestSlimStatusBatch(${variableDeclarations}) {\n${selections}\n}`;
    const variables: Record<string, string | number> = {};
    references.forEach((reference, index) => {
      variables[`owner${index}`] = reference.owner;
      variables[`repo${index}`] = reference.repo;
      variables[`prNumber${index}`] = reference.prNumber;
    });

    const response = await this.fetchWithRateLimitRetry(() =>
      fetchGithubGraphql({ ghToken: this.ghToken, query, variables }),
    );
    if (!response.ok) {
      throw new Error(
        `Failed to fetch pull requests from GitHub GraphQL API: HTTP ${response.status}`,
      );
    }
    const responseData: unknown = await response.json();
    if (!isSlimPullRequestBatchResponse(responseData)) {
      throw new Error('Unexpected response shape when fetching pull requests');
    }
    const errors = responseData.errors || [];
    const notFoundAliases = new Set(
      errors
        .filter((error) => error.type === 'NOT_FOUND')
        .map((error) => String(error.path?.[0] ?? '')),
    );
    const otherErrorAliases = new Set(
      errors
        .filter((error) => error.type !== 'NOT_FOUND')
        .map((error) => String(error.path?.[0] ?? '')),
    );
    if (!responseData.data) {
      throw new Error(`GraphQL errors: ${JSON.stringify(errors)}`);
    }
    const unattributedError = errors.some(
      (error) => error.type !== 'NOT_FOUND' && !error.path,
    );
    if (unattributedError) {
      throw new Error(`GraphQL errors: ${JSON.stringify(errors)}`);
    }

    const slimByUrl = new Map<string, SlimPullRequest | null>();
    references.forEach((reference, index) => {
      const alias = aliasOf(index);
      if (otherErrorAliases.has(alias)) {
        return;
      }
      if (absentAliasUnresolved && !(alias in (responseData.data ?? {}))) {
        return;
      }
      const node = responseData.data?.[alias]?.pullRequest ?? null;
      if (!node) {
        if (notFoundAliases.has(alias) || !errors.length) {
          slimByUrl.set(reference.prUrl, null);
        }
        return;
      }
      if (
        !pageReviewThreads &&
        node.reviewThreads?.pageInfo.hasNextPage === true
      ) {
        return;
      }
      const slimPullRequest: SlimPullRequest = {
        url: node.url,
        state: node.state,
        isDraft: node.isDraft,
        headRefName: node.headRefName,
        baseRefName: node.baseRefName,
        mergeable: node.mergeable,
        mergeStateStatus: node.mergeStateStatus,
        headRefOid: node.headRefOid,
        reviewDecision: node.reviewDecision,
        reviewThreads: (node.reviewThreads?.nodes || []).map((thread) => ({
          isResolved: thread.isResolved,
        })),
      };
      slimByUrl.set(reference.prUrl, slimPullRequest);
    });

    if (!pageReviewThreads) return slimByUrl;

    let pending = references.flatMap((reference, index) => {
      const slimPullRequest = slimByUrl.get(reference.prUrl);
      const pageInfo =
        responseData.data?.[aliasOf(index)]?.pullRequest?.reviewThreads
          ?.pageInfo;
      if (!slimPullRequest || !pageInfo?.hasNextPage || !pageInfo.endCursor) {
        return [];
      }
      return [{ reference, slimPullRequest, cursor: pageInfo.endCursor }];
    });

    while (pending.length > 0) {
      const nextPending: typeof pending = [];
      for (
        let start = 0;
        start < pending.length;
        start += SLIM_PULL_REQUEST_BATCH_SIZE
      ) {
        const chunk = pending.slice(
          start,
          start + SLIM_PULL_REQUEST_BATCH_SIZE,
        );
        const aliasOfReviewThreads = (index: number): string =>
          `pullRequest${index}`;
        const variableDeclarations = chunk
          .map(
            (_, index) =>
              `$owner${index}: String!, $repo${index}: String!, $prNumber${index}: Int!, $after${index}: String`,
          )
          .join(', ');
        const selections = chunk
          .map(
            (
              _,
              index,
            ) => `  ${aliasOfReviewThreads(index)}: repository(owner: $owner${index}, name: $repo${index}) {
    pullRequest(number: $prNumber${index}) {
      reviewThreads(first: ${SLIM_PULL_REQUEST_REVIEW_THREADS_PAGE_SIZE}, after: $after${index}) {
        pageInfo {
          endCursor
          hasNextPage
        }
        nodes {
          isResolved
        }
      }
    }
  }`,
          )
          .join('\n');
        const query = `query PullRequestReviewThreadsBatch(${variableDeclarations}) {\n${selections}\n}`;
        const variables: Record<string, string | number | null> = {};
        chunk.forEach(({ reference, cursor }, index) => {
          variables[`owner${index}`] = reference.owner;
          variables[`repo${index}`] = reference.repo;
          variables[`prNumber${index}`] = reference.prNumber;
          variables[`after${index}`] = cursor;
        });

        const response = await this.fetchWithRateLimitRetry(() =>
          fetchGithubGraphql({ ghToken: this.ghToken, query, variables }),
        );
        if (!response.ok) {
          throw new Error(
            `Failed to fetch pull request review threads from GitHub GraphQL API: HTTP ${response.status}`,
          );
        }
        const responseData: unknown = await response.json();
        if (
          !isSlimPullRequestReviewThreadsBatchResponse(responseData) ||
          !responseData.data ||
          responseData.errors?.length
        ) {
          throw new Error(
            `GraphQL errors: ${JSON.stringify(
              isSlimPullRequestReviewThreadsBatchResponse(responseData)
                ? responseData.errors || []
                : [],
            )}`,
          );
        }
        chunk.forEach(({ reference, slimPullRequest }, index) => {
          const page =
            responseData.data?.[aliasOfReviewThreads(index)]?.pullRequest
              ?.reviewThreads;
          if (!page)
            throw new Error(`Missing review threads for ${reference.prUrl}`);
          slimPullRequest.reviewThreads.push(
            ...page.nodes.map((thread) => ({
              isResolved: thread.isResolved,
            })),
          );
          if (page.pageInfo.hasNextPage && page.pageInfo.endCursor) {
            nextPending.push({
              reference,
              slimPullRequest,
              cursor: page.pageInfo.endCursor,
            });
          }
        });
      }
      pending = nextPending.filter(({ reference }) =>
        slimByUrl.has(reference.prUrl),
      );
    }
    return slimByUrl;
  };

  private fetchSlimPullRequestStatesByUrl = async (
    prUrls: string[],
  ): Promise<Map<string, SlimPullRequest | null>> => {
    const resolved = new Map<string, SlimPullRequest | null>();
    const references = Array.from(new Set(prUrls)).flatMap((prUrl) => {
      const parsed = this.parseIssueUrl(prUrl);
      if (!parsed.isPr) return [];
      return [
        {
          prUrl,
          owner: parsed.owner,
          repo: parsed.repo,
          prNumber: parsed.issueNumber,
        },
      ];
    });

    for (
      let start = 0;
      start < references.length;
      start += SLIM_PULL_REQUEST_BATCH_SIZE
    ) {
      const chunk = references.slice(
        start,
        start + SLIM_PULL_REQUEST_BATCH_SIZE,
      );
      try {
        const slimByUrl = await this.fetchSlimPullRequestsInOneQuery(
          chunk,
          true,
          true,
        );
        for (const [prUrl, slimPullRequest] of slimByUrl) {
          resolved.set(prUrl, slimPullRequest);
        }
      } catch (error) {
        console.info(
          `ApiV3CheerioRestIssueRepository: batched pull request status query failed, resolving ${chunk.length} pull request(s) per request. error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return resolved;
  };

  closePullRequest = async (prUrl: string): Promise<void> => {
    const { owner, repo, issueNumber: prNumber } = this.parseIssueUrl(prUrl);
    const closePrUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(closePrUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ state: 'closed' }),
        }),
      { method: 'PATCH', path: sanitizeRestPath(closePrUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(`Failed to close PR ${prUrl}`, response);
    }
  };

  closeIssueByUrl = async (
    issueUrl: string,
    stateReason: 'completed' | 'not_planned',
  ): Promise<void> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issueUrl);
    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    const closeIssueUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/issues/${issueNumber}`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(closeIssueUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ state: 'closed', state_reason: stateReason }),
        }),
      { method: 'PATCH', path: sanitizeRestPath(closeIssueUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to close issue ${issueUrl}`,
        response,
      );
    }
  };

  reopenIssueByUrl = async (issueUrl: string): Promise<void> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issueUrl);
    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    const reopenIssueUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/issues/${issueNumber}`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(reopenIssueUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ state: 'open' }),
        }),
      { method: 'PATCH', path: sanitizeRestPath(reopenIssueUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to reopen issue ${issueUrl}`,
        response,
      );
    }
  };

  getIssueBodyEditHistory = async (issueUrl: string): Promise<string[]> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issueUrl);
    const query = `
      query IssueBodyEditHistory($owner: String!, $repo: String!, $issueNumber: Int!, $after: String) {
        repository(owner: $owner, name: $repo) {
          issue(number: $issueNumber) {
            userContentEdits(first: 100, after: $after) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                diff
              }
            }
          }
        }
      }
    `;
    const bodies: string[] = [];
    let after: string | null = null;
    let hasNextPage = true;
    while (hasNextPage) {
      const response = await this.fetchWithRateLimitRetry(() =>
        fetchGithubGraphql({
          ghToken: this.ghToken,
          query,
          variables: { owner, repo, issueNumber, after },
        }),
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch body edit history of issue ${issueUrl} from GitHub GraphQL API`,
          response,
        );
      }
      const responseBody: unknown = await response.json();
      const graphqlErrors = listGraphqlResponseErrors(responseBody);
      if (graphqlErrors.length > 0) {
        throw new Error(
          `GitHub GraphQL API returned errors for the body edit history of issue ${issueUrl}: ${JSON.stringify(graphqlErrors)}`,
        );
      }
      if (!isIssueUserContentEditsResponse(responseBody)) {
        throw new Error(
          `GitHub GraphQL API returned no body edit history for issue ${issueUrl}`,
        );
      }
      const { pageInfo, nodes } =
        responseBody.data.repository.issue.userContentEdits;
      for (const node of nodes) {
        bodies.push(node.diff ?? '');
      }
      if (pageInfo.hasNextPage && pageInfo.endCursor === null) {
        throw new Error(
          `GitHub GraphQL API returned a next page without a cursor for the body edit history of issue ${issueUrl}`,
        );
      }
      hasNextPage = pageInfo.hasNextPage;
      after = pageInfo.endCursor;
    }
    return bodies;
  };

  getLatestReopenedEventAt = async (issue: Issue): Promise<Date | null> => {
    const issueEventListingScan =
      await this.scanIssueEventListingForLatestReopenedEventAt(issue);
    if (issueEventListingScan.listingOutcome === 'listedEveryEvent') {
      return issueEventListingScan.latestReopenedEventAt;
    }
    const latestReopenedTimelineItemListing =
      await this.fetchLatestReopenedTimelineItemListing(issue);
    if (
      latestReopenedTimelineItemListing.listingOutcome ===
      'listedEveryReopenedTimelineItem'
    ) {
      return latestReopenedTimelineItemListing.latestReopenedTimelineItemCreatedAt;
    }
    return this.scanRepositoryIssueEventFeedForLatestReopenedEventAt(
      issue,
      latestReopenedTimelineItemListing.lastListedReopenedTimelineItemCreatedAt,
    );
  };

  private scanIssueEventListingForLatestReopenedEventAt = async (
    issue: Issue,
  ): Promise<IssueEventListingReopenedEventScan> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issue.url);
    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    let page = 1;
    let hasNextPage = true;
    let listedEventCount = 0;
    let latestReopenedEventAt: Date | null = null;
    while (hasNextPage) {
      const eventsUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/issues/${issueNumber}/events?per_page=${ISSUE_EVENTS_PAGE_SIZE}&page=${page}`;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(eventsUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(eventsUrl) },
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch events for issue ${issue.url}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isIssueEventsResponse(body)) {
        throw new Error(
          `Unexpected response shape when fetching events for issue ${issue.url}`,
        );
      }
      listedEventCount += body.length;
      for (const eventItem of body) {
        if (eventItem.event !== 'reopened') continue;
        const reopenedAt = new Date(eventItem.created_at);
        if (
          latestReopenedEventAt === null ||
          reopenedAt > latestReopenedEventAt
        ) {
          latestReopenedEventAt = reopenedAt;
        }
      }
      const linkHeader = response.headers.get('Link') ?? '';
      hasNextPage = linkHeader.includes('rel="next"');
      page++;
    }
    if (
      listedEventCount >=
      ISSUE_EVENT_COUNT_AT_WHICH_GITHUB_STOPS_LISTING_ISSUE_EVENTS
    ) {
      return { listingOutcome: 'stoppedAtGitHubIssueEventListingLimit' };
    }
    return { listingOutcome: 'listedEveryEvent', latestReopenedEventAt };
  };

  private fetchLatestReopenedTimelineItemListing = async (
    issue: Issue,
  ): Promise<IssueLatestReopenedTimelineItemListing> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issue.url);
    const query = `
      query IssueLatestReopenedTimelineItem($owner: String!, $repo: String!, $issueNumber: Int!) {
        repository(owner: $owner, name: $repo) {
          issue(number: $issueNumber) {
            timelineItems(last: 1, itemTypes: [REOPENED_EVENT]) {
              totalCount
              nodes {
                ... on ReopenedEvent {
                  createdAt
                }
              }
            }
          }
        }
      }
    `;
    const variables = { owner, repo, issueNumber };
    const response = await fetchGithubGraphql({
      ghToken: this.ghToken,
      query,
      variables,
    });
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to fetch the latest reopened timeline item of issue ${issue.url} from GitHub GraphQL API`,
        response,
      );
    }
    const responseBody: unknown = await response.json();
    const graphqlErrors = listGraphqlResponseErrors(responseBody);
    if (graphqlErrors.length > 0) {
      throw new Error(
        `GitHub GraphQL API returned errors for the latest reopened timeline item of issue ${issue.url}: ${JSON.stringify(graphqlErrors)}`,
      );
    }
    if (!isIssueLatestReopenedTimelineItemResponse(responseBody)) {
      throw new Error(
        `GitHub GraphQL API returned no reopened timeline items with a totalCount for issue ${issue.url}`,
      );
    }
    const {
      totalCount: reopenedTimelineItemTotalCount,
      nodes: reopenedTimelineItems,
    } = responseBody.data.repository.issue.timelineItems;
    const lastListedReopenedTimelineItemCreatedAt =
      reopenedTimelineItems.length === 0
        ? null
        : new Date(
            reopenedTimelineItems[reopenedTimelineItems.length - 1].createdAt,
          );
    if (
      reopenedTimelineItemTotalCount <
      REOPENED_TIMELINE_ITEM_COUNT_AT_WHICH_GITHUB_STOPS_LISTING_REOPENED_TIMELINE_ITEMS
    ) {
      return {
        listingOutcome: 'listedEveryReopenedTimelineItem',
        latestReopenedTimelineItemCreatedAt:
          lastListedReopenedTimelineItemCreatedAt,
      };
    }
    if (lastListedReopenedTimelineItemCreatedAt === null) {
      throw new Error(
        `GitHub GraphQL API reported ${reopenedTimelineItemTotalCount} reopened timeline items but listed none for issue ${issue.url}`,
      );
    }
    return {
      listingOutcome: 'stoppedAtGitHubReopenedTimelineItemListingLimit',
      lastListedReopenedTimelineItemCreatedAt,
    };
  };

  private scanRepositoryIssueEventFeedForLatestReopenedEventAt = async (
    issue: Issue,
    lastListedReopenedTimelineItemCreatedAt: Date,
  ): Promise<Date> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issue.url);
    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    let page = 1;
    let hasNextPage = true;
    while (hasNextPage) {
      const repositoryIssueEventFeedUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/issues/events?per_page=${ISSUE_EVENTS_PAGE_SIZE}&page=${page}`;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(repositoryIssueEventFeedUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(repositoryIssueEventFeedUrl) },
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch page ${page} of the repository issue event feed of ${owner}/${repo} for issue ${issue.url}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isRepositoryIssueEventFeedResponse(body)) {
        throw new Error(
          `Unexpected response shape when fetching page ${page} of the repository issue event feed of ${owner}/${repo} for issue ${issue.url}`,
        );
      }
      for (const feedEvent of body) {
        const feedEventCreatedAt = new Date(feedEvent.created_at);
        if (feedEventCreatedAt < lastListedReopenedTimelineItemCreatedAt) {
          return lastListedReopenedTimelineItemCreatedAt;
        }
        if (
          feedEvent.event === 'reopened' &&
          feedEvent.issue.number === issueNumber
        ) {
          return feedEventCreatedAt;
        }
      }
      const linkHeader = response.headers.get('Link') ?? '';
      hasNextPage = linkHeader.includes('rel="next"');
      page++;
    }
    throw new Error(
      `The repository issue event feed of ${owner}/${repo} ended before listing a reopened event of issue ${issue.url} or an event earlier than its last listed reopened timeline item created at ${lastListedReopenedTimelineItemCreatedAt.toISOString()}`,
    );
  };

  getPullRequestChangedFilePaths = async (prUrl: string): Promise<string[]> => {
    const { owner, repo, issueNumber: prNumber } = this.parseIssueUrl(prUrl);
    const perPage = 100;
    const collectedPaths: string[] = [];
    let page = 1;
    let hasMore = true;
    while (hasMore) {
      const prFilesUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?per_page=${perPage}&page=${page}`;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(prFilesUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(prFilesUrl) },
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch changed files for PR ${prUrl}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isPullRequestFilesResponse(body)) {
        throw new Error(
          `Unexpected response shape when fetching changed files for PR ${prUrl}`,
        );
      }
      for (const file of body) {
        collectedPaths.push(file.filename);
      }
      if (body.length < perPage) {
        hasMore = false;
      } else {
        page += 1;
      }
    }
    return collectedPaths;
  };

  private authenticatedUserLoginRequest: Promise<string> | null = null;

  getAuthenticatedUserLogin = async (): Promise<string> => {
    const authenticatedUserLoginRequest =
      this.authenticatedUserLoginRequest ?? this.fetchAuthenticatedUserLogin();
    this.authenticatedUserLoginRequest = authenticatedUserLoginRequest;
    try {
      return await authenticatedUserLoginRequest;
    } catch (error) {
      if (
        this.authenticatedUserLoginRequest === authenticatedUserLoginRequest
      ) {
        this.authenticatedUserLoginRequest = null;
      }
      throw error;
    }
  };

  private fetchAuthenticatedUserLogin = async (): Promise<string> => {
    const response = await this.fetchWithRateLimitRetry(
      () =>
        fetch('https://api.github.com/user', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: '/user' },
    );
    if (!response.ok) {
      await this.throwGitHubError(
        'Failed to fetch authenticated user',
        response,
      );
    }
    const body: unknown = await response.json();
    if (!isAuthenticatedUserResponse(body)) {
      throw new Error(
        'Unexpected response shape when fetching authenticated user',
      );
    }
    return body.login;
  };

  approvePullRequest = async (
    prUrl: string,
    ownerSeenHeadSha?: string | null,
    reviewBody?: string | null,
  ): Promise<void> => {
    const { owner, repo, issueNumber: prNumber } = this.parseIssueUrl(prUrl);
    const approveUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/reviews`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(approveUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/vnd.github+json',
          },
          body: JSON.stringify({
            event: 'APPROVE',
            ...(reviewBody == null ? {} : { body: reviewBody }),
            ...(ownerSeenHeadSha === undefined || ownerSeenHeadSha === null
              ? {}
              : { commit_id: ownerSeenHeadSha }),
          }),
        }),
      { method: 'POST', path: sanitizeRestPath(approveUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(`Failed to approve PR ${prUrl}`, response);
    }
  };

  mergePullRequest = async (
    prUrl: string,
    ownerSeenHeadSha?: string | null,
  ): Promise<void> => {
    const { owner, repo, issueNumber: prNumber } = this.parseIssueUrl(prUrl);
    const mergeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/merge`;
    const headers = {
      Authorization: `Bearer ${this.ghToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/vnd.github+json',
    };
    const mergeWith = (mergeMethod?: 'squash' | 'rebase') =>
      this.fetchWithRateLimitRetryForWrite(
        () =>
          fetch(mergeUrl, {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              ...(ownerSeenHeadSha === undefined || ownerSeenHeadSha === null
                ? {}
                : { sha: ownerSeenHeadSha }),
              ...(mergeMethod === undefined
                ? {}
                : { merge_method: mergeMethod }),
            }),
          }),
        { method: 'PUT', path: sanitizeRestPath(mergeUrl) },
      );
    const response = await mergeWith();
    if (response.ok) {
      return;
    }
    if (response.status === 405) {
      const fallbackMethod = await this.resolveAllowedMergeMethod(owner, repo);
      if (fallbackMethod !== null) {
        const retryResponse = await mergeWith(fallbackMethod);
        if (retryResponse.ok) {
          return;
        }
        await this.throwGitHubError(
          `Failed to merge PR ${prUrl}`,
          retryResponse,
        );
      }
    }
    await this.throwGitHubError(`Failed to merge PR ${prUrl}`, response);
  };

  private resolveAllowedMergeMethod = async (
    owner: string,
    repo: string,
  ): Promise<'squash' | 'rebase' | null> => {
    const repoUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const response = await this.fetchWithRateLimitRetry(
      () =>
        fetch(repoUrl, {
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(repoUrl) },
    );
    if (!response.ok) {
      return null;
    }
    const data: unknown = await response.json();
    if (!isRepoMergeSettings(data)) {
      return null;
    }
    if (data.allow_squash_merge === true) {
      return 'squash';
    }
    if (data.allow_rebase_merge === true) {
      return 'rebase';
    }
    return null;
  };

  requestChangesWithInlineComment = async (
    prUrl: string,
    changedFilePath: string | null,
    commentBody: string,
    inlineCommentLocation: PullRequestReviewInlineLocation | null = null,
  ): Promise<void> => {
    const { owner, repo, issueNumber: prNumber } = this.parseIssueUrl(prUrl);
    if (changedFilePath === null) {
      await this.createCommentByUrl(prUrl, commentBody);
      return;
    }
    const inlineComment =
      inlineCommentLocation === null
        ? { path: changedFilePath, position: 1, body: commentBody }
        : {
            path: changedFilePath,
            line: inlineCommentLocation.line,
            side: inlineCommentLocation.side,
            body: commentBody,
          };
    const reviewBody: Record<string, unknown> = {
      event: 'REQUEST_CHANGES',
      body: commentBody,
      comments: [inlineComment],
    };
    const reviewUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/reviews`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(reviewUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/vnd.github+json',
          },
          body: JSON.stringify(reviewBody),
        }),
      { method: 'POST', path: sanitizeRestPath(reviewUrl) },
    );
    if (!response.ok) {
      const probeReason = await this.formatGitHubErrorWithStatus(
        response.clone(),
      );
      if (
        response.status === 422 &&
        probeReason.includes(SELF_AUTHORED_REVIEW_REFUSAL)
      ) {
        await this.recordRequestedChangesWithoutReview(
          prUrl,
          changedFilePath,
          commentBody,
          inlineCommentLocation,
        );
        return;
      }
      await this.throwGitHubError(
        `Failed to request changes on PR ${prUrl}`,
        response,
      );
    }
  };

  private recordRequestedChangesWithoutReview = async (
    prUrl: string,
    changedFilePath: string,
    commentBody: string,
    inlineCommentLocation: PullRequestReviewInlineLocation | null,
  ): Promise<void> => {
    if (inlineCommentLocation === null) {
      await this.createCommentByUrl(prUrl, commentBody);
      return;
    }
    await this.createPullRequestReviewComment(
      prUrl,
      changedFilePath,
      inlineCommentLocation.line,
      inlineCommentLocation.side,
      commentBody,
    );
  };

  private fetchPullRequestHeadSha = async (
    owner: string,
    repo: string,
    prNumber: number,
    prUrl: string,
  ): Promise<string> => {
    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    const headShaUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/pulls/${prNumber}`;
    const response = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(headShaUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(headShaUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to fetch head commit for PR ${prUrl}`,
        response,
      );
    }
    const body: unknown = await response.json();
    if (
      !isRecord(body) ||
      !isRecord(body.head) ||
      typeof body.head.sha !== 'string'
    ) {
      throw new Error(
        `Unexpected response shape when fetching head commit for PR ${prUrl}`,
      );
    }
    return body.head.sha;
  };

  listPullRequestReviewComments = async (
    pullRequestUrl: string,
  ): Promise<
    Array<{
      path: string;
      line: number;
      side: PullRequestReviewCommentSide;
      body: string;
      createdAt: Date;
    }>
  > => {
    const {
      owner,
      repo,
      issueNumber: prNumber,
    } = this.parseIssueUrl(pullRequestUrl);
    const commentsUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/comments?per_page=100`;
    const response = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(commentsUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(commentsUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to fetch review comments for ${pullRequestUrl}`,
        response,
      );
    }
    const body: unknown = await response.json();
    if (!Array.isArray(body)) {
      throw new Error(
        `Unexpected review comments response for ${pullRequestUrl}`,
      );
    }
    return body.flatMap((entry) => {
      if (!isPullRequestReviewCommentResponseItem(entry)) return [];
      return [
        {
          path: entry.path,
          line: entry.line,
          side: entry.side,
          body: entry.body,
          createdAt: new Date(entry.created_at),
        },
      ];
    });
  };

  createPullRequestReviewComment = async (
    prUrl: string,
    path: string,
    line: number,
    side: PullRequestReviewCommentSide,
    commentBody: string,
  ): Promise<void> => {
    const { owner, repo, issueNumber: prNumber } = this.parseIssueUrl(prUrl);
    const commitId = await this.fetchPullRequestHeadSha(
      owner,
      repo,
      prNumber,
      prUrl,
    );
    const ownerSegment = encodeURIComponent(owner);
    const repoSegment = encodeURIComponent(repo);
    const reviewCommentUrl = `https://api.github.com/repos/${ownerSegment}/${repoSegment}/pulls/${prNumber}/comments`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(reviewCommentUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/vnd.github+json',
          },
          body: JSON.stringify({
            body: commentBody,
            commit_id: commitId,
            path,
            line,
            side,
          }),
        }),
      { method: 'POST', path: sanitizeRestPath(reviewCommentUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to create review comment on PR ${prUrl}`,
        response,
      );
    }
  };

  private readGitHubErrorReason = async (
    response: Response,
  ): Promise<string | null> => {
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      return null;
    }
    if (!isRecord(parsed) || typeof parsed.message !== 'string') {
      return null;
    }
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const details = parsed.errors
        .map((error) => {
          if (typeof error === 'string') {
            return error;
          }
          if (isRecord(error) && typeof error.message === 'string') {
            return error.message;
          }
          return '';
        })
        .filter((detail) => detail.length > 0)
        .join('; ');
      if (details.length > 0) {
        return `${parsed.message}: ${details}`;
      }
    }
    return parsed.message;
  };

  private formatGitHubErrorWithStatus = async (
    response: Response,
  ): Promise<string> => {
    const status = `HTTP ${response.status}`;
    const bodyText = await response.clone().text();
    const reason = await this.readGitHubErrorReason(response);
    if (hasRateLimitSignals(response.status, response.headers, bodyText)) {
      const resetIso = computeRateLimitResetIso(response.headers);
      const resetSuffix = resetIso === null ? '' : ` (resets at ${resetIso})`;
      return `${status} GitHub rate limit exceeded, please retry shortly${resetSuffix}`;
    }
    if (response.status === 403) {
      const permissionSuffix = reason === null ? '' : ` ${reason}`;
      return `${status} permission denied, the token cannot perform this operation${permissionSuffix}`;
    }
    if (reason === null) {
      return status;
    }
    return `${status} ${reason}`;
  };

  updateBranch = async (prUrl: string): Promise<boolean> => {
    const { owner, repo, issueNumber: prNumber } = this.parseIssueUrl(prUrl);
    const updateBranchUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/update-branch`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(updateBranchUrl, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'PUT', path: sanitizeRestPath(updateBranchUrl) },
    );
    if (response.ok) {
      return true;
    }
    if (response.status === 422) {
      return false;
    }
    if (response.status >= 500) {
      const reason = await this.formatGitHubErrorWithStatus(response);
      console.warn(
        `ApiV3CheerioRestIssueRepository: transient error updating branch for PR ${prUrl}, treating as not updated. reason: ${reason}`,
      );
      return false;
    }
    const neverResolves = await this.throwGitHubError(
      `Failed to update branch for PR ${prUrl}`,
      response,
    );
    return neverResolves;
  };

  deletePullRequestBranch = async (
    prUrl: string,
    branchName: string,
  ): Promise<void> => {
    const { owner, repo } = this.parseIssueUrl(prUrl);
    const deleteBranchUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branchName)}`;
    const response = await this.fetchWithRateLimitRetryForWrite(
      () =>
        fetch(deleteBranchUrl, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${this.ghToken}`,
          },
        }),
      { method: 'DELETE', path: sanitizeRestPath(deleteBranchUrl) },
    );
    if (!response.ok && response.status !== 422) {
      await this.throwGitHubError(
        `Failed to delete branch ${branchName} for PR ${prUrl}`,
        response,
      );
    }
  };

  createCommentByUrl = async (
    issueOrPrUrl: string,
    commentBody: string,
  ): Promise<IssueComment> => {
    const createdComment = await this.restIssueRepository.createComment(
      issueOrPrUrl,
      commentBody,
    );
    await this.markStoredIssueCommentListForRevalidation(issueOrPrUrl);
    return createdComment;
  };

  private fetchIssueBodyResponse = (url: string): Promise<Response> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(url);
    const issueBodyUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`;
    return fetchConditionallyCachedIssueRead(issueBodyUrl, (headers) =>
      this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(issueBodyUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
              ...headers,
            },
          }),
        { method: 'GET', path: sanitizeRestPath(issueBodyUrl) },
      ),
    );
  };
  private parseIssueBodyResponse = async (
    url: string,
    response: Response,
  ): Promise<string> => {
    const body: unknown = await response.json();
    if (!isIssueOrPullRequestBodyResponse(body)) {
      throw new Error(
        `Unexpected response shape when fetching body for ${url}`,
      );
    }
    return body.body ?? '';
  };

  getIssueOrPullRequestBody = async (url: string): Promise<string> => {
    const response = await this.fetchIssueBodyResponse(url);
    if (!response.ok)
      await this.throwGitHubError(`Failed to fetch body for ${url}`, response);
    return this.parseIssueBodyResponse(url, response);
  };

  getIssueBodyByUrl = async (url: string): Promise<string | null> => {
    const response = await this.fetchIssueBodyResponse(url);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      await this.throwGitHubError(`Failed to fetch body for ${url}`, response);
    }
    return this.parseIssueBodyResponse(url, response);
  };

  getIssueOrPullRequestComments = async (
    url: string,
    options?: { issueUpdatedAt?: Date },
  ): Promise<IssueComment[]> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(url);
    const storedIssueCommentListKey = buildStoredIssueCommentListKey(
      owner,
      repo,
      issueNumber,
    );
    const issueUpdatedAt = options?.issueUpdatedAt?.toISOString() ?? null;
    const storedValue: unknown =
      await this.localStorageCacheRepository.getSingle(
        storedIssueCommentListKey,
      );
    const storedIssueCommentList = isStoredIssueCommentList(storedValue)
      ? storedValue
      : null;
    const revalidationRevisionAtReadStart =
      readStoredIssueCommentListRevalidationRevision(storedValue);
    const reusableStoredComments =
      findStoredIssueCommentsReusableForIssueUpdatedAt(
        storedIssueCommentList,
        issueUpdatedAt,
      );
    if (reusableStoredComments !== null) {
      return reusableStoredComments;
    }
    const fetchedPages = await collectIssueCommentPagesReusingStoredPages(
      storedIssueCommentList,
      async (pageNumber, storedPage) => {
        const commentsUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments?per_page=${ISSUE_COMMENTS_PER_PAGE}&page=${pageNumber}`;
        const response = await this.fetchReadWithRateLimitRetry(
          (token) =>
            fetch(commentsUrl, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
                ...(storedPage?.etag
                  ? { 'If-None-Match': storedPage.etag }
                  : {}),
              },
            }),
          { method: 'GET', path: sanitizeRestPath(commentsUrl) },
        );
        return response.status === 304 && storedPage !== null
          ? storedPage
          : this.parseIssueCommentsPageResponse(url, response);
      },
    );
    await this.localStorageCacheRepository.withLock(
      storedIssueCommentListKey,
      async () => {
        const currentRevalidationRevision =
          readStoredIssueCommentListRevalidationRevision(
            await this.localStorageCacheRepository.getSingle(
              storedIssueCommentListKey,
            ),
          );
        await this.localStorageCacheRepository.setSingle(
          storedIssueCommentListKey,
          {
            issueUpdatedAt:
              currentRevalidationRevision === revalidationRevisionAtReadStart
                ? issueUpdatedAt
                : null,
            pages: fetchedPages,
            revalidationRevision: currentRevalidationRevision,
          },
        );
      },
    );
    return convertStoredIssueCommentPagesToIssueComments(fetchedPages);
  };

  getIssueOrPullRequestCrossReferences = async (
    url: string,
  ): Promise<IssueCrossReference[]> => {
    const { owner, repo, issueNumber, isPr } = this.parseIssueUrl(url);
    const references: IssueCrossReference[] = [];
    let after: string | null = null;
    let hasNextPage = true;
    while (hasNextPage) {
      const response = await this.fetchWithRateLimitRetry(() =>
        fetchGithubGraphql({
          ghToken: this.ghToken,
          query: buildIssueCrossReferencesQuery(isPr ? 'pullRequest' : 'issue'),
          variables: { owner, repo, issueNumber, after },
        }),
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch cross references for ${url}`,
          response,
        );
      }
      const responseData: unknown = await response.json();
      if (!isIssueCrossReferencesResponse(responseData)) {
        throw new Error(
          `Unexpected response shape when fetching cross references: ${url}`,
        );
      }
      if (responseData.errors !== undefined && responseData.errors.length > 0) {
        throw new Error(
          `GitHub GraphQL returned errors when fetching cross references for ${url}: ${JSON.stringify(responseData.errors)}`,
        );
      }
      const container = isPr
        ? responseData.data?.repository?.pullRequest
        : responseData.data?.repository?.issue;
      const timeline = container?.timelineItems;
      for (const node of timeline?.nodes ?? []) {
        const reference = toIssueCrossReference(node);
        if (reference !== null) {
          references.push(reference);
        } else if (isCrossReferenceToIssueOrPullRequest(node)) {
          console.warn(
            `ApiV3CheerioRestIssueRepository: skipping a cross reference with an unexpected shape returned by GitHub GraphQL API. issueUrl: ${url}`,
          );
        }
      }
      hasNextPage = timeline?.pageInfo?.hasNextPage ?? false;
      after = timeline?.pageInfo?.endCursor ?? null;
    }
    return references;
  };

  private parseIssueCommentsPageResponse = async (
    url: string,
    response: Response,
  ): Promise<StoredIssueCommentPage> => {
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to fetch comments for ${url}`,
        response,
      );
    }
    const body: unknown = await response.json();
    if (!isIssueCommentsResponse(body)) {
      throw new Error(
        `Unexpected response shape when fetching comments for ${url}`,
      );
    }
    return convertIssueCommentResponseItemsToStoredIssueCommentPage(
      response.headers.get('ETag'),
      body,
    );
  };

  getPullRequestDetail = async (
    prUrl: string,
  ): Promise<PullRequestDetail | null> => {
    const {
      owner,
      repo,
      issueNumber: prNumber,
      isPr,
    } = this.parseIssueUrl(prUrl);
    if (!isPr) {
      return null;
    }
    const prDetailUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`;
    const detailResponse = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(prDetailUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(prDetailUrl) },
    );
    if (!detailResponse.ok) {
      await this.throwGitHubError(
        `Failed to fetch detail for PR ${prUrl}`,
        detailResponse,
      );
    }
    const detailBody: unknown = await detailResponse.json();
    if (!isPullRequestDetailResponse(detailBody)) {
      throw new Error(
        `Unexpected response shape when fetching detail for PR ${prUrl}`,
      );
    }
    const files = await this.fetchPullRequestFiles(
      owner,
      repo,
      prNumber,
      prUrl,
    );
    return {
      title: detailBody.title,
      state: detailBody.state,
      merged: detailBody.merged,
      isDraft: detailBody.draft,
      additions: detailBody.additions,
      deletions: detailBody.deletions,
      changedFiles: detailBody.changed_files,
      headRefName: detailBody.head.ref,
      baseRefName: detailBody.base.ref,
      headSha: detailBody.head.sha,
      author: detailBody.user?.login ?? '',
      files,
    };
  };

  private fetchPullRequestFiles = async (
    owner: string,
    repo: string,
    prNumber: number,
    prUrl: string,
  ): Promise<PullRequestFile[]> => {
    const perPage = 100;
    const collectedFiles: PullRequestFile[] = [];
    let page = 1;
    let hasMore = true;
    while (hasMore) {
      const prDetailFilesUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?per_page=${perPage}&page=${page}`;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(prDetailFilesUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(prDetailFilesUrl) },
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch files for PR ${prUrl}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isPullRequestDetailFilesResponse(body)) {
        throw new Error(
          `Unexpected response shape when fetching files for PR ${prUrl}`,
        );
      }
      for (const file of body) {
        collectedFiles.push({
          filename: file.filename,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          patch: file.patch ?? null,
          rawUrl:
            file.raw_url === undefined
              ? null
              : normalizeGitHubRawUrl(file.raw_url),
        });
      }
      if (body.length < perPage) {
        hasMore = false;
      } else {
        page += 1;
      }
    }
    return collectedFiles;
  };

  getPullRequestCommits = async (
    prUrl: string,
  ): Promise<PullRequestCommit[]> => {
    const {
      owner,
      repo,
      issueNumber: prNumber,
      isPr,
    } = this.parseIssueUrl(prUrl);
    if (!isPr) {
      return [];
    }
    const perPage = 100;
    const collectedCommits: PullRequestCommit[] = [];
    let page = 1;
    let hasMore = true;
    while (hasMore) {
      const prCommitsUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/commits?per_page=${perPage}&page=${page}`;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(prCommitsUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(prCommitsUrl) },
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch commits for PR ${prUrl}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isPullRequestCommitsResponse(body)) {
        throw new Error(
          `Unexpected response shape when fetching commits for PR ${prUrl}`,
        );
      }
      for (const commit of body) {
        collectedCommits.push({
          sha: commit.sha,
          message: commit.commit.message,
          author: commit.commit.author?.name ?? '',
          authoredAt: new Date(commit.commit.author?.date ?? 0),
        });
      }
      if (body.length < perPage) {
        hasMore = false;
      } else {
        page += 1;
      }
    }
    return collectedCommits;
  };

  getIssueOrPullRequestState = async (
    url: string,
  ): Promise<{
    state: string;
    merged: boolean;
    isPullRequest: boolean;
    title: string;
    stateReason: string;
  }> => {
    const { owner, repo, issueNumber, isPr } = this.parseIssueUrl(url);
    if (isPr) {
      const prStateUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${issueNumber}`;
      const response = await fetchConditionallyCachedIssueRead(
        prStateUrl,
        (headers) =>
          this.fetchReadWithRateLimitRetry(
            (token) =>
              fetch(prStateUrl, {
                method: 'GET',
                headers: {
                  Authorization: `Bearer ${token}`,
                  Accept: 'application/vnd.github+json',
                  ...headers,
                },
              }),
            { method: 'GET', path: sanitizeRestPath(prStateUrl) },
          ),
      );
      if (!response.ok) {
        if (response.status === 404) {
          throw new GitHubConfirmedNotFoundError(url);
        }
        await this.throwGitHubError(
          `Failed to fetch state for ${url}`,
          response,
        );
      }
      if (!response.ok) {
        if (response.status === 404) {
          throw new GitHubConfirmedNotFoundError(url);
        }
        await this.throwGitHubError(
          `Failed to fetch state for ${url}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isPullRequestDetailResponse(body))
        throw new Error(
          `Unexpected response shape when fetching state for ${url}`,
        );
      return {
        state: body.state,
        merged: body.merged,
        isPullRequest: true,
        title: body.title,
        stateReason: '',
      };
    }
    const issueStateUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`;
    const response = await fetchConditionallyCachedIssueRead(
      issueStateUrl,
      (headers) =>
        this.fetchReadWithRateLimitRetry(
          (token) =>
            fetch(issueStateUrl, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
                ...headers,
              },
            }),
          { method: 'GET', path: sanitizeRestPath(issueStateUrl) },
        ),
    );
    if (!response.ok) {
      if (response.status === 404) {
        throw new GitHubConfirmedNotFoundError(url);
      }
      await this.throwGitHubError(`Failed to fetch state for ${url}`, response);
    }
    const body: unknown = await response.json();
    if (!isIssueOrPullRequestStateResponse(body))
      throw new Error(
        `Unexpected response shape when fetching state for ${url}`,
      );
    return {
      state: body.state,
      merged: false,
      isPullRequest: false,
      title: body.title,
      stateReason: body.state_reason ?? '',
    };
  };

  getPullRequestSummary = async (
    prUrl: string,
  ): Promise<{
    title: string;
    body: string;
    additions: number;
    deletions: number;
    changedFiles: number;
  } | null> => {
    const {
      owner,
      repo,
      issueNumber: prNumber,
      isPr,
    } = this.parseIssueUrl(prUrl);
    if (!isPr) {
      return null;
    }
    const prSummaryUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`;
    const response = await this.fetchReadWithRateLimitRetry(
      (token) =>
        fetch(prSummaryUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        }),
      { method: 'GET', path: sanitizeRestPath(prSummaryUrl) },
    );
    if (!response.ok) {
      await this.throwGitHubError(
        `Failed to fetch summary for PR ${prUrl}`,
        response,
      );
    }
    const body: unknown = await response.json();
    if (!isPullRequestDetailResponse(body)) {
      throw new Error(
        `Unexpected response shape when fetching summary for PR ${prUrl}`,
      );
    }
    return {
      title: body.title,
      body: body.body ?? '',
      additions: body.additions,
      deletions: body.deletions,
      changedFiles: body.changed_files,
    };
  };

  deleteAllCommentsByUrl = async (
    issueOrPrUrl: string,
    commentIds?: readonly (number | string)[],
  ): Promise<void> => {
    let deletedCommentCount = 0;
    try {
      await this.deleteAllCommentsByUrlCountingDeletions(
        issueOrPrUrl,
        () => {
          deletedCommentCount += 1;
        },
        commentIds,
      );
    } finally {
      if (deletedCommentCount > 0) {
        await this.markStoredIssueCommentListForRevalidation(issueOrPrUrl);
      }
    }
  };

  private deleteAllCommentsByUrlCountingDeletions = async (
    issueOrPrUrl: string,
    onCommentDeleted: () => void,
    commentIds?: readonly (number | string)[],
  ): Promise<void> => {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issueOrPrUrl);
    const perPage = 100;
    if (commentIds !== undefined) {
      for (const commentId of commentIds) {
        const deleteCommentUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/comments/${commentId}`;
        const deleteResponse = await this.fetchWithRateLimitRetryForWrite(
          () =>
            fetch(deleteCommentUrl, {
              method: 'DELETE',
              headers: {
                Authorization: `Bearer ${this.ghToken}`,
                Accept: 'application/vnd.github+json',
              },
            }),
          { method: 'DELETE', path: sanitizeRestPath(deleteCommentUrl) },
        );
        if (!deleteResponse.ok) {
          if (deleteResponse.status === 404) continue;
          await this.throwGitHubError(
            `Failed to delete comment ${commentId} on ${issueOrPrUrl}`,
            deleteResponse,
          );
        }
        onCommentDeleted();
      }
      return;
    }
    while (true) {
      const listCommentsUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments?per_page=${perPage}&page=1`;
      const response = await this.fetchReadWithRateLimitRetry(
        (token) =>
          fetch(listCommentsUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
            },
          }),
        { method: 'GET', path: sanitizeRestPath(listCommentsUrl) },
      );
      if (!response.ok) {
        await this.throwGitHubError(
          `Failed to fetch comments for ${issueOrPrUrl}`,
          response,
        );
      }
      const body: unknown = await response.json();
      if (!isIssueCommentIdResponse(body)) {
        throw new Error(
          `Unexpected response shape when fetching comments for ${issueOrPrUrl}`,
        );
      }
      for (const comment of body) {
        const deleteCommentUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/comments/${comment.id}`;
        const deleteResponse = await this.fetchWithRateLimitRetryForWrite(
          () =>
            fetch(deleteCommentUrl, {
              method: 'DELETE',
              headers: {
                Authorization: `Bearer ${this.ghToken}`,
                Accept: 'application/vnd.github+json',
              },
            }),
          { method: 'DELETE', path: sanitizeRestPath(deleteCommentUrl) },
        );
        if (!deleteResponse.ok) {
          await this.throwGitHubError(
            `Failed to delete comment ${comment.id} on ${issueOrPrUrl}`,
            deleteResponse,
          );
        }
        onCommentDeleted();
      }
      if (body.length < perPage) {
        break;
      }
    }
  };
}
