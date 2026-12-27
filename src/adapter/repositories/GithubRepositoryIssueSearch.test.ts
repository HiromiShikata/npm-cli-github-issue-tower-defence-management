import {
  fetchRepositoryIssueSummariesUpdatedSince,
  parseRepositoryIssueSearchPage,
} from './GithubRepositoryIssueSearch';

const issueUrlOf = (issueNumber: number): string =>
  `https://github.com/example-org/example-repo/issues/${issueNumber}`;

const pageOf = (input: {
  hasNextPage: boolean;
  endCursor: string | null;
  remaining: number;
  issueCount?: number;
  nodes: unknown[];
}) => ({
  search: {
    issueCount: input.issueCount ?? input.nodes.length,
    pageInfo: { hasNextPage: input.hasNextPage, endCursor: input.endCursor },
    nodes: input.nodes,
  },
  rateLimit: { remaining: input.remaining },
});

const fetchRepositoryIssueSummariesUpdatedSinceForProjectAndDayWindows =
  fetchRepositoryIssueSummariesUpdatedSince;

const issueNodeOf = (input: {
  number: number;
  projectIds: string[];
  updatedAt?: string | null;
}) => ({
  url: issueUrlOf(input.number),
  createdAt: '2026-01-10T00:00:00Z',
  updatedAt: input.updatedAt ?? '2026-01-10T00:00:00Z',
  projectItems: { nodes: input.projectIds.map((id) => ({ project: { id } })) },
});

describe('parseRepositoryIssueSearchPage', () => {
  const parserErrorCases: Array<{ input: unknown; message: string }> = [
    {
      input: null,
      message: 'Unexpected GraphQL response: data is not an object',
    },
    {
      input: 'not an object',
      message: 'Unexpected GraphQL response: data is not an object',
    },
    {
      input: {},
      message: 'Unexpected GraphQL response: search is not an object',
    },
    {
      input: { search: null },
      message: 'Unexpected GraphQL response: search is not an object',
    },
    {
      input: { search: {} },
      message: 'Unexpected GraphQL response: search.pageInfo is not an object',
    },
    {
      input: { search: { pageInfo: null } },
      message: 'Unexpected GraphQL response: search.pageInfo is not an object',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: 'not a boolean', endCursor: null },
        },
        rateLimit: { remaining: 1 },
      },
      message:
        'Unexpected GraphQL response: search.pageInfo.hasNextPage is not a boolean',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: 1 },
          nodes: [],
          issueCount: 0,
        },
        rateLimit: { remaining: 1 },
      },
      message:
        'Unexpected GraphQL response: search.pageInfo.endCursor is not a string or null',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: 'not an array',
          issueCount: 0,
        },
        rateLimit: { remaining: 1 },
      },
      message: 'Unexpected GraphQL response: search.nodes is not an array',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              url: issueUrlOf(1),
              createdAt: '2026-01-10T00:00:00Z',
              updatedAt: '2026-01-10T00:00:00Z',
              projectItems: { nodes: 'not an array' },
            },
          ],
          issueCount: 1,
        },
        rateLimit: { remaining: 1 },
      },
      message:
        'Unexpected GraphQL response: search node.projectItems.nodes is not an array',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              url: issueUrlOf(1),
              createdAt: '2026-01-10T00:00:00Z',
              updatedAt: '2026-01-10T00:00:00Z',
              projectItems: 'not an object',
            },
          ],
          issueCount: 1,
        },
        rateLimit: { remaining: 1 },
      },
      message:
        'Unexpected GraphQL response: search node.projectItems is not an object',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
          issueCount: 0,
        },
      },
      message: 'Unexpected GraphQL response: rateLimit is not an object',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
          issueCount: 0,
        },
        rateLimit: { remaining: 'not a number' },
      },
      message:
        'Unexpected GraphQL response: rateLimit.remaining is not a number',
    },
    {
      input: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
          issueCount: 'not a number',
        },
        rateLimit: { remaining: 1 },
      },
      message: 'Unexpected GraphQL response: search.issueCount is not a number',
    },
  ];

  test.each(parserErrorCases)('rejects $message', ({ input, message }) => {
    expect(() => parseRepositoryIssueSearchPage(input)).toThrow(message);
  });

  test('parses issue nodes, project ids, issue count, pagination, and remaining count', () => {
    expect(
      parseRepositoryIssueSearchPage(
        pageOf({
          hasNextPage: true,
          endCursor: 'cursor-1',
          remaining: 123,
          issueCount: 7,
          nodes: [
            issueNodeOf({
              number: 1,
              projectIds: ['PVT_example_1', 'PVT_other'],
            }),
            {
              url: 'https://github.com/example-org/example-repo/pull/2',
              createdAt: '2026-01-10T00:00:00Z',
              updatedAt: '2026-01-11T00:00:00Z',
              projectItems: { nodes: [] },
            },
            { title: 'not an issue node' },
          ],
        }),
      ),
    ).toEqual({
      issues: [
        {
          url: issueUrlOf(1),
          createdAt: '2026-01-10T00:00:00Z',
          updatedAt: '2026-01-10T00:00:00Z',
          projectIds: ['PVT_example_1', 'PVT_other'],
        },
      ],
      issueCount: 7,
      hasNextPage: true,
      endCursor: 'cursor-1',
      remainingGraphqlRequestCount: 123,
    });
  });

  test('rejects a response with the required search shape missing', () => {
    expect(() => parseRepositoryIssueSearchPage({ search: [] })).toThrow(Error);
  });
});

describe('fetchRepositoryIssueSummariesUpdatedSince', () => {
  test('searches one window per day, reads two pages, filters by project, and removes duplicate urls', async () => {
    const responses = [
      pageOf({
        hasNextPage: true,
        endCursor: 'cursor-1',
        remaining: 100,
        nodes: [issueNodeOf({ number: 1, projectIds: ['PVT_example_1'] })],
      }),
      pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 99,
        nodes: [
          issueNodeOf({ number: 2, projectIds: ['PVT_other'] }),
          issueNodeOf({
            number: 1,
            projectIds: ['PVT_example_1', 'PVT_other'],
          }),
        ],
      }),
      pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 98,
        nodes: [issueNodeOf({ number: 3, projectIds: ['PVT_example_1'] })],
      }),
    ];
    const fetchedQueries: string[] = [];

    const result =
      await fetchRepositoryIssueSummariesUpdatedSinceForProjectAndDayWindows({
        owner: 'example-org',
        repo: 'example-repo',
        projectId: 'PVT_example_1',
        since: '2026-01-10',
        until: '2026-01-11',
        graphqlRateLimitFloor: 10,
        fetchGraphql: async (query: string) => {
          fetchedQueries.push(query);
          return responses.shift();
        },
      });

    expect(result).toEqual({
      issues: [
        {
          url: issueUrlOf(1),
          createdAt: '2026-01-10T00:00:00Z',
          updatedAt: '2026-01-10T00:00:00Z',
        },
        {
          url: issueUrlOf(3),
          createdAt: '2026-01-10T00:00:00Z',
          updatedAt: '2026-01-10T00:00:00Z',
        },
      ],
      graphqlCallCount: 3,
      stoppedForRateLimit: false,
      remainingGraphqlRequestCount: 98,
      truncatedDays: [],
    });
    expect(fetchedQueries[0]).toContain(
      'repo:example-org/example-repo is:issue updated:2026-01-10..2026-01-10 sort:updated-desc',
    );
    expect(fetchedQueries[1]).toContain('after: "cursor-1"');
    expect(fetchedQueries[2]).toContain(
      'repo:example-org/example-repo is:issue updated:2026-01-11..2026-01-11 sort:updated-desc',
    );
  });

  test('reports a day whose issue count exceeds the nodes read', async () => {
    const fetchGraphql = jest.fn(async () =>
      pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 90,
        issueCount: 3,
        nodes: [issueNodeOf({ number: 1, projectIds: ['PVT_example_1'] })],
      }),
    );
    const result =
      await fetchRepositoryIssueSummariesUpdatedSinceForProjectAndDayWindows({
        owner: 'example-org',
        repo: 'example-repo',
        projectId: 'PVT_example_1',
        since: '2026-01-10',
        until: '2026-01-10',
        graphqlRateLimitFloor: 10,
        fetchGraphql,
      });
    expect(result.truncatedDays).toEqual(['2026-01-10']);
  });

  test('stops before a request when the known remaining count is below the floor', async () => {
    const fetchGraphql = jest.fn();
    const result =
      await fetchRepositoryIssueSummariesUpdatedSinceForProjectAndDayWindows({
        owner: 'example-org',
        repo: 'example-repo',
        projectId: 'PVT_example_1',
        since: '2026-01-10',
        until: '2026-01-11',
        graphqlRateLimitFloor: 10,
        initialRemainingGraphqlRequestCount: 9,
        fetchGraphql,
      });
    expect(result).toEqual({
      issues: [],
      graphqlCallCount: 0,
      stoppedForRateLimit: true,
      remainingGraphqlRequestCount: 9,
      truncatedDays: [],
    });
    expect(fetchGraphql).not.toHaveBeenCalled();
  });

  test('stops before the next page when the response remaining count is below the floor', async () => {
    const fetchGraphql = jest.fn(async () =>
      pageOf({
        hasNextPage: true,
        endCursor: 'cursor-1',
        remaining: 9,
        nodes: [issueNodeOf({ number: 1, projectIds: ['PVT_example_1'] })],
      }),
    );
    const result =
      await fetchRepositoryIssueSummariesUpdatedSinceForProjectAndDayWindows({
        owner: 'example-org',
        repo: 'example-repo',
        projectId: 'PVT_example_1',
        since: '2026-01-10',
        until: '2026-01-10',
        graphqlRateLimitFloor: 10,
        fetchGraphql,
      });
    expect(result.stoppedForRateLimit).toBe(true);
    expect(result.graphqlCallCount).toBe(1);
    expect(fetchGraphql).toHaveBeenCalledTimes(1);
  });

  test('rejects a next page without an end cursor', async () => {
    await expect(
      fetchRepositoryIssueSummariesUpdatedSinceForProjectAndDayWindows({
        owner: 'example-org',
        repo: 'example-repo',
        projectId: 'PVT_example_1',
        since: '2026-01-10',
        until: '2026-01-10',
        graphqlRateLimitFloor: 10,
        fetchGraphql: async () =>
          pageOf({
            hasNextPage: true,
            endCursor: null,
            remaining: 100,
            nodes: [],
          }),
      }),
    ).rejects.toThrow(
      'GitHub GraphQL reported a next page without an end cursor',
    );
  });
});
