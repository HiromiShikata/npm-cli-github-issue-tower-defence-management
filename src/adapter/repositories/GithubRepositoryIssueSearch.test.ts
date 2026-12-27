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
  nodes: unknown[];
}) => ({
  search: {
    pageInfo: {
      hasNextPage: input.hasNextPage,
      endCursor: input.endCursor,
    },
    nodes: input.nodes,
  },
  rateLimit: { remaining: input.remaining },
});

describe('parseRepositoryIssueSearchPage', () => {
  test('parses issue nodes, pagination, and the remaining request count', () => {
    expect(
      parseRepositoryIssueSearchPage(
        pageOf({
          hasNextPage: true,
          endCursor: 'cursor-1',
          remaining: 123,
          nodes: [
            {
              url: issueUrlOf(1),
              createdAt: '2026-01-10T00:00:00Z',
              updatedAt: '2026-01-11T00:00:00Z',
            },
            {
              url: 'https://github.com/example-org/example-repo/pull/2',
              createdAt: '2026-01-10T00:00:00Z',
              updatedAt: '2026-01-11T00:00:00Z',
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
          updatedAt: '2026-01-11T00:00:00Z',
        },
      ],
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
  test('collects pages until the first old update and counts both requests', async () => {
    const responses = [
      pageOf({
        hasNextPage: true,
        endCursor: 'cursor-1',
        remaining: 100,
        nodes: [
          {
            url: issueUrlOf(1),
            createdAt: '2026-01-09T00:00:00Z',
            updatedAt: '2026-01-10T00:00:00Z',
          },
        ],
      }),
      pageOf({
        hasNextPage: false,
        endCursor: null,
        remaining: 99,
        nodes: [
          {
            url: issueUrlOf(2),
            createdAt: '2026-01-10T00:00:00Z',
            updatedAt: '2026-01-10T12:00:00Z',
          },
          {
            url: issueUrlOf(3),
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-09T23:59:59Z',
          },
          {
            url: issueUrlOf(4),
            createdAt: '2026-01-11T00:00:00Z',
            updatedAt: '2026-01-11T00:00:00Z',
          },
        ],
      }),
    ];
    const fetchedQueries: string[] = [];

    const result = await fetchRepositoryIssueSummariesUpdatedSince({
      owner: 'example-org',
      repo: 'example-repo',
      since: '2026-01-10',
      graphqlRateLimitFloor: 10,
      fetchGraphql: async (query: string) => {
        fetchedQueries.push(query);
        return responses.shift();
      },
    });

    expect({
      result,
      callCount: fetchedQueries.length,
      queries: fetchedQueries,
    }).toEqual({
      result: {
        issues: [
          {
            url: issueUrlOf(1),
            createdAt: '2026-01-09T00:00:00Z',
            updatedAt: '2026-01-10T00:00:00Z',
          },
          {
            url: issueUrlOf(2),
            createdAt: '2026-01-10T00:00:00Z',
            updatedAt: '2026-01-10T12:00:00Z',
          },
        ],
        graphqlCallCount: 2,
        stoppedForRateLimit: false,
        remainingGraphqlRequestCount: 99,
      },
      callCount: 2,
      queries: [
        expect.stringContaining('repo:example-org/example-repo is:issue'),
        expect.stringContaining(
          'repo:example-org/example-repo is:issue sort:updated-desc", type: ISSUE, first: 100, after: "cursor-1"',
        ),
      ],
    });
  });

  test('stops before the next page when the remaining count is below the floor', async () => {
    const fetchGraphql = jest.fn(async () =>
      pageOf({
        hasNextPage: true,
        endCursor: 'cursor-1',
        remaining: 9,
        nodes: [
          {
            url: issueUrlOf(1),
            createdAt: '2026-01-10T00:00:00Z',
            updatedAt: '2026-01-10T00:00:00Z',
          },
        ],
      }),
    );

    const result = await fetchRepositoryIssueSummariesUpdatedSince({
      owner: 'example-org',
      repo: 'example-repo',
      since: '2026-01-10',
      graphqlRateLimitFloor: 10,
      fetchGraphql,
    });

    expect(result.stoppedForRateLimit).toBe(true);
    expect(result.graphqlCallCount).toBe(1);
    expect(fetchGraphql).toHaveBeenCalledTimes(1);
  });

  test('applies the rate-limit floor before the first request and returns the last remaining count', async () => {
    const cases: {
      name: string;
      initialRemainingGraphqlRequestCount: number | null;
      responses: unknown[];
      expectedCallCount: number;
      expectedStoppedForRateLimit: boolean;
      expectedRemainingGraphqlRequestCount: number | null;
    }[] = [
      {
        name: 'stops when the initial count is below the floor',
        initialRemainingGraphqlRequestCount: 9,
        responses: [],
        expectedCallCount: 0,
        expectedStoppedForRateLimit: true,
        expectedRemainingGraphqlRequestCount: null,
      },
      {
        name: 'makes the first request when the initial count is at the floor',
        initialRemainingGraphqlRequestCount: 10,
        responses: [
          pageOf({
            hasNextPage: false,
            endCursor: null,
            remaining: 8,
            nodes: [],
          }),
        ],
        expectedCallCount: 1,
        expectedStoppedForRateLimit: false,
        expectedRemainingGraphqlRequestCount: 8,
      },
    ];

    for (const testCase of cases) {
      const responses = [...testCase.responses];
      const fetchGraphql = jest.fn(async () => responses.shift());

      const result = await fetchRepositoryIssueSummariesUpdatedSince({
        owner: 'example-org',
        repo: 'example-repo',
        since: '2026-01-10',
        graphqlRateLimitFloor: 10,
        initialRemainingGraphqlRequestCount:
          testCase.initialRemainingGraphqlRequestCount,
        fetchGraphql,
      });

      expect({
        name: testCase.name,
        callCount: fetchGraphql.mock.calls.length,
        stoppedForRateLimit: result.stoppedForRateLimit,
        remainingGraphqlRequestCount: result.remainingGraphqlRequestCount,
      }).toEqual({
        name: testCase.name,
        callCount: testCase.expectedCallCount,
        stoppedForRateLimit: testCase.expectedStoppedForRateLimit,
        remainingGraphqlRequestCount:
          testCase.expectedRemainingGraphqlRequestCount,
      });
    }
  });
});
