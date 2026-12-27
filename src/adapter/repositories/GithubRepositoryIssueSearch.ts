import type { BackfillCandidateIssue } from '../../domain/usecases/selectBackfillIssueUrls';

type RepositoryIssueSearchPage = {
  issues: RepositoryIssue[];
  issueCount: number;
  hasNextPage: boolean;
  endCursor: string | null;
  remainingGraphqlRequestCount: number | null;
};

type RepositoryIssue = BackfillCandidateIssue & {
  projectIds: string[];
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
  const issueCount = search.issueCount;
  if (typeof issueCount !== 'number') {
    throw new Error(
      'Unexpected GraphQL response: search.issueCount is not a number',
    );
  }
  const issues = search.nodes.flatMap((node): RepositoryIssue[] => {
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
    const projectItems =
      fields.projectItems === null || fields.projectItems === undefined
        ? { nodes: [] }
        : recordOf(fields.projectItems, 'search node.projectItems');
    if (!Array.isArray(projectItems.nodes)) {
      throw new Error(
        'Unexpected GraphQL response: search node.projectItems.nodes is not an array',
      );
    }
    return [
      {
        url: fields.url,
        createdAt: stringOf(fields.createdAt, 'search node.createdAt'),
        updatedAt: nullableStringOf(fields.updatedAt, 'search node.updatedAt'),
        projectIds: projectItems.nodes.flatMap((projectItem) => {
          if (typeof projectItem !== 'object' || projectItem === null) {
            return [];
          }
          const projectValue = recordOf(
            projectItem,
            'search node.projectItems node',
          ).project;
          if (typeof projectValue !== 'object' || projectValue === null) {
            return [];
          }
          const project = recordOf(
            projectValue,
            'search node.projectItems node.project',
          );
          return typeof project.id === 'string' ? [project.id] : [];
        }),
      },
    ];
  });
  return {
    issues,
    issueCount,
    hasNextPage: pageInfo.hasNextPage,
    endCursor,
    remainingGraphqlRequestCount: remaining,
  };
};

const searchQueryOf = (input: {
  owner: string;
  cursor: string | null;
  updatedRange: string;
}): string => `query {
  search(query: ${JSON.stringify(`user:${input.owner} is:issue updated:${input.updatedRange} sort:updated-desc`)}, type: ISSUE, first: 100, after: ${input.cursor === null ? 'null' : JSON.stringify(input.cursor)}) {
    issueCount
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      ... on Issue {
        url
        createdAt
        updatedAt
        projectItems(first: 20) {
          nodes {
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

const sixHourWindowsOf = (day: string): string[] => [
  `${day}T00:00:00Z..${day}T05:59:59Z`,
  `${day}T06:00:00Z..${day}T11:59:59Z`,
  `${day}T12:00:00Z..${day}T17:59:59Z`,
  `${day}T18:00:00Z..${day}T23:59:59Z`,
];

const dayOf = (milliseconds: number): string =>
  new Date(milliseconds).toISOString().slice(0, 10);

export const fetchOwnerIssueSummariesUpdatedSince = async (input: {
  owner: string;
  projectId: string;
  since: string;
  until: string;
  graphqlRateLimitFloor: number;
  initialRemainingGraphqlRequestCount?: number | null;
  fetchGraphql: (query: string) => Promise<unknown>;
}): Promise<{
  issues: BackfillCandidateIssue[];
  graphqlCallCount: number;
  stoppedForRateLimit: boolean;
  remainingGraphqlRequestCount: number | null;
  truncatedWindows: string[];
}> => {
  const issues: BackfillCandidateIssue[] = [];
  let graphqlCallCount = 0;
  let remainingGraphqlRequestCount =
    input.initialRemainingGraphqlRequestCount ?? null;
  let stoppedForRateLimit = false;
  const truncatedWindows: string[] = [];
  const sinceMilliseconds = Date.parse(`${input.since}T00:00:00Z`);
  const untilMilliseconds = Date.parse(`${input.until}T00:00:00Z`);

  const searchRange = async (updatedRange: string): Promise<boolean> => {
    let cursor: string | null = null;
    let nodesRead = 0;
    let issueCount: number;
    while (true) {
      if (
        remainingGraphqlRequestCount !== null &&
        remainingGraphqlRequestCount < input.graphqlRateLimitFloor
      ) {
        stoppedForRateLimit = true;
        return false;
      }
      const page = parseRepositoryIssueSearchPage(
        await input.fetchGraphql(
          searchQueryOf({
            owner: input.owner,
            cursor,
            updatedRange,
          }),
        ),
      );
      graphqlCallCount++;
      remainingGraphqlRequestCount = page.remainingGraphqlRequestCount;
      nodesRead += page.issues.length;
      issueCount = page.issueCount;
      for (const issue of page.issues) {
        if (issue.projectIds.includes(input.projectId)) {
          issues.push({
            url: issue.url,
            createdAt: issue.createdAt,
            updatedAt: issue.updatedAt,
          });
        }
      }
      if (!page.hasNextPage) {
        break;
      }
      if (page.endCursor === null) {
        throw new Error(
          'GitHub GraphQL reported a next page without an end cursor',
        );
      }
      cursor = page.endCursor;
    }
    return issueCount > nodesRead;
  };

  for (
    let dayMilliseconds = sinceMilliseconds;
    dayMilliseconds <= untilMilliseconds;
    dayMilliseconds = Date.UTC(
      new Date(dayMilliseconds).getUTCFullYear(),
      new Date(dayMilliseconds).getUTCMonth(),
      new Date(dayMilliseconds).getUTCDate() + 1,
    )
  ) {
    const day = dayOf(dayMilliseconds);
    const dayWasTruncated = await searchRange(`${day}..${day}`);
    if (stoppedForRateLimit) {
      break;
    }
    if (dayWasTruncated) {
      for (const window of sixHourWindowsOf(day)) {
        const windowWasTruncated = await searchRange(window);
        if (windowWasTruncated) {
          truncatedWindows.push(window);
        }
        if (stoppedForRateLimit) {
          break;
        }
      }
    }
    if (stoppedForRateLimit) {
      break;
    }
  }
  return {
    issues: [...new Map(issues.map((issue) => [issue.url, issue])).values()],
    graphqlCallCount,
    stoppedForRateLimit,
    remainingGraphqlRequestCount,
    truncatedWindows,
  };
};
