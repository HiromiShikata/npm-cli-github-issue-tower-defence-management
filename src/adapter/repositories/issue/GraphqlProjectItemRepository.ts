import { isRateLimitWaitAllowed } from './githubRateLimitWaitPolicy';
import { HTTPError } from 'ky';
import { BaseGitHubRepository } from '../BaseGitHubRepository';
import { postGithubGraphqlJson } from '../githubGraphqlClient';
import { Project } from '../../../domain/entities/Project';
import type { ProjectItemReference } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { Issue } from '../../../domain/entities/Issue';
import { ProjectFieldWriteOutcome } from '../../../domain/entities/ProjectFieldWriteOutcome';
import { pullRequestRefLineIssueUrls } from '../../../domain/services/pullRequestIssueRelation';
import { LocalStorageRepository } from '../LocalStorageRepository';
import {
  type CommentPageInfo,
  hasSummaryCandidateCommentBody,
  OLDER_COMMENT_PAGE_SIZE,
  type OlderCommentPage,
  widenSummaryCommentWindow,
} from './summaryCommentWindow';
import { sanitizeLogArgument } from '../errorSanitizer';
import { normalizeProjectFieldName } from '../../../domain/entities/ProjectFieldName';
import {
  GraphqlRateLimitError,
  throwIfGraphqlRateLimitError,
} from './throwIfGraphqlRateLimitError';
const statusFieldUpdatedAtOf = (
  fieldValues: ProjectV2ItemFieldValueNode[],
): string | undefined =>
  fieldValues
    .filter((node) => !!node.field)
    .find((node) => normalizeProjectFieldName(node.field.name) === 'status')
    ?.updatedAt ?? undefined;

export type ProjectItem = {
  id: string;
  nameWithOwner: string;
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  url: string;
  body: string | null;
  labels: string[];
  assignees: string[];
  createdAt: string;
  updatedAt: string;
  author: string;
  closingIssueReferenceUrls: string[];
  plainCrossRepoIssueReferenceUrls: string[];
  isRepoArchived: boolean;
  isArchivedFromProject?: boolean;
  stateReason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null;
  commentCount?: number;
  lastCommentId?: number | null;
  lastCommentUpdatedAt?: string | null;
  lastCommentBodies?: string[];
  customFields: {
    name: string;
    value: string | null;
    optionId?: string | null;
  }[];
  statusUpdatedAt?: string;
};
export type ProjectItemLight = {
  id: string;
  updatedAt: string;
  url: string;
  number: number;
};
export type FetchProjectItemsResult = {
  issues: ProjectItem[];
  inconsistencyMessage: string | null;
};
export type FetchProjectItemsLightResult = {
  lightItems: ProjectItemLight[];
  inconsistencyMessage: string | null;
};
type ProjectV2ItemFieldValueNode = {
  updatedAt?: string | null;
  text?: string;
  number?: number;
  date?: string;
  name?: string;
  optionId?: string;
  title?: string;
  field: {
    name: string;
    id?: string;
  };
};
type ProjectV2ItemContentNode = {
  repository: { nameWithOwner: string; isArchived: boolean };
  number: number;
  title: string;
  state: string;
  url: string;
  body?: string | null;
  createdAt: string;
  updatedAt: string;
  comments?: {
    totalCount: number;
    pageInfo?: CommentPageInfo;
    nodes: { databaseId: number; updatedAt: string; body: string }[];
  };
  author: { login: string } | null;
  labels: { nodes: { name: string }[] };
  assignees: { nodes: { login: string }[] };
  closingIssuesReferences?: { nodes: ({ url: string } | null)[] };
  stateReason?: string | null;
};
type ProjectV2ItemNode = {
  id: string;
  isArchived: boolean;
  fieldValues: {
    nodes: ProjectV2ItemFieldValueNode[];
  };
  content: ProjectV2ItemContentNode | null;
};
type ProjectV2ItemByIdNode = ProjectV2ItemNode & {
  type: string;
  project: { id: string };
};
export type ProjectItemByIdOutcome =
  | { itemId: string; outcome: 'issue'; item: ProjectItem }
  | {
      itemId: string;
      outcome: 'deleted' | 'draft' | 'otherProject' | 'unreadable';
    };
type ProjectV2ItemFieldValuesOnlyNode = {
  id: string;
  fieldValues: {
    nodes: ProjectV2ItemFieldValueNode[];
  };
};

type ProjectSideScanNode = {
  id: string;
  content: { url?: string } | null;
};

type ProjectSideScanPageResponse = {
  data?: {
    node: {
      items: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: ProjectSideScanNode[];
      };
    } | null;
  };
  errors?: GraphqlError[];
};

class ProjectSideItemLookupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectSideItemLookupError';
  }
}

// Rate-limit cost of a GraphQL query grows with the number of requested
// nodes (roughly totalNodes / 100, see
// https://docs.github.com/en/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api).
// The previous values (labels first: 100, assignees first: 20) requested far
// more nodes than any issue in the managed projects actually carries: no
// operational issue has more than 20 labels or more than 10 assignees, so
// these reduced limits do not drop any data while cutting the per-item node
// budget to roughly one third.
export const PROJECT_ITEM_LABELS_FIRST = 20;
export const RECENT_COMMENT_BODIES_COUNT = 10;

export const lastCommentBodiesOf = (
  comments: { nodes: { body: string }[] } | undefined,
): string[] => (comments?.nodes ?? []).map((node) => node.body);
export const PROJECT_ITEM_ASSIGNEES_FIRST = 10;

const PROJECT_V2_ITEM_FIELD_VALUE_NODE_FRAGMENT = `
              ... on ProjectV2ItemFieldTextValue {
                text
                field {
                  ... on ProjectV2Field{
                    name
                  }
                  ... on ProjectV2FieldCommon {
                    id
                  }
                }
              }
              ... on ProjectV2ItemFieldNumberValue {
                number
                id
                field {
                  ... on ProjectV2Field{
                    name
                  }
                  ... on ProjectV2FieldCommon {
                    id
                  }
                }
              }
              ... on ProjectV2ItemFieldDateValue {
                date
                field {
                  ... on ProjectV2Field{
                    name
                  }
                  ... on ProjectV2FieldCommon {
                    id
                  }
                }
              }
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                optionId
                updatedAt
                field {
                  ... on ProjectV2SingleSelectField {
                    name
                  }
                  ... on ProjectV2FieldCommon {
                    id
                  }
                }
              }
              ... on ProjectV2ItemFieldIterationValue {
                title
                field {
                  ... on ProjectV2IterationField {
                    name
                  }
                }
              }`;
const PROJECT_V2_ITEM_FIELD_VALUES_AND_CONTENT_SELECTION = `
          fieldValues(first: 10) {
            nodes {
${PROJECT_V2_ITEM_FIELD_VALUE_NODE_FRAGMENT}
            }
          }
          content {
            ... on Issue {
              number
              title
              state
              stateReason
              url
              body
              createdAt
              updatedAt
              comments(last: ${RECENT_COMMENT_BODIES_COUNT}) {
                totalCount
                pageInfo {
                  startCursor
                  hasPreviousPage
                }
                nodes {
                  databaseId
                  updatedAt
                  body
                }
              }
              author {
                login
              }
              labels(first: ${PROJECT_ITEM_LABELS_FIRST}) {
                nodes {
                  name
                }
              }
              assignees(first: ${PROJECT_ITEM_ASSIGNEES_FIRST}) {
                nodes {
                  login
                }
              }
              repository {
                nameWithOwner
                isArchived
              }
            }
            ... on PullRequest {
              number
              title
              state
              url
              createdAt
              updatedAt
              author {
                login
              }
              labels(first: ${PROJECT_ITEM_LABELS_FIRST}) {
                nodes {
                  name
                }
              }
              assignees(first: ${PROJECT_ITEM_ASSIGNEES_FIRST}) {
                nodes {
                  login
                }
              }
              repository {
                nameWithOwner
                isArchived
              }
              closingIssuesReferences(first: 50) {
                nodes {
                  url
                }
              }
            }
          }`;
export const PROJECT_V2_ITEM_FIELD_VALUES_WRITE_VERIFICATION_FIRST = 50;
const PROJECT_V2_ITEM_FIELD_VALUES_FOR_WRITE_VERIFICATION_SELECTION = `
          fieldValues(first: ${PROJECT_V2_ITEM_FIELD_VALUES_WRITE_VERIFICATION_FIRST}) {
            nodes {
${PROJECT_V2_ITEM_FIELD_VALUE_NODE_FRAGMENT}
              ... on ProjectV2ItemFieldTextValue {
                updatedAt
              }
              ... on ProjectV2ItemFieldNumberValue {
                updatedAt
              }
              ... on ProjectV2ItemFieldDateValue {
                updatedAt
              }
              ... on ProjectV2ItemFieldSingleSelectValue {
                updatedAt
              }
            }
          }`;
const PROJECT_ITEM_LOOKUP_PAGE_SIZE = 100;
export const PAGINATION_DELAY_MS = 5000;
export const FETCH_PROJECT_ITEMS_INITIAL_PAGE_SIZE = 100;
export const FETCH_PROJECT_ITEMS_BY_IDS_BATCH_SIZE = 100;
export const FETCH_PROJECT_ITEMS_GRAPHQL_ERROR_PAYLOAD_MAX_LENGTH = 4000;
export const RATE_LIMIT_MAX_RETRIES = 6;
export const RATE_LIMIT_MIN_BACKOFF_MS = 1000;
export const RATE_LIMIT_DEFAULT_BACKOFF_MS = 60000;
export const RATE_LIMIT_MAX_BACKOFF_MS = 300000;
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const toStateReason = (
  value: string | null | undefined,
): 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null => {
  if (
    value === 'COMPLETED' ||
    value === 'NOT_PLANNED' ||
    value === 'REOPENED'
  ) {
    return value;
  }
  return null;
};

const parseNonNegativeIntegerHeader = (value: string | null): number | null => {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const computeRateLimitBackoffMs = (
  headers: Headers | undefined,
  attempt: number,
  nowMs: number,
): number => {
  const exponentialMs = Math.min(
    RATE_LIMIT_MAX_BACKOFF_MS,
    RATE_LIMIT_DEFAULT_BACKOFF_MS * Math.pow(2, attempt),
  );
  const retryAfterSeconds = parseNonNegativeIntegerHeader(
    headers?.get('retry-after') ?? null,
  );
  if (retryAfterSeconds !== null) {
    return Math.min(
      RATE_LIMIT_MAX_BACKOFF_MS,
      Math.max(RATE_LIMIT_MIN_BACKOFF_MS, retryAfterSeconds * 1000),
    );
  }
  const remaining = parseNonNegativeIntegerHeader(
    headers?.get('x-ratelimit-remaining') ?? null,
  );
  const resetEpochSeconds = parseNonNegativeIntegerHeader(
    headers?.get('x-ratelimit-reset') ?? null,
  );
  if (remaining === 0 && resetEpochSeconds !== null) {
    const waitMs = resetEpochSeconds * 1000 - nowMs;
    return Math.min(
      RATE_LIMIT_MAX_BACKOFF_MS,
      Math.max(RATE_LIMIT_MIN_BACKOFF_MS, waitMs),
    );
  }
  return Math.max(RATE_LIMIT_MIN_BACKOFF_MS, exponentialMs);
};

type GraphqlError = {
  message: string;
  type?: string;
  path?: (string | number)[];
};

export { GraphqlRateLimitError } from './throwIfGraphqlRateLimitError';

export class ProjectFieldWriteVerificationError extends Error {
  constructor(
    public readonly itemId: string,
    public readonly fieldId: string,
    public readonly intendedValue: string,
    public readonly actualValue: string | null,
    public readonly actualValueUpdatedAt: string | null = null,
    public readonly requestStartedAt: string | null = null,
  ) {
    super(
      actualValue === null
        ? `ProjectFieldWriteVerificationError: no matching field value was found for itemId=${itemId}, fieldId=${fieldId}, intendedValue=${intendedValue}`
        : `ProjectFieldWriteVerificationError: itemId=${itemId}, fieldId=${fieldId}, intendedValue=${intendedValue}, actualValue=${actualValue}, actualValueUpdatedAt=${actualValueUpdatedAt}, requestStartedAt=${requestStartedAt}`,
    );
    this.name = 'ProjectFieldWriteVerificationError';
  }
}

const isRateLimitStatus = (status: number): boolean =>
  status === 429 || status === 403;

const isRetryableRateLimitError = (error: unknown): boolean =>
  (error instanceof HTTPError && isRateLimitStatus(error.response.status)) ||
  error instanceof GraphqlRateLimitError;

export const callWithRateLimitRetry = async <T>(
  request: () => Promise<T>,
): Promise<T> => {
  let attempt = 0;
  for (;;) {
    try {
      return await request();
    } catch (error) {
      if (
        !isRetryableRateLimitError(error) ||
        !isRateLimitWaitAllowed() ||
        attempt >= RATE_LIMIT_MAX_RETRIES
      ) {
        throw error;
      }
      const headers =
        error instanceof HTTPError ? error.response.headers : undefined;
      const backoffMs = computeRateLimitBackoffMs(headers, attempt, Date.now());
      const rateLimitDescription =
        error instanceof HTTPError
          ? `HTTP ${error.response.status}`
          : 'GraphQL RATE_LIMIT error';
      const rateLimitMessage =
        error instanceof GraphqlRateLimitError ? ` ${error.message}` : '';
      console.log(
        `fetchProjectItems: GitHub returned ${rateLimitDescription} (rate limit). Backing off ${backoffMs}ms before retry ${attempt + 1}/${RATE_LIMIT_MAX_RETRIES}.${rateLimitMessage}`,
      );
      await sleep(backoffMs);
      attempt++;
    }
  }
};

const stringifyGraphqlErrorsForLog = (errors: GraphqlError[]): string => {
  const serialized = JSON.stringify(errors);
  if (
    serialized.length <= FETCH_PROJECT_ITEMS_GRAPHQL_ERROR_PAYLOAD_MAX_LENGTH
  ) {
    return serialized;
  }
  return `${serialized.slice(0, FETCH_PROJECT_ITEMS_GRAPHQL_ERROR_PAYLOAD_MAX_LENGTH)}...[truncated]`;
};

const isForbiddenContentError = (error: GraphqlError): boolean =>
  error.type === 'FORBIDDEN' &&
  Array.isArray(error.path) &&
  error.path.length >= 5 &&
  error.path[0] === 'node' &&
  error.path[1] === 'items' &&
  error.path[2] === 'nodes' &&
  typeof error.path[3] === 'number' &&
  error.path[4] === 'content';

const isForbiddenNodesBatchContentError = (error: GraphqlError): boolean =>
  error.type === 'FORBIDDEN' &&
  Array.isArray(error.path) &&
  error.path.length >= 3 &&
  error.path[0] === 'nodes' &&
  typeof error.path[1] === 'number' &&
  error.path[2] === 'content';

const isNotFoundNodesBatchError = (error: GraphqlError): boolean =>
  error.type === 'NOT_FOUND' &&
  Array.isArray(error.path) &&
  error.path.length === 2 &&
  error.path[0] === 'nodes' &&
  typeof error.path[1] === 'number';

const isNotFoundNodeError = (error: GraphqlError): boolean =>
  error.type === 'NOT_FOUND' &&
  Array.isArray(error.path) &&
  error.path.length === 1 &&
  error.path[0] === 'node';

const projectFieldValueToIntendedValueString = (
  value:
    | { text: string }
    | { number: number }
    | { date: string }
    | { singleSelectOptionId: string },
): string => {
  if ('text' in value) {
    return value.text;
  }
  if ('number' in value) {
    return String(value.number);
  }
  if ('date' in value) {
    return value.date;
  }
  return value.singleSelectOptionId;
};

const projectFieldValueNodeToActualValueString = (
  node: ProjectV2ItemFieldValueNode,
): string | null => {
  if (node.text !== undefined) {
    return node.text;
  }
  if (node.number !== undefined) {
    return String(node.number);
  }
  if (node.date !== undefined) {
    return node.date;
  }
  if (node.optionId !== undefined) {
    return node.optionId;
  }
  if (node.title !== undefined) {
    return node.title;
  }
  return null;
};

export class GraphqlProjectItemRepository extends BaseGitHubRepository {
  constructor(
    localStorageRepository: LocalStorageRepository,
    ghToken: string = process.env.GH_TOKEN || 'dummy',
    private readonly getCurrentTimeMilliseconds: () => number = Date.now,
  ) {
    super(localStorageRepository, ghToken);
  }

  private readonly olderSummaryCommentsByItemKey = new Map<
    string,
    { totalCount: number; olderBodies: string[] }
  >();

  getProjectItemById = async (
    projectItemId: string,
  ): Promise<ProjectItemReference | null> => {
    const response = await callWithRateLimitRetry(async () => {
      const result = await postGithubGraphqlJson<{
        data?: {
          node?: {
            __typename?: string;
            id?: string;
            project?: { id: string } | null;
            content?: {
              __typename: 'Issue' | 'PullRequest';
              url: string;
            } | null;
          } | null;
        };
        errors?: GraphqlError[];
      }>({
        ghToken: this.ghToken,
        query: `query GetProjectItemById($projectItemId: ID!) {
  node(id: $projectItemId) {
    __typename
    ... on ProjectV2Item {
      id
      project { id }
      content {
        __typename
        ... on Issue { url }
        ... on PullRequest { url }
      }
    }
  }
}`,
        variables: { projectItemId },
      });
      throwIfGraphqlRateLimitError(result);
      return result;
    });
    if (response.errors !== undefined && response.errors.length > 0) {
      if (
        response.errors.length === 1 &&
        isNotFoundNodeError(response.errors[0])
      ) {
        return null;
      }
      throw new Error(response.errors.map((error) => error.message).join('\n'));
    }
    const node = response.data?.node;
    if (
      node?.__typename !== 'ProjectV2Item' ||
      node.id === undefined ||
      node.project === null ||
      node.project === undefined ||
      node.content === null ||
      node.content === undefined
    ) {
      return null;
    }
    if (
      node.content.__typename !== 'Issue' &&
      node.content.__typename !== 'PullRequest'
    ) {
      return null;
    }
    return {
      itemId: node.id,
      projectId: node.project.id,
      url: node.content.url,
      isPr: node.content.__typename === 'PullRequest',
    };
  };

  fetchItemId = async (
    projectId: string,
    owner: string,
    repositoryName: string,
    issueNumber: number,
  ): Promise<string | undefined> => {
    const graphqlQuery = {
      query: `query GetProjectItemID( $owner: String!, $name: String!, $issueNumber: Int!) {
  repository(owner: $owner, name: $name) {
    issueOrPullRequest(number: $issueNumber) {
      ... on Issue {
        projectItems(first: 2) {
          nodes {
            id
            project {
              id
            }
          }
        }
      }
      ... on PullRequest {
        projectItems(first: 2) {
          nodes {
            id
            project {
              id
            }
          }
        }
      }
    }
  }
}`,
      variables: {
        projectID: projectId,
        owner: owner,
        name: repositoryName,
        issueNumber: issueNumber,
      },
    };

    try {
      type ProjectItemsContainer = {
        projectItems: {
          nodes: {
            id: string;
            project: { id: string };
          }[];
        };
      };
      const response = await postGithubGraphqlJson<{
        data?: {
          repository: {
            issueOrPullRequest?: ProjectItemsContainer | null;
          };
        };
        errors?: GraphqlError[];
      }>({
        ghToken: this.ghToken,
        query: graphqlQuery.query,
        variables: graphqlQuery.variables,
      });
      throwIfGraphqlRateLimitError(response);

      if (!response.data) {
        const errorMessages = response.errors
          ? response.errors.map((e) => e.message).join('; ')
          : 'no data field in response';
        throw new Error(
          `GitHub GraphQL API returned no data for fetchItemId: ${errorMessages}`,
        );
      }
      const projectItemsContainer = response.data.repository.issueOrPullRequest;
      const projectItems: {
        id: string;
        project: { id: string };
      }[] = projectItemsContainer?.projectItems.nodes ?? [];
      const projectItemId = projectItems.find(
        (item) => item.project.id === projectId,
      )?.id;
      if (projectItemId !== undefined) {
        return projectItemId;
      }
    } catch (error) {
      console.error(
        'Error fetching GitHub Project V2 ID:',
        sanitizeLogArgument(error),
      );
      if (error instanceof GraphqlRateLimitError) {
        throw error;
      }
      return undefined;
    }
    const projectSideItemId = await this.findProjectSideItemIdByContentUrls(
      'fetchItemId',
      projectId,
      owner,
      repositoryName,
      [
        `https://github.com/${owner}/${repositoryName}/issues/${issueNumber}`,
        `https://github.com/${owner}/${repositoryName}/pull/${issueNumber}`,
      ],
    );
    return projectSideItemId ?? undefined;
  };
  fetchProjectItems = async (
    projectId: string,
    query?: string,
  ): Promise<FetchProjectItemsResult> => {
    const graphqlQueryString = `
query GetProjectItems($projectId: ID!, $after: String, $first: Int!, $query: String) {
  node(id: $projectId) {
    ... on ProjectV2 {
      items(first: $first, after: $after, query: $query) {
        totalCount
        pageInfo {
          endCursor
          hasNextPage
        }
        nodes {
          id
          isArchived${PROJECT_V2_ITEM_FIELD_VALUES_AND_CONTENT_SELECTION}
        }
      }
    }
  }
}
`;
    const callGraphql = async (
      projectId: string,
      after: string | null,
      first: number,
    ): Promise<{
      node: {
        items: {
          totalCount: number;
          pageInfo: {
            endCursor: string;
            startCursor: string;
            hasNextPage: boolean;
          };
          nodes: {
            id: string;
            isArchived: boolean;
            fieldValues: {
              nodes: {
                text: string;
                number: number;
                date: string;
                field: {
                  name: string;
                };
              }[];
            };
            content: {
              repository: { nameWithOwner: string; isArchived: boolean };
              number: number;
              title: string;
              state: string;
              url: string;
              body?: string | null;
              createdAt: string;
              updatedAt: string;
              comments?: {
                totalCount: number;
                pageInfo?: CommentPageInfo;
                nodes: {
                  databaseId: number;
                  updatedAt: string;
                  body: string;
                }[];
              };
              author: { login: string } | null;
              labels: { nodes: { name: string }[] };
              assignees: { nodes: { login: string }[] };
              closingIssuesReferences?: { nodes: ({ url: string } | null)[] };
            } | null;
          }[];
        };
      };
    }> => {
      const graphqlQuery = {
        query: graphqlQueryString,
        variables: {
          projectId: projectId,
          after: after,
          first: first,
          query: query ?? null,
        },
      };
      const response = await callWithRateLimitRetry(async () => {
        const result = await postGithubGraphqlJson<{
          data: {
            node: {
              items: {
                totalCount: number;
                pageInfo: {
                  endCursor: string;
                  startCursor: string;
                  hasNextPage: boolean;
                };
                nodes: {
                  id: string;
                  isArchived: boolean;
                  fieldValues: {
                    nodes: {
                      text: string;
                      number: number;
                      date: string;
                      field: {
                        name: string;
                      };
                    }[];
                  };
                  content: {
                    repository: { nameWithOwner: string; isArchived: boolean };
                    number: number;
                    title: string;
                    state: string;
                    url: string;
                    body?: string | null;
                    createdAt: string;
                    updatedAt: string;
                    comments?: {
                      totalCount: number;
                      pageInfo?: CommentPageInfo;
                      nodes: {
                        databaseId: number;
                        updatedAt: string;
                        body: string;
                      }[];
                    };
                    author: { login: string } | null;
                    labels: { nodes: { name: string }[] };
                    assignees: { nodes: { login: string }[] };
                    closingIssuesReferences?: {
                      nodes: ({ url: string } | null)[];
                    };
                  } | null;
                }[];
              };
            } | null;
          } | null;
          errors?: GraphqlError[];
        }>({
          ghToken: this.ghToken,
          query: graphqlQuery.query,
          variables: graphqlQuery.variables,
        });
        throwIfGraphqlRateLimitError(result);
        return result;
      });
      if (response.errors && response.errors.length > 0) {
        const allForbiddenContent = response.errors.every(
          isForbiddenContentError,
        );
        if (!allForbiddenContent || !response.data) {
          throw new Error(
            `GitHub GraphQL errors: ${stringifyGraphqlErrorsForLog(response.errors)}`,
          );
        }
        console.warn(
          `fetchProjectItems: skipping ${response.errors.length} item(s) with FORBIDDEN content. paths: ${response.errors.map((e) => JSON.stringify(e.path)).join(', ')}`,
        );
      }
      const rawData = response.data;
      if (!rawData) {
        throw new Error('No data returned from GitHub API');
      }
      const rawNode = rawData.node;
      if (rawNode === null) {
        throw new Error('No data returned from GitHub API');
      }
      return { node: rawNode };
    };
    const callGraphqlWithHalvingFallback = async (
      after: string | null,
    ): Promise<{
      node: {
        items: {
          totalCount: number;
          pageInfo: {
            endCursor: string;
            startCursor: string;
            hasNextPage: boolean;
          };
          nodes: {
            id: string;
            isArchived: boolean;
            fieldValues: {
              nodes: {
                text: string;
                number: number;
                date: string;
                field: {
                  name: string;
                };
              }[];
            };
            content: {
              repository: { nameWithOwner: string; isArchived: boolean };
              number: number;
              title: string;
              state: string;
              url: string;
              body?: string | null;
              createdAt: string;
              updatedAt: string;
              comments?: {
                totalCount: number;
                pageInfo?: CommentPageInfo;
                nodes: {
                  databaseId: number;
                  updatedAt: string;
                  body: string;
                }[];
              };
              author: { login: string } | null;
              labels: { nodes: { name: string }[] };
              assignees: { nodes: { login: string }[] };
              closingIssuesReferences?: { nodes: ({ url: string } | null)[] };
            } | null;
          }[];
        };
      };
    }> => {
      let attemptFirst = FETCH_PROJECT_ITEMS_INITIAL_PAGE_SIZE;
      let lastError: unknown = null;
      while (attemptFirst >= 1) {
        try {
          return await callGraphql(projectId, after, attemptFirst);
        } catch (error) {
          lastError = error;
          if (isRetryableRateLimitError(error)) {
            throw error;
          }
          if (attemptFirst === 1) {
            throw error;
          }
          const nextFirst = Math.max(1, Math.floor(attemptFirst / 2));
          console.log(
            `fetchProjectItems: page request with first=${attemptFirst} failed, halving to first=${nextFirst}: ${error instanceof Error ? error.message : String(error)}`,
          );
          attemptFirst = nextFirst;
        }
      }
      throw lastError instanceof Error
        ? lastError
        : new Error(String(lastError));
    };
    const fetchAllPages = async (): Promise<{
      issues: ProjectItem[];
      inconsistencyMessage: string | null;
    }> => {
      const issues: ProjectItem[] = [];
      let after: string | null = null;
      let hasNextPage = true;
      let totalCount = 0;
      let cumulativeRawNodes = 0;
      let pageIndex = 0;
      let inconsistencyMessage: string | null = null;
      while (hasNextPage) {
        if (after !== null) {
          await new Promise((resolve) =>
            setTimeout(resolve, PAGINATION_DELAY_MS),
          );
        }
        const data = await callGraphqlWithHalvingFallback(after);
        const pageNodes = data.node.items.nodes;
        const pageInfo = data.node.items.pageInfo;
        totalCount = data.node.items.totalCount;
        cumulativeRawNodes += pageNodes.length;
        pageIndex++;
        console.log(
          `fetchProjectItems: page ${pageIndex}, nodes: ${pageNodes.length}, cumulative: ${cumulativeRawNodes}/${totalCount}`,
        );
        const nodes: ProjectV2ItemNode[] = pageNodes;
        for (const item of nodes) {
          const projectItem = this.mapProjectV2ItemNodeToProjectItem(item);
          if (projectItem) {
            await this.widenProjectItemSummaryWindow(projectItem, item);
            issues.push(projectItem);
          }
        }
        if (
          pageNodes.length > 0 &&
          !pageInfo.hasNextPage &&
          cumulativeRawNodes < totalCount
        ) {
          inconsistencyMessage = `fetchProjectItems: page ${pageIndex} has ${pageNodes.length} nodes with hasNextPage=false but only ${cumulativeRawNodes}/${totalCount} items accumulated`;
        }
        hasNextPage = pageInfo.hasNextPage;
        after = pageInfo.endCursor;
      }
      console.log(
        `fetchProjectItems: completed, totalCount: ${totalCount}, cumulativeRawNodes: ${cumulativeRawNodes}, issues: ${issues.length}`,
      );
      if (inconsistencyMessage === null && cumulativeRawNodes !== totalCount) {
        inconsistencyMessage = `fetchProjectItems: expected ${totalCount} items but accumulated ${cumulativeRawNodes}`;
      }
      this.pruneOlderSummaryCommentsCache(issues);
      return { issues, inconsistencyMessage };
    };
    const firstAttempt = await fetchAllPages();
    if (firstAttempt.inconsistencyMessage === null) {
      return firstAttempt;
    }
    console.warn(
      `${firstAttempt.inconsistencyMessage}, retrying full fetch once`,
    );
    const retryAttempt = await fetchAllPages();
    if (retryAttempt.inconsistencyMessage === null) {
      return retryAttempt;
    }
    console.warn(
      `${retryAttempt.inconsistencyMessage}, continuing with accumulated items after retry`,
    );
    return retryAttempt;
  };
  private findProjectSideItemIdByContentUrls = async (
    operation: string,
    projectId: string,
    owner: string,
    repositoryName: string,
    contentUrls: string[],
  ): Promise<string | null> => {
    const graphqlQueryString = `
query GetProjectItemIdsOfRepository($projectId: ID!, $after: String, $query: String) {
  node(id: $projectId) {
    ... on ProjectV2 {
      items(first: ${PROJECT_ITEM_LOOKUP_PAGE_SIZE}, after: $after, query: $query) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          content {
            ... on Issue {
              url
            }
            ... on PullRequest {
              url
            }
          }
        }
      }
    }
  }
}
`;
    let after: string | null = null;
    for (;;) {
      const response = await callWithRateLimitRetry(async () => {
        const result = await postGithubGraphqlJson<ProjectSideScanPageResponse>(
          {
            ghToken: this.ghToken,
            query: graphqlQueryString,
            variables: {
              projectId,
              after,
              query: `repo:${owner}/${repositoryName}`,
            },
          },
        );
        throwIfGraphqlRateLimitError(result);
        return result;
      });
      if (!response.data) {
        const errorMessages = response.errors
          ? response.errors.map((e) => e.message).join('; ')
          : 'no data field in response';
        throw new ProjectSideItemLookupError(
          `GitHub GraphQL API returned no data for ${operation}: ${errorMessages}`,
        );
      }
      const items = response.data.node?.items;
      if (!items) {
        return null;
      }
      const matchedNode = items.nodes.find(
        (node) =>
          node.content !== null &&
          typeof node.content.url === 'string' &&
          contentUrls.includes(node.content.url),
      );
      if (matchedNode) {
        return matchedNode.id;
      }
      if (!items.pageInfo.hasNextPage) {
        return null;
      }
      if (!items.pageInfo.endCursor) {
        throw new ProjectSideItemLookupError(
          `${operation}: project ${projectId} page reports hasNextPage without endCursor`,
        );
      }
      after = items.pageInfo.endCursor;
    }
  };

  private extractPlainCrossRepoIssueReferenceUrls = (
    body: string | null,
  ): string[] => pullRequestRefLineIssueUrls(body);
  private pruneOlderSummaryCommentsCache = (items: ProjectItem[]): void => {
    const listedItemKeys = new Set(
      items.map((item) => `${item.nameWithOwner}#${item.number}`),
    );
    for (const itemKey of this.olderSummaryCommentsByItemKey.keys()) {
      if (!listedItemKeys.has(itemKey)) {
        this.olderSummaryCommentsByItemKey.delete(itemKey);
      }
    }
  };
  private widenProjectItemSummaryWindow = async (
    projectItem: ProjectItem,
    node: ProjectV2ItemNode | null,
  ): Promise<void> => {
    const recentBodies = projectItem.lastCommentBodies ?? [];
    const totalCount = node?.content?.comments?.totalCount;
    const itemKey = `${projectItem.nameWithOwner}#${projectItem.number}`;
    const needsOlderComments = !hasSummaryCandidateCommentBody(recentBodies);
    const cached = this.olderSummaryCommentsByItemKey.get(itemKey);
    if (
      needsOlderComments &&
      totalCount !== undefined &&
      cached !== undefined &&
      cached.totalCount === totalCount
    ) {
      projectItem.lastCommentBodies = [...cached.olderBodies, ...recentBodies];
      return;
    }
    const widenedBodies = await widenSummaryCommentWindow(
      recentBodies,
      node?.content?.comments?.pageInfo,
      (before) =>
        this.fetchOlderCommentPage(
          projectItem.nameWithOwner,
          projectItem.number,
          before,
        ),
    );
    projectItem.lastCommentBodies = widenedBodies;
    if (needsOlderComments && totalCount !== undefined) {
      this.olderSummaryCommentsByItemKey.set(itemKey, {
        totalCount,
        olderBodies: widenedBodies.slice(
          0,
          widenedBodies.length - recentBodies.length,
        ),
      });
    }
  };
  private fetchOlderCommentPage = async (
    nameWithOwner: string,
    number: number,
    before: string,
  ): Promise<OlderCommentPage> => {
    const [owner, name] = nameWithOwner.split('/');
    const query = `
query GetOlderIssueComments($owner: String!, $name: String!, $number: Int!, $before: String!) {
  repository(owner: $owner, name: $name) {
    issueOrPullRequest(number: $number) {
      ... on Issue {
        comments(last: ${OLDER_COMMENT_PAGE_SIZE}, before: $before) {
          pageInfo {
            startCursor
            hasPreviousPage
          }
          nodes {
            body
          }
        }
      }
    }
  }
}
`;
    const response = await callWithRateLimitRetry(async () => {
      const result = await postGithubGraphqlJson<{
        data: {
          repository: {
            issueOrPullRequest: {
              comments?: {
                pageInfo: CommentPageInfo;
                nodes: { body: string }[];
              };
            } | null;
          } | null;
        } | null;
        errors?: GraphqlError[];
      }>({
        ghToken: this.ghToken,
        query,
        variables: { owner, name, number, before },
      });
      throwIfGraphqlRateLimitError(result);
      return result;
    });
    if (response.errors && response.errors.length > 0) {
      throw new Error(
        `GitHub GraphQL errors: ${stringifyGraphqlErrorsForLog(response.errors)}`,
      );
    }
    const comments = response.data?.repository?.issueOrPullRequest?.comments;
    return {
      bodies: (comments?.nodes ?? []).map((node) => node.body),
      pageInfo: comments?.pageInfo ?? null,
    };
  };

  private mapProjectV2ItemNodeToProjectItem = (
    item: ProjectV2ItemNode | null,
  ): ProjectItem | null => {
    if (!item || !item.content || !item.content.repository) {
      console.warn(
        `fetchProjectItems: skipping item with null content or repository. itemId: ${item?.id ?? 'unknown'}`,
      );
      return null;
    }
    return {
      id: item.id,
      nameWithOwner: item.content.repository.nameWithOwner,
      number: item.content.number,
      title: item.content.title,
      state: this.convertStrToState(item.content.state),
      url: item.content.url,
      body: item.content.body ?? null,
      labels: item.content.labels?.nodes?.map((l) => l.name) || [],
      assignees: item.content.assignees?.nodes?.map((a) => a.login) || [],
      createdAt: item.content.createdAt || new Date().toISOString(),
      updatedAt:
        item.content.updatedAt ||
        item.content.createdAt ||
        new Date().toISOString(),
      author: item.content.author?.login || '',
      closingIssueReferenceUrls:
        item.content.closingIssuesReferences?.nodes
          ?.filter((node): node is { url: string } => {
            if (node !== null) return true;
            console.warn(
              `GraphqlProjectItemRepository: skipping null closingIssuesReferences node from partial FORBIDDEN access. itemUrl: ${item.content?.url ?? 'unknown'}`,
            );
            return false;
          })
          .map((node) => node.url)
          .filter((url) => url.length > 0) || [],
      plainCrossRepoIssueReferenceUrls:
        this.extractPlainCrossRepoIssueReferenceUrls(item.content.body ?? null),
      isRepoArchived: item.content.repository.isArchived ?? false,
      isArchivedFromProject: item.isArchived,
      stateReason: toStateReason(item.content.stateReason),
      commentCount: item.content.comments?.totalCount,
      lastCommentId: item.content.comments?.nodes[0]?.databaseId ?? null,
      lastCommentUpdatedAt: item.content.comments?.nodes[0]?.updatedAt ?? null,
      lastCommentBodies: lastCommentBodiesOf(item.content.comments),
      statusUpdatedAt: statusFieldUpdatedAtOf(item.fieldValues.nodes),
      customFields: item.fieldValues.nodes
        .filter((field) => !!field.field)
        .map((field) => {
          return {
            name: field.field.name,
            value:
              field.name ??
              field.title ??
              field.text ??
              field.number?.toString() ??
              field.date ??
              null,
            optionId: field.optionId,
          };
        }),
    };
  };
  fetchProjectItemsLight = async (
    projectId: string,
    query?: string,
  ): Promise<FetchProjectItemsLightResult> => {
    const graphqlQueryString = `
query GetProjectItemsLight($projectId: ID!, $after: String, $first: Int!, $query: String) {
  node(id: $projectId) {
    ... on ProjectV2 {
      items(first: $first, after: $after, query: $query) {
        totalCount
        pageInfo {
          endCursor
          hasNextPage
        }
        nodes {
          id
          updatedAt
          content {
            ... on Issue {
              url
              number
            }
            ... on PullRequest {
              url
              number
            }
          }
        }
      }
    }
  }
}
`;
    const callGraphql = async (
      after: string | null,
    ): Promise<{
      totalCount: number;
      pageInfo: { endCursor: string; hasNextPage: boolean };
      nodes: {
        id: string;
        updatedAt: string;
        content: { url: string; number: number } | null;
      }[];
    }> => {
      const response = await callWithRateLimitRetry(async () => {
        const result = await postGithubGraphqlJson<{
          data: {
            node: {
              items: {
                totalCount: number;
                pageInfo: { endCursor: string; hasNextPage: boolean };
                nodes: {
                  id: string;
                  updatedAt: string;
                  content: { url: string; number: number } | null;
                }[];
              };
            } | null;
          } | null;
          errors?: GraphqlError[];
        }>({
          ghToken: this.ghToken,
          query: graphqlQueryString,
          variables: {
            projectId: projectId,
            after: after,
            first: FETCH_PROJECT_ITEMS_INITIAL_PAGE_SIZE,
            query: query ?? null,
          },
        });
        throwIfGraphqlRateLimitError(result);
        return result;
      });
      if (response.errors && response.errors.length > 0) {
        const allForbiddenContent = response.errors.every(
          isForbiddenContentError,
        );
        if (!allForbiddenContent || !response.data) {
          throw new Error(
            `GitHub GraphQL errors: ${stringifyGraphqlErrorsForLog(response.errors)}`,
          );
        }
        console.warn(
          `fetchProjectItemsLight: skipping ${response.errors.length} item(s) with FORBIDDEN content. paths: ${response.errors.map((e) => JSON.stringify(e.path)).join(', ')}`,
        );
      }
      const rawData = response.data;
      if (!rawData || rawData.node === null) {
        throw new Error('No data returned from GitHub API');
      }
      return rawData.node.items;
    };
    const fetchAllLightPages = async (): Promise<{
      lightItems: ProjectItemLight[];
      inconsistencyMessage: string | null;
    }> => {
      const lightItems: ProjectItemLight[] = [];
      let after: string | null = null;
      let hasNextPage = true;
      let totalCount = 0;
      let cumulativeRawNodes = 0;
      let pageIndex = 0;
      let inconsistencyMessage: string | null = null;
      while (hasNextPage) {
        if (after !== null) {
          await new Promise((resolve) =>
            setTimeout(resolve, PAGINATION_DELAY_MS),
          );
        }
        const items = await callGraphql(after);
        const pageNodes = items.nodes;
        const pageInfo = items.pageInfo;
        totalCount = items.totalCount;
        cumulativeRawNodes += pageNodes.length;
        pageIndex++;
        console.log(
          `fetchProjectItemsLight: page ${pageIndex}, nodes: ${pageNodes.length}, cumulative: ${cumulativeRawNodes}/${totalCount}`,
        );
        pageNodes.forEach((node) => {
          if (!node || !node.content || !node.content.url) {
            return;
          }
          lightItems.push({
            id: node.id,
            updatedAt: node.updatedAt,
            url: node.content.url,
            number: node.content.number,
          });
        });
        if (
          pageNodes.length > 0 &&
          !pageInfo.hasNextPage &&
          cumulativeRawNodes < totalCount
        ) {
          inconsistencyMessage = `fetchProjectItemsLight: page ${pageIndex} has ${pageNodes.length} nodes with hasNextPage=false but only ${cumulativeRawNodes}/${totalCount} items accumulated`;
        }
        hasNextPage = pageInfo.hasNextPage;
        after = pageInfo.endCursor;
      }
      console.log(
        `fetchProjectItemsLight: completed, totalCount: ${totalCount}, cumulativeRawNodes: ${cumulativeRawNodes}, items: ${lightItems.length}`,
      );
      if (inconsistencyMessage === null && cumulativeRawNodes !== totalCount) {
        inconsistencyMessage = `fetchProjectItemsLight: expected ${totalCount} items but accumulated ${cumulativeRawNodes}`;
      }
      return { lightItems, inconsistencyMessage };
    };
    const firstAttempt = await fetchAllLightPages();
    if (firstAttempt.inconsistencyMessage === null) {
      return firstAttempt;
    }
    console.warn(
      `${firstAttempt.inconsistencyMessage}, retrying full fetch once`,
    );
    const retryAttempt = await fetchAllLightPages();
    if (retryAttempt.inconsistencyMessage === null) {
      return retryAttempt;
    }
    console.warn(
      `${retryAttempt.inconsistencyMessage}, continuing with accumulated items after retry`,
    );
    return retryAttempt;
  };
  fetchProjectItemsByIds = async (ids: string[]): Promise<ProjectItem[]> => {
    if (ids.length === 0) {
      return [];
    }
    const graphqlQueryString = `
query GetProjectItemsByIds($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on ProjectV2Item {
      id
      isArchived${PROJECT_V2_ITEM_FIELD_VALUES_AND_CONTENT_SELECTION}
    }
  }
}
`;
    const callGraphql = async (
      batchIds: string[],
    ): Promise<(ProjectV2ItemNode | null)[]> => {
      const response = await callWithRateLimitRetry(async () => {
        const result = await postGithubGraphqlJson<{
          data: { nodes: (ProjectV2ItemNode | null)[] } | null;
          errors?: GraphqlError[];
        }>({
          ghToken: this.ghToken,
          query: graphqlQueryString,
          variables: {
            ids: batchIds,
          },
        });
        throwIfGraphqlRateLimitError(result);
        return result;
      });
      if (response.errors && response.errors.length > 0) {
        const allTolerated = response.errors.every(
          (error) =>
            isForbiddenNodesBatchContentError(error) ||
            isNotFoundNodesBatchError(error),
        );
        if (!allTolerated || !response.data) {
          throw new Error(
            `GitHub GraphQL errors: ${stringifyGraphqlErrorsForLog(response.errors)}`,
          );
        }
        console.warn(
          `fetchProjectItemsByIds: skipping ${response.errors.length} item(s) with FORBIDDEN content or NOT_FOUND node. paths: ${response.errors.map((e) => JSON.stringify(e.path)).join(', ')}`,
        );
      }
      if (!response.data) {
        throw new Error('No data returned from GitHub API');
      }
      return response.data.nodes;
    };
    const items: ProjectItem[] = [];
    let batchIndex = 0;
    for (
      let start = 0;
      start < ids.length;
      start += FETCH_PROJECT_ITEMS_BY_IDS_BATCH_SIZE
    ) {
      if (start > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, PAGINATION_DELAY_MS),
        );
      }
      const batchIds = ids.slice(
        start,
        start + FETCH_PROJECT_ITEMS_BY_IDS_BATCH_SIZE,
      );
      const nodes = await callGraphql(batchIds);
      batchIndex++;
      console.log(
        `fetchProjectItemsByIds: batch ${batchIndex}, ids: ${batchIds.length}, nodes: ${nodes.length}`,
      );
      for (const node of nodes) {
        const projectItem = this.mapProjectV2ItemNodeToProjectItem(node);
        if (projectItem) {
          await this.widenProjectItemSummaryWindow(projectItem, node);
          items.push(projectItem);
        }
      }
    }
    return items;
  };
  fetchProjectItemOutcomesByIds = async (
    projectId: string,
    ids: string[],
    onRequest: () => void,
  ): Promise<ProjectItemByIdOutcome[]> => {
    if (ids.length === 0) {
      return [];
    }
    const graphqlQueryString = `
query GetProjectItemOutcomesByIds($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on ProjectV2Item {
      id
      type
      isArchived
      project {
        id
      }${PROJECT_V2_ITEM_FIELD_VALUES_AND_CONTENT_SELECTION}
    }
  }
}
`;
    const response = await callWithRateLimitRetry(async () => {
      onRequest();
      const result = await postGithubGraphqlJson<{
        data: { nodes: (ProjectV2ItemByIdNode | null)[] } | null;
        errors?: GraphqlError[];
      }>({
        ghToken: this.ghToken,
        query: graphqlQueryString,
        variables: { ids },
      });
      throwIfGraphqlRateLimitError(result);
      return result;
    });
    if (response.errors && response.errors.length > 0) {
      const allTolerated = response.errors.every(
        (error) =>
          isForbiddenNodesBatchContentError(error) ||
          isNotFoundNodesBatchError(error),
      );
      if (!allTolerated || !response.data) {
        throw new Error(
          `GitHub GraphQL errors: ${stringifyGraphqlErrorsForLog(response.errors)}`,
        );
      }
    }
    if (!response.data) {
      throw new Error('No data returned from GitHub API');
    }
    const nodes = response.data.nodes;
    const outcomes: ProjectItemByIdOutcome[] = [];
    for (const [index, itemId] of ids.entries()) {
      const node = nodes[index] ?? null;
      if (node === null || node.isArchived) {
        outcomes.push({ itemId, outcome: 'deleted' });
        continue;
      }
      if (node.project.id !== projectId) {
        outcomes.push({ itemId, outcome: 'otherProject' });
        continue;
      }
      if (node.type === 'DRAFT_ISSUE') {
        outcomes.push({ itemId, outcome: 'draft' });
        continue;
      }
      const projectItem = this.mapProjectV2ItemNodeToProjectItem(node);
      if (projectItem === null) {
        outcomes.push({ itemId, outcome: 'unreadable' });
        continue;
      }
      await this.widenProjectItemSummaryWindow(projectItem, node);
      outcomes.push({ itemId, outcome: 'issue', item: projectItem });
    }
    return outcomes;
  };
  getProjectItemFieldsFromIssueUrl = async (
    issueUrl: string,
  ): Promise<
    {
      fieldName: string;
      fieldValue: string;
    }[]
  > => {
    const { owner, repo, issueNumber } = this.extractIssueFromUrl(issueUrl);
    return this.getProjectItemFields(owner, repo, issueNumber);
  };

  getProjectItemFields = async (
    owner: string,
    repositoryName: string,
    issueNumber: number,
  ): Promise<
    {
      fieldName: string;
      fieldValue: string;
    }[]
  > => {
    const graphqlQueryString = `
query GetProjectFields($owner: String!, $repository: String!, $issueNumber: Int!){
  repository(owner: $owner, name: $repository) {
    issue(number: $issueNumber) {
      projectItems(first: 2) {
        nodes {
          id
          fieldValues(first: 10) {
            totalCount
            nodes {
              __typename
              ... on ProjectV2ItemFieldDateValue {
                date
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                optionId
                field {
                  ... on ProjectV2SingleSelectField {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldUserValue {
                users {
                  totalCount
                  nodes {
                    login
                  }
                }
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldRepositoryValue {
                repository {
                  name
                }
                field {
                  __typename
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldTextValue {
                text
              }
            }
          }
        }
      }
    }
  }
}

`;
    const graphqlQuery = {
      query: graphqlQueryString,
      variables: {
        owner: owner,
        repository: repositoryName,
        issueNumber: issueNumber,
      },
    };
    const response = await postGithubGraphqlJson<{
      data?: {
        repository: {
          issue: {
            projectItems: {
              nodes: {
                id: string;
                fieldValues: {
                  nodes: {
                    __typename: string;
                    field: { name: string };
                    date: string;
                    name: string;
                    text: string;
                    repository: { name: string };
                    user: { login: string };
                  }[];
                };
              }[];
            };
          };
        };
      };
      errors?: GraphqlError[];
    }>({
      ghToken: this.ghToken,
      query: graphqlQuery.query,
      variables: graphqlQuery.variables,
    });
    throwIfGraphqlRateLimitError(response);

    if (!response.data) {
      const errorMessages = response.errors
        ? response.errors.map((e) => e.message).join('; ')
        : 'no data field in response';
      throw new Error(
        `GitHub GraphQL API returned no data for getProjectItemFields: ${errorMessages}`,
      );
    }
    const data = response.data;
    const issueFields: {
      fieldName: string;
      fieldValue: string;
    }[] = [];
    if (!data.repository.issue) {
      return issueFields;
    }
    const projectItems: {
      __typename: string;
      field: {
        name: string;
      };
      user?: {
        login: string;
      };
      repository?: {
        name: string;
      };
      date?: string;
      name?: string;
      text?: string;
    }[] = data.repository.issue.projectItems.nodes[0].fieldValues.nodes;
    projectItems.forEach((item) => {
      issueFields.push({
        fieldName: item.field?.name ?? '',
        fieldValue:
          item.date ??
          item.name ??
          item.text ??
          item.repository?.name ??
          item.user?.login ??
          '',
      });
    });
    return issueFields;
  };
  fetchProjectItemByUrl = async (
    issueUrl: string,
    projectId?: string,
    onRequest?: () => void,
  ): Promise<ProjectItem | null> => {
    const { owner, repo, issueNumber } = this.extractIssueFromUrl(issueUrl);
    const graphql = `query GetIssueOrPullRequest($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      number
      title
      state
      stateReason
      url
      body
      createdAt
      updatedAt
      author {
        login
      }
      labels(first: ${PROJECT_ITEM_LABELS_FIRST}) {
        nodes {
          name
        }
      }
      assignees(first: ${PROJECT_ITEM_ASSIGNEES_FIRST}) {
        nodes {
          login
        }
      }
      repository {
        nameWithOwner
        isArchived
      }
      projectItems(first: 10) {
        nodes {
          id
          isArchived
          project {
            id
          }
          fieldValues(first: 10) {
            nodes {
              ... on ProjectV2ItemFieldTextValue {
                text
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldNumberValue {
                number
                id
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldDateValue {
                date
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                optionId
                updatedAt
                field {
                  ... on ProjectV2SingleSelectField {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldIterationValue {
                title
                field {
                  ... on ProjectV2IterationField {
                    name
                  }
                }
              }
            }
          }
        }
      }
    }
    pullRequest(number: $number) {
      number
      title
      state
      url
      body
      createdAt
      updatedAt
      author {
        login
      }
      labels(first: ${PROJECT_ITEM_LABELS_FIRST}) {
        nodes {
          name
        }
      }
      assignees(first: ${PROJECT_ITEM_ASSIGNEES_FIRST}) {
        nodes {
          login
        }
      }
      repository {
        nameWithOwner
        isArchived
      }
      closingIssuesReferences(first: 50) {
        nodes {
          url
        }
      }
      projectItems(first: 10) {
        nodes {
          id
          isArchived
          project {
            id
          }
          fieldValues(first: 10) {
            nodes {
              ... on ProjectV2ItemFieldTextValue {
                text
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldNumberValue {
                number
                id
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldDateValue {
                date
                field {
                  ... on ProjectV2Field {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                optionId
                updatedAt
                field {
                  ... on ProjectV2SingleSelectField {
                    name
                  }
                }
              }
              ... on ProjectV2ItemFieldIterationValue {
                title
                field {
                  ... on ProjectV2IterationField {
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
}`;
    const graphqlQuery = {
      query: graphql,
      variables: {
        owner: owner,
        repo: repo,
        number: issueNumber,
      },
    };
    type ContentNode = {
      number: number;
      title: string;
      state: string;
      stateReason?: string | null;
      url: string;
      body: string;
      createdAt: string;
      updatedAt: string;
      author: { login: string } | null;
      labels: { nodes: { name: string }[] };
      assignees: { nodes: { login: string }[] };
      repository: { nameWithOwner: string; isArchived: boolean };
      closingIssuesReferences?: { nodes: ({ url: string } | null)[] };
      projectItems: {
        nodes: {
          id: string;
          isArchived: boolean;
          project: { id: string } | null;
          fieldValues: {
            nodes: {
              text: string;
              number: number;
              date: string;
              name: string;
              optionId?: string;
              updatedAt?: string | null;
              field: {
                name: string;
              };
            }[];
          };
        }[];
      };
    };
    const response = await callWithRateLimitRetry(async () => {
      onRequest?.();
      const result = await postGithubGraphqlJson<{
        data?: {
          repository: {
            issue: ContentNode | null;
            pullRequest: ContentNode | null;
          } | null;
        };
        errors?: GraphqlError[];
      }>({
        ghToken: this.ghToken,
        query: graphqlQuery.query,
        variables: graphqlQuery.variables,
      });
      throwIfGraphqlRateLimitError(result);
      return result;
    });
    const hasNotFoundErrors =
      !!response.errors?.length &&
      response.errors.every((error) => error.type === 'NOT_FOUND');
    if (!response.data || (response.errors?.length && !hasNotFoundErrors)) {
      const errorMessages = response.errors
        ? response.errors.map((e) => e.message).join('; ')
        : 'no data field in response';
      throw new Error(
        `GitHub GraphQL API returned no data for fetchProjectItemByUrl: ${errorMessages}`,
      );
    }
    const data = response.data;
    if (!Object.prototype.hasOwnProperty.call(data, 'repository')) {
      throw new Error(
        'GitHub GraphQL API returned an invalid repository shape',
      );
    }
    if (data.repository === null) {
      return null;
    }
    if (
      typeof data.repository !== 'object' ||
      (!hasNotFoundErrors &&
        (!Object.prototype.hasOwnProperty.call(data.repository, 'issue') ||
          !Object.prototype.hasOwnProperty.call(
            data.repository,
            'pullRequest',
          )))
    ) {
      throw new Error('GitHub GraphQL API returned an invalid item shape');
    }
    const content = data.repository.issue ?? data.repository.pullRequest;
    if (!content) {
      return null;
    }
    const buildProjectItem = (
      itemId: string,
      customFields: ProjectItem['customFields'],
      isArchivedFromProject: boolean,
      statusUpdatedAt?: string,
    ): ProjectItem => ({
      id: itemId,
      nameWithOwner: content.repository.nameWithOwner,
      number: content.number,
      title: content.title,
      state: this.convertStrToState(content.state),
      url: content.url,
      body: content.body,
      labels: content.labels?.nodes?.map((l) => l.name) || [],
      assignees: content.assignees?.nodes?.map((a) => a.login) || [],
      createdAt: content.createdAt || new Date().toISOString(),
      updatedAt:
        content.updatedAt || content.createdAt || new Date().toISOString(),
      author: content.author?.login || '',
      closingIssueReferenceUrls:
        content.closingIssuesReferences?.nodes
          ?.filter((node): node is { url: string } => {
            if (node !== null) return true;
            console.warn(
              `GraphqlProjectItemRepository: skipping null closingIssuesReferences node from partial FORBIDDEN access. itemUrl: ${content.url}`,
            );
            return false;
          })
          .map((node) => node.url)
          .filter((url) => url.length > 0) || [],
      plainCrossRepoIssueReferenceUrls:
        this.extractPlainCrossRepoIssueReferenceUrls(content.body),
      isRepoArchived: content.repository.isArchived ?? false,
      isArchivedFromProject,
      stateReason: toStateReason(content.stateReason),
      customFields,
      statusUpdatedAt,
    });
    const projectItems = content.projectItems.nodes;
    const item = projectId
      ? projectItems.find((node) => node.project?.id === projectId)
      : projectItems[0];
    if (!item) {
      if (projectId) {
        const projectSideItemId = await this.findProjectSideItemIdByContentUrls(
          'fetchProjectItemByUrl',
          projectId,
          owner,
          repo,
          [issueUrl],
        );
        if (projectSideItemId !== null) {
          const [projectSideItem] = await this.fetchProjectItemsByIds([
            projectSideItemId,
          ]);
          if (projectSideItem) {
            return projectSideItem;
          }
        }
        console.warn(
          `No project item found for issue ${issueUrl} on project ${projectId}`,
        );
        return null;
      }
      return buildProjectItem('', [], false);
    }
    return buildProjectItem(
      item.id,
      item.fieldValues.nodes
        .filter((field) => !!field.field)
        .map((field) => ({
          name: field.field.name,
          value:
            field.name ??
            field.text ??
            field.number?.toString() ??
            field.date ??
            null,
          optionId: field.optionId,
        })),
      item.isArchived ?? false,
      statusFieldUpdatedAtOf(item.fieldValues.nodes),
    );
  };
  convertStrToState = (state: string): 'OPEN' | 'CLOSED' | 'MERGED' => {
    return state === 'MERGED'
      ? 'MERGED'
      : state === 'CLOSED'
        ? 'CLOSED'
        : state === 'OPEN'
          ? 'OPEN'
          : 'OPEN';
  };

  updateProjectField = async (
    projectId: string,
    fieldId: string,
    itemId: string,
    value:
      | { text: string }
      | { number: number }
      | { date: string }
      | { singleSelectOptionId: string },
  ): Promise<ProjectFieldWriteOutcome> => {
    const graphqlQuery = {
      query: `mutation {
      updateProjectV2ItemFieldValue(input: {
        projectId: "${projectId}"
        fieldId: "${fieldId}"
        itemId: "${itemId}"
        value: ${JSON.stringify(value).replace(/"([^"]+)":/g, '$1:')},
      }) {
        clientMutationId
        projectV2Item {
          id${PROJECT_V2_ITEM_FIELD_VALUES_FOR_WRITE_VERIFICATION_SELECTION}
        }
      }
    }`,
    };

    const requestStartedAtMs = this.getCurrentTimeMilliseconds();
    const requestStartedAt = new Date(requestStartedAtMs).toISOString();
    const overwriteBoundaryMs =
      Math.floor(requestStartedAtMs / 1000) * 1000 - 1000;
    const res = await postGithubGraphqlJson<{
      data?: {
        updateProjectV2ItemFieldValue: {
          clientMutationId: string;
          projectV2Item: ProjectV2ItemFieldValuesOnlyNode | null;
        };
      };
      errors?: GraphqlError[];
    }>({
      ghToken: this.ghToken,
      query: graphqlQuery.query,
    });
    throwIfGraphqlRateLimitError(res);
    if (res.errors) {
      if (res.errors.every((e) => e.type === 'FORBIDDEN')) {
        console.warn(
          `updateProjectField: FORBIDDEN for itemId ${itemId}, skipping. ${res.errors.map((e) => e.message).join('; ')}`,
        );
        return 'skipped';
      }
      if (
        res.errors.every(
          (e) => e.message === 'The item is archived and cannot be updated',
        )
      ) {
        console.warn(
          `updateProjectField: archived item for itemId ${itemId}, skipping.`,
        );
        return 'skipped';
      }
      throw new Error(
        `updateProjectField failed: projectId=${projectId}, fieldId=${fieldId}, itemId=${itemId}, value=${JSON.stringify(value)}\n${res.errors.map((e) => e.message).join('\n')}`,
      );
    }
    if (!res.data) {
      throw new Error(
        'GitHub GraphQL API returned no data for updateProjectField: no data field in response',
      );
    }
    const intendedValueString = projectFieldValueToIntendedValueString(value);
    const matchedFieldValueNode =
      res.data.updateProjectV2ItemFieldValue.projectV2Item?.fieldValues.nodes
        .filter((node) => !!node.field)
        .find((node) => node.field.id === fieldId);
    const actualValueString =
      matchedFieldValueNode === undefined
        ? null
        : projectFieldValueNodeToActualValueString(matchedFieldValueNode);
    if (actualValueString === null) {
      throw new ProjectFieldWriteVerificationError(
        itemId,
        fieldId,
        intendedValueString,
        null,
      );
    }
    if (actualValueString !== intendedValueString) {
      const actualValueUpdatedAt = matchedFieldValueNode?.updatedAt ?? null;
      if (
        actualValueUpdatedAt !== null &&
        Date.parse(actualValueUpdatedAt) >= overwriteBoundaryMs
      ) {
        console.warn(
          `updateProjectField: overwritten by another writer for itemId=${itemId}, fieldId=${fieldId}, intendedValue=${intendedValueString}, actualValue=${actualValueString}, actualValueUpdatedAt=${actualValueUpdatedAt}`,
        );
        return 'overwrittenByAnotherWriter';
      }
      throw new ProjectFieldWriteVerificationError(
        itemId,
        fieldId,
        intendedValueString,
        actualValueString,
        actualValueUpdatedAt,
        requestStartedAt,
      );
    }
    return 'applied';
  };

  clearProjectField = async (
    projectId: string,
    fieldId: string,
    itemId: string,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    const graphqlQuery = {
      query: `mutation {
      clearProjectV2ItemFieldValue(input: {
        projectId: "${projectId}"
        fieldId: "${fieldId}"
        itemId: "${itemId}"
      }) {
        clientMutationId
      }
    }`,
    };

    const res = await postGithubGraphqlJson<{
      data: {
        clearProjectV2ItemFieldValue: {
          clientMutationId: string;
        };
      };
      errors: GraphqlError[];
    }>({
      ghToken: this.ghToken,
      query: graphqlQuery.query,
    });
    throwIfGraphqlRateLimitError(res);
    if (res.errors) {
      if (
        res.errors.every(
          (e) => e.message === 'The item is archived and cannot be updated',
        )
      ) {
        console.warn(
          `clearProjectField: archived item for itemId ${itemId}, skipping.`,
        );
        return 'skipped';
      }
      throw new Error(res.errors.map((e) => e.message).join('\n'));
    }
  };
  updateProjectTextField = async (
    project: Project['id'],
    fieldId: string,
    issue: Issue['itemId'],
    text: string,
  ): Promise<ProjectFieldWriteOutcome | void> => {
    const outcome = await this.updateProjectField(project, fieldId, issue, {
      text,
    });
    if (outcome === 'skipped') return 'skipped';
  };

  removeItemFromProject = async (
    projectId: string,
    itemId: string,
  ): Promise<void> => {
    const graphqlQuery = {
      query: `mutation RemoveProjectV2Item($projectId: ID!, $itemId: ID!) {
        deleteProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
          clientMutationId
        }
      }`,
      variables: {
        projectId,
        itemId,
      },
    };

    const res = await postGithubGraphqlJson<{
      data: {
        deleteProjectV2Item: {
          clientMutationId: string;
        };
      };
      errors?: GraphqlError[];
    }>({
      ghToken: this.ghToken,
      query: graphqlQuery.query,
      variables: graphqlQuery.variables,
    });
    throwIfGraphqlRateLimitError(res);

    if (res.errors) {
      throw new Error(res.errors.map((e) => e.message).join('\n'));
    }
  };

  removeItemFromProjectByIssueUrl = async (
    issueUrl: string,
    projectId: string,
  ): Promise<void> => {
    const { owner, repo, issueNumber } = this.extractIssueFromUrl(issueUrl);
    const itemId = await this.fetchItemId(projectId, owner, repo, issueNumber);
    if (!itemId) {
      throw new Error(
        `Issue not found in project. URL: ${issueUrl}, Project ID: ${projectId}`,
      );
    }
    await this.removeItemFromProject(projectId, itemId);
  };

  addIssueToProject = async (
    projectId: string,
    issueUrl: string,
  ): Promise<string> => {
    const { owner, repo, issueNumber } = this.extractIssueFromUrl(issueUrl);
    const nodeIdQuery = {
      query: `query GetContentNodeId($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
          issueOrPullRequest(number: $number) {
            ... on Issue {
              id
            }
            ... on PullRequest {
              id
            }
          }
        }
      }`,
      variables: { owner, repo, number: issueNumber },
    };
    const nodeIdRes = await postGithubGraphqlJson<{
      data?: {
        repository: {
          issueOrPullRequest: {
            id: string;
          } | null;
        };
      };
      errors?: { message: string }[];
    }>({
      ghToken: this.ghToken,
      query: nodeIdQuery.query,
      variables: nodeIdQuery.variables,
    });
    throwIfGraphqlRateLimitError(nodeIdRes);
    if (nodeIdRes.errors) {
      throw new Error(nodeIdRes.errors.map((e) => e.message).join('\n'));
    }
    if (!nodeIdRes.data) {
      throw new Error(
        'GitHub GraphQL API returned no data for addIssueToProject: no data field in response',
      );
    }
    const contentId = nodeIdRes.data.repository.issueOrPullRequest?.id;
    if (!contentId) {
      throw new Error(`Content not found for url ${issueUrl}`);
    }

    const addQuery = {
      query: `mutation AddIssueToProject($projectId: ID!, $contentId: ID!) {
        addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
          item { id }
        }
      }`,
      variables: { projectId, contentId },
    };
    const addRes = await postGithubGraphqlJson<{
      data?: {
        addProjectV2ItemById: {
          item: { id: string };
        };
      };
      errors?: GraphqlError[];
    }>({
      ghToken: this.ghToken,
      query: addQuery.query,
      variables: addQuery.variables,
    });
    throwIfGraphqlRateLimitError(addRes);
    if (addRes.errors) {
      const isDuplicate = addRes.errors.some((e) =>
        e.message.includes('Content already exists in this project'),
      );
      if (isDuplicate) {
        const existingItemId = await this.fetchItemId(
          projectId,
          owner,
          repo,
          issueNumber,
        );
        if (!existingItemId) {
          throw new Error(
            `Content already exists in project ${projectId} but could not retrieve existing item id for ${issueUrl}`,
          );
        }
        return existingItemId;
      }
      throw new Error(addRes.errors.map((e) => e.message).join('\n'));
    }
    if (!addRes.data) {
      throw new Error(
        'GitHub GraphQL API returned no data for addIssueToProject: no data field in response',
      );
    }
    return addRes.data.addProjectV2ItemById.item.id;
  };
}
