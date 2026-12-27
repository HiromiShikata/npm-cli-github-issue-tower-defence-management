import {
  fetchOwnerIssueSummariesUpdatedSince,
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

const issueNodeOf = (input: {
  number: number;
  projectIds: string[];
  owner?: string;
  updatedAt?: string | null;
}) => ({
  url: `https://github.com/${input.owner ?? 'example-org'}/example-repo/issues/${input.number}`,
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
      input: pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 1,
        nodes: [
          {
            url: issueUrlOf(1),
            createdAt: 1,
            updatedAt: '2026-01-10T00:00:00Z',
            projectItems: { nodes: [] },
          },
        ],
      }),
      message:
        'Unexpected GraphQL response: search node.createdAt is not a string',
    },
    {
      input: pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 1,
        nodes: [
          {
            url: issueUrlOf(1),
            createdAt: '2026-01-10T00:00:00Z',
            updatedAt: 1,
            projectItems: { nodes: [] },
          },
        ],
      }),
      message:
        'Unexpected GraphQL response: search node.updatedAt is not a string or null',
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

describe('fetchOwnerIssueSummariesUpdatedSince', () => {
  test('queries each day and reads two pages for each day', async () => {
    const responses = [
      pageOf({
        hasNextPage: true,
        endCursor: 'day-one',
        remaining: 100,
        issueCount: 2,
        nodes: [issueNodeOf({ number: 1, projectIds: ['PVT_example_1'] })],
      }),
      pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 99,
        issueCount: 2,
        nodes: [issueNodeOf({ number: 2, projectIds: ['PVT_example_1'] })],
      }),
      pageOf({
        hasNextPage: true,
        endCursor: 'day-two',
        remaining: 98,
        issueCount: 2,
        nodes: [issueNodeOf({ number: 3, projectIds: ['PVT_example_1'] })],
      }),
      pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 97,
        issueCount: 2,
        nodes: [issueNodeOf({ number: 4, projectIds: ['PVT_example_1'] })],
      }),
    ];
    const queries: string[] = [];
    const result = await fetchOwnerIssueSummariesUpdatedSince({
      owner: 'example-org',
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-11',
      graphqlRateLimitFloor: 10,
      fetchGraphql: async (query: string) => {
        queries.push(query);
        return responses.shift();
      },
    });
    expect(result.issues.map((issue) => issue.url)).toEqual([
      issueUrlOf(1),
      issueUrlOf(2),
      issueUrlOf(3),
      issueUrlOf(4),
    ]);
    expect(result.graphqlCallCount).toBe(4);
    expect(queries[0]).toContain(
      'user:example-org is:issue updated:2026-01-10..2026-01-10 sort:updated-desc',
    );
    expect(queries[1]).toContain('after: "day-one"');
    expect(queries[2]).toContain(
      'user:example-org is:issue updated:2026-01-11..2026-01-11 sort:updated-desc',
    );
    expect(queries[3]).toContain('after: "day-two"');
  });

  test('drops issues without the target project and keeps one among several project items', async () => {
    const result = await fetchOwnerIssueSummariesUpdatedSince({
      owner: 'example-org',
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-10',
      graphqlRateLimitFloor: 10,
      fetchGraphql: async () =>
        pageOf({
          hasNextPage: false,
          endCursor: null,
          remaining: 90,
          nodes: [
            issueNodeOf({ number: 1, projectIds: ['PVT_other'] }),
            issueNodeOf({
              number: 2,
              projectIds: ['PVT_other', 'PVT_example_1', 'PVT_third'],
            }),
          ],
        }),
    });
    expect(result.issues.map((issue) => issue.url)).toEqual([issueUrlOf(2)]);
  });

  test('splits a crowded day into four six-hour windows', async () => {
    const queries: string[] = [];
    const result = await fetchOwnerIssueSummariesUpdatedSince({
      owner: 'example-org',
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-10',
      graphqlRateLimitFloor: 10,
      fetchGraphql: async (query: string) => {
        queries.push(query);
        return pageOf({
          hasNextPage: false,
          endCursor: null,
          remaining: 90,
          issueCount: queries.length === 1 ? 5 : 1,
          nodes: [
            issueNodeOf({
              number: queries.length,
              projectIds: ['PVT_example_1'],
            }),
          ],
        });
      },
    });
    expect(result.graphqlCallCount).toBe(5);
    expect(queries.slice(1)).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'updated:2026-01-10T00:00:00Z..2026-01-10T05:59:59Z',
        ),
        expect.stringContaining(
          'updated:2026-01-10T06:00:00Z..2026-01-10T11:59:59Z',
        ),
        expect.stringContaining(
          'updated:2026-01-10T12:00:00Z..2026-01-10T17:59:59Z',
        ),
        expect.stringContaining(
          'updated:2026-01-10T18:00:00Z..2026-01-10T23:59:59Z',
        ),
      ]),
    );
  });

  test('records a six-hour window that remains truncated', async () => {
    let requestCount = 0;
    const result = await fetchOwnerIssueSummariesUpdatedSince({
      owner: 'example-org',
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-10',
      graphqlRateLimitFloor: 10,
      fetchGraphql: async () => {
        requestCount += 1;
        return pageOf({
          hasNextPage: false,
          endCursor: null,
          remaining: 90,
          issueCount: requestCount === 1 || requestCount === 2 ? 5 : 1,
          nodes: [
            issueNodeOf({
              number: requestCount,
              projectIds: ['PVT_example_1'],
            }),
          ],
        });
      },
    });
    expect(result.truncatedWindows).toEqual([
      '2026-01-10T00:00:00Z..2026-01-10T05:59:59Z',
    ]);
  });

  test('stops before the first request when initial quota is below the floor', async () => {
    const fetchGraphql = jest.fn();
    const result = await fetchOwnerIssueSummariesUpdatedSince({
      owner: 'example-org',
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
      truncatedWindows: [],
    });
    expect(fetchGraphql).not.toHaveBeenCalled();
  });

  test('stops between days when the last response is below the floor', async () => {
    const fetchGraphql = jest.fn(async () =>
      pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 9,
        nodes: [issueNodeOf({ number: 1, projectIds: ['PVT_example_1'] })],
      }),
    );
    const result = await fetchOwnerIssueSummariesUpdatedSince({
      owner: 'example-org',
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-11',
      graphqlRateLimitFloor: 10,
      fetchGraphql,
    });
    expect(result.stoppedForRateLimit).toBe(true);
    expect(result.graphqlCallCount).toBe(1);
    expect(fetchGraphql).toHaveBeenCalledTimes(1);
  });

  test('returns the last known remaining request count', async () => {
    const result = await fetchOwnerIssueSummariesUpdatedSince({
      owner: 'example-org',
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-10',
      graphqlRateLimitFloor: 10,
      fetchGraphql: async () =>
        pageOf({
          hasNextPage: false,
          endCursor: null,
          remaining: 73,
          nodes: [],
        }),
    });
    expect(result.remainingGraphqlRequestCount).toBe(73);
  });
});
