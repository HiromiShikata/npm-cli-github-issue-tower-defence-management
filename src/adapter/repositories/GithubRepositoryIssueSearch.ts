import type { BackfillCandidateIssue } from '../../domain/usecases/selectBackfillIssueUrls';

type RepositoryIssueSearchPage = {
  issues: BackfillCandidateIssue[];
  hasNextPage: boolean;
  endCursor: string | null;
  remainingGraphqlRequestCount: number | null;
};

const recordOf = (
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

const stringOf = (value: unknown, description: string): string => {
  if (typeof value !== 'string') {
    throw new Error(
      `Unexpected GraphQL response: ${description} is not a string`,
    );
  }
  return value;
};

const nullableStringOf = (
  value: unknown,
  description: string,
): string | null => {
  if (value !== null && typeof value !== 'string') {
    throw new Error(
      `Unexpected GraphQL response: ${description} is not a string or null`,
    );
  }
  return value;
};

export const parseRepositoryIssueSearchPage = (
  data: unknown,
): RepositoryIssueSearchPage => {
  const root = recordOf(data, 'data');
  const search = recordOf(root.search, 'search');
  const pageInfo = recordOf(search.pageInfo, 'search.pageInfo');
  const rateLimit = recordOf(root.rateLimit, 'rateLimit');
  if (typeof pageInfo.hasNextPage !== 'boolean') {
    throw new Error(
      'Unexpected GraphQL response: search.pageInfo.hasNextPage is not a boolean',
    );
  }
  const endCursor = nullableStringOf(
    pageInfo.endCursor,
    'search.pageInfo.endCursor',
  );
  if (!Array.isArray(search.nodes)) {
    throw new Error(
      'Unexpected GraphQL response: search.nodes is not an array',
    );
  }
  const remaining = rateLimit.remaining;
  if (typeof remaining !== 'number') {
    throw new Error(
      'Unexpected GraphQL response: rateLimit.remaining is not a number',
    );
  }
  const issues = search.nodes.flatMap((node): BackfillCandidateIssue[] => {
    if (typeof node !== 'object' || node === null) {
      return [];
    }
    const fields = recordOf(node, 'search node');
    if (
      typeof fields.url !== 'string' ||
      !/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/.test(fields.url)
    ) {
      return [];
    }
    return [
      {
        url: fields.url,
        createdAt: stringOf(fields.createdAt, 'search node.createdAt'),
        updatedAt: nullableStringOf(fields.updatedAt, 'search node.updatedAt'),
      },
    ];
  });
  return {
    issues,
    hasNextPage: pageInfo.hasNextPage,
    endCursor,
    remainingGraphqlRequestCount: remaining,
  };
};

const searchQueryOf = (input: {
  owner: string;
  repo: string;
  cursor: string | null;
}): string => `query {
  search(query: ${JSON.stringify(`repo:${input.owner}/${input.repo} is:issue sort:updated-desc`)}, type: ISSUE, first: 100, after: ${input.cursor === null ? 'null' : JSON.stringify(input.cursor)}) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      ... on Issue {
        url
        createdAt
        updatedAt
      }
    }
  }
  rateLimit {
    remaining
  }
}`;

export const fetchRepositoryIssueSummariesUpdatedSince = async (input: {
  owner: string;
  repo: string;
  since: string;
  graphqlRateLimitFloor: number;
  initialRemainingGraphqlRequestCount?: number | null;
  fetchGraphql: (query: string) => Promise<unknown>;
}): Promise<{
  issues: BackfillCandidateIssue[];
  graphqlCallCount: number;
  stoppedForRateLimit: boolean;
  remainingGraphqlRequestCount: number | null;
}> => {
  const sinceMilliseconds = Date.parse(`${input.since}T00:00:00Z`);
  const issues: BackfillCandidateIssue[] = [];
  let cursor: string | null = null;
  let graphqlCallCount = 0;
  let remainingGraphqlRequestCount =
    input.initialRemainingGraphqlRequestCount ?? null;
  let stoppedForRateLimit = false;
  while (true) {
    if (
      remainingGraphqlRequestCount !== null &&
      remainingGraphqlRequestCount < input.graphqlRateLimitFloor
    ) {
      stoppedForRateLimit = true;
      remainingGraphqlRequestCount = null;
      break;
    }
    const page = parseRepositoryIssueSearchPage(
      await input.fetchGraphql(
        searchQueryOf({ owner: input.owner, repo: input.repo, cursor }),
      ),
    );
    graphqlCallCount++;
    remainingGraphqlRequestCount = page.remainingGraphqlRequestCount;
    let reachedSinceBoundary = false;
    for (const issue of page.issues) {
      if (
        issue.updatedAt !== null &&
        Date.parse(issue.updatedAt) < sinceMilliseconds
      ) {
        reachedSinceBoundary = true;
        break;
      }
      if (
        Date.parse(issue.createdAt) >= sinceMilliseconds ||
        (issue.updatedAt !== null &&
          Date.parse(issue.updatedAt) >= sinceMilliseconds)
      ) {
        issues.push(issue);
      }
    }
    if (reachedSinceBoundary || !page.hasNextPage) {
      break;
    }
    if (page.endCursor === null) {
      throw new Error(
        'GitHub GraphQL reported a next page without an end cursor',
      );
    }
    cursor = page.endCursor;
  }
  return {
    issues,
    graphqlCallCount,
    stoppedForRateLimit,
    remainingGraphqlRequestCount,
  };
};
