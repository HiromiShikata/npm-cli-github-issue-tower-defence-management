import type { StatusTransitionRecord } from '../../domain/entities/StatusTransition';
import type {
  FetchedIssueStatusTransitions,
  IssueStatusTransitionRepository,
} from '../../domain/usecases/adapter-interfaces/IssueStatusTransitionRepository';

export type ParsedGithubIssueUrl = {
  owner: string;
  repo: string;
  number: number;
};

const GITHUB_ISSUE_URL_PATTERN =
  /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)$/;

export const parseGithubIssueUrl = (issueUrl: string): ParsedGithubIssueUrl => {
  const match = GITHUB_ISSUE_URL_PATTERN.exec(issueUrl);
  if (match === null) {
    throw new Error(`Not a GitHub issue URL: ${issueUrl}`);
  }
  return {
    owner: match[1],
    repo: match[2],
    number: Number(match[3]),
  };
};

type TimelinePage = {
  hasNextPage: boolean;
  endCursor: string | null;
  nodes: unknown[];
  remainingGraphqlRequestCount: number;
};

const asRecord = (
  value: unknown,
  description: string,
): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) {
    throw new Error(
      `Unexpected GraphQL response: ${description} is not an object`,
    );
  }
  return { ...value };
};

const asString = (value: unknown, description: string): string => {
  if (typeof value !== 'string') {
    throw new Error(
      `Unexpected GraphQL response: ${description} is not a string`,
    );
  }
  return value;
};

const parseTimelinePage = (data: unknown): TimelinePage => {
  const repository = asRecord(asRecord(data, 'data').repository, 'repository');
  const issue = asRecord(repository.issue, 'issue');
  const timelineItems = asRecord(issue.timelineItems, 'timelineItems');
  const pageInfo = asRecord(timelineItems.pageInfo, 'pageInfo');
  const rateLimit = asRecord(asRecord(data, 'data').rateLimit, 'rateLimit');
  if (!Array.isArray(timelineItems.nodes)) {
    throw new Error(
      'Unexpected GraphQL response: timelineItems.nodes is not an array',
    );
  }
  if (typeof pageInfo.hasNextPage !== 'boolean') {
    throw new Error(
      'Unexpected GraphQL response: pageInfo.hasNextPage is not a boolean',
    );
  }
  if (typeof rateLimit.remaining !== 'number') {
    throw new Error(
      'Unexpected GraphQL response: rateLimit.remaining is not a number',
    );
  }
  return {
    hasNextPage: pageInfo.hasNextPage,
    endCursor:
      pageInfo.endCursor === null
        ? null
        : asString(pageInfo.endCursor, 'pageInfo.endCursor'),
    nodes: timelineItems.nodes,
    remainingGraphqlRequestCount: rateLimit.remaining,
  };
};

const isNodeOfProject = (node: unknown, projectId: string): boolean => {
  const fields = asRecord(node, 'timeline node');
  const project = asRecord(fields.project, 'project');
  return asString(project.id, 'project.id') === projectId;
};

const statusTransitionOfNode = (
  node: unknown,
  issueUrl: string,
): StatusTransitionRecord => {
  const fields = asRecord(node, 'timeline node');
  return {
    issueUrl,
    fromStatus: asString(fields.previousStatus, 'previousStatus'),
    toStatus: asString(fields.status, 'status'),
    transitionedAt: asString(fields.createdAt, 'createdAt'),
  };
};

const buildTimelineQuery = (input: {
  owner: string;
  repo: string;
  issueNumber: number;
  cursor: string | null;
}): string => {
  const afterClause =
    input.cursor === null ? '' : `, after: ${JSON.stringify(input.cursor)}`;
  return `query {
  repository(owner: ${JSON.stringify(input.owner)}, name: ${JSON.stringify(input.repo)}) {
    issue(number: ${input.issueNumber}) {
      timelineItems(first: 100, itemTypes: [PROJECT_V2_ITEM_STATUS_CHANGED_EVENT]${afterClause}) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          ... on ProjectV2ItemStatusChangedEvent {
            createdAt
            previousStatus
            status
            project {
              id
            }
          }
        }
      }
    }
  }
  rateLimit {
    remaining
  }
}`;
};

export class GithubIssueStatusTransitionRepository implements IssueStatusTransitionRepository {
  constructor(
    private readonly dependencies: {
      owner: string;
      repo: string;
      fetchGraphql: (query: string) => Promise<unknown>;
    },
  ) {}

  fetchStatusTransitionsOfIssue = async (
    issueUrl: string,
    projectId: string,
  ): Promise<FetchedIssueStatusTransitions> => {
    const { owner, repo, number } = parseGithubIssueUrl(issueUrl);
    if (owner !== this.dependencies.owner || repo !== this.dependencies.repo) {
      throw new Error(
        `Issue ${issueUrl} does not belong to ${this.dependencies.owner}/${this.dependencies.repo}`,
      );
    }
    const transitions: StatusTransitionRecord[] = [];
    let cursor: string | null = null;
    let page: TimelinePage;
    do {
      const data = await this.dependencies.fetchGraphql(
        buildTimelineQuery({
          owner,
          repo,
          issueNumber: number,
          cursor,
        }),
      );
      page = parseTimelinePage(data);
      transitions.push(
        ...page.nodes
          .filter((node) => isNodeOfProject(node, projectId))
          .map((node) => statusTransitionOfNode(node, issueUrl)),
      );
      cursor = page.endCursor;
      if (page.hasNextPage && cursor === null) {
        throw new Error(
          `GitHub GraphQL reported a next page without an end cursor for ${issueUrl}`,
        );
      }
    } while (page.hasNextPage);
    return {
      transitions,
      remainingGraphqlRequestCount: page.remainingGraphqlRequestCount,
    };
  };
}
