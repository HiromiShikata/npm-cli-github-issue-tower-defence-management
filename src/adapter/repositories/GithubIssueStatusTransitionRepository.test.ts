import type { StatusTransitionRecord } from '../../domain/entities/StatusTransition';
import { GithubIssueStatusTransitionRepository } from './GithubIssueStatusTransitionRepository';

const owner = 'example-owner';
const repo = 'example-repo';
const issueNumber = 42;
const issueUrl = `https://github.com/${owner}/${repo}/issues/${issueNumber}`;

const projectId = 'PVT_example_1';
const otherProjectId = 'PVT_example_2';

type FakeNode = {
  createdAt: string;
  previousStatus: string;
  status: string;
  project: { id: string };
};

type FakePage = {
  hasNextPage: boolean;
  endCursor: string | null;
  nodes: FakeNode[];
  remaining: number;
};

const node = (
  createdAt: string,
  previousStatus: string,
  status: string,
  nodeProjectId: string = projectId,
): FakeNode => ({
  createdAt,
  previousStatus,
  status,
  project: { id: nodeProjectId },
});

const toGraphqlData = (page: FakePage): unknown => ({
  repository: {
    issue: {
      timelineItems: {
        pageInfo: { hasNextPage: page.hasNextPage, endCursor: page.endCursor },
        nodes: page.nodes,
      },
    },
  },
  rateLimit: { remaining: page.remaining },
});

const expectedRecord = (
  transitionedAt: string,
  fromStatus: string,
  toStatus: string,
): StatusTransitionRecord => ({
  issueUrl,
  fromStatus,
  toStatus,
  transitionedAt,
});

const firstNode = node('2026-01-05T10:00:00Z', 'Awaiting Owner', 'Preparation');
const secondNode = node(
  '2026-01-05T11:00:00Z',
  'Preparation',
  'Awaiting Owner',
);
const thirdNode = node('2026-01-06T09:00:00Z', 'Awaiting Owner', 'Done');
const otherProjectNode = node(
  '2026-01-05T12:00:00Z',
  'Preparation',
  'Done',
  otherProjectId,
);

const issueNumbersOf = (query: string): string[] =>
  [...query.matchAll(/number:\s*(\d+)/g)].map((match) => match[1]);

const cases: {
  name: string;
  pages: FakePage[];
  expectedRecords: StatusTransitionRecord[];
  expectedRemaining: number;
}[] = [
  {
    name: 'a single page yields its records and its rate limit',
    pages: [
      {
        hasNextPage: false,
        endCursor: null,
        nodes: [firstNode, secondNode],
        remaining: 4990,
      },
    ],
    expectedRecords: [
      expectedRecord('2026-01-05T10:00:00Z', 'Awaiting Owner', 'Preparation'),
      expectedRecord('2026-01-05T11:00:00Z', 'Preparation', 'Awaiting Owner'),
    ],
    expectedRemaining: 4990,
  },
  {
    name: 'two pages yield the records of both pages in order and the last rate limit',
    pages: [
      {
        hasNextPage: true,
        endCursor: 'cursor-page-1',
        nodes: [firstNode, secondNode],
        remaining: 4990,
      },
      {
        hasNextPage: false,
        endCursor: null,
        nodes: [thirdNode],
        remaining: 4988,
      },
    ],
    expectedRecords: [
      expectedRecord('2026-01-05T10:00:00Z', 'Awaiting Owner', 'Preparation'),
      expectedRecord('2026-01-05T11:00:00Z', 'Preparation', 'Awaiting Owner'),
      expectedRecord('2026-01-06T09:00:00Z', 'Awaiting Owner', 'Done'),
    ],
    expectedRemaining: 4988,
  },
  {
    name: 'an empty page in the middle does not stop pagination',
    pages: [
      {
        hasNextPage: true,
        endCursor: 'cursor-page-1',
        nodes: [firstNode],
        remaining: 4991,
      },
      {
        hasNextPage: true,
        endCursor: 'cursor-page-2',
        nodes: [],
        remaining: 4990,
      },
      {
        hasNextPage: false,
        endCursor: null,
        nodes: [thirdNode],
        remaining: 4989,
      },
    ],
    expectedRecords: [
      expectedRecord('2026-01-05T10:00:00Z', 'Awaiting Owner', 'Preparation'),
      expectedRecord('2026-01-06T09:00:00Z', 'Awaiting Owner', 'Done'),
    ],
    expectedRemaining: 4989,
  },
  {
    name: 'an issue without status changes yields no records',
    pages: [
      {
        hasNextPage: false,
        endCursor: null,
        nodes: [],
        remaining: 4900,
      },
    ],
    expectedRecords: [],
    expectedRemaining: 4900,
  },
  {
    name: 'an event of another project is excluded and the events of the requested project are kept in order',
    pages: [
      {
        hasNextPage: false,
        endCursor: null,
        nodes: [firstNode, otherProjectNode, secondNode],
        remaining: 4970,
      },
    ],
    expectedRecords: [
      expectedRecord('2026-01-05T10:00:00Z', 'Awaiting Owner', 'Preparation'),
      expectedRecord('2026-01-05T11:00:00Z', 'Preparation', 'Awaiting Owner'),
    ],
    expectedRemaining: 4970,
  },
  {
    name: 'events of another project on a later page are excluded while pagination continues',
    pages: [
      {
        hasNextPage: true,
        endCursor: 'cursor-page-1',
        nodes: [firstNode],
        remaining: 4990,
      },
      {
        hasNextPage: true,
        endCursor: 'cursor-page-2',
        nodes: [otherProjectNode, otherProjectNode],
        remaining: 4989,
      },
      {
        hasNextPage: false,
        endCursor: null,
        nodes: [otherProjectNode, thirdNode],
        remaining: 4988,
      },
    ],
    expectedRecords: [
      expectedRecord('2026-01-05T10:00:00Z', 'Awaiting Owner', 'Preparation'),
      expectedRecord('2026-01-06T09:00:00Z', 'Awaiting Owner', 'Done'),
    ],
    expectedRemaining: 4988,
  },
  {
    name: 'an issue whose status changes all belong to other projects yields no records',
    pages: [
      {
        hasNextPage: false,
        endCursor: null,
        nodes: [otherProjectNode],
        remaining: 4800,
      },
    ],
    expectedRecords: [],
    expectedRemaining: 4800,
  },
];

describe('GithubIssueStatusTransitionRepository', () => {
  test('follows pagination until hasNextPage is false and maps each status change to a record', async () => {
    for (const testCase of cases) {
      const queries: string[] = [];
      const repository = new GithubIssueStatusTransitionRepository({
        owner,
        repo,
        fetchGraphql: async (query: string) => {
          queries.push(query);
          const page = testCase.pages[queries.length - 1];
          if (page === undefined) {
            throw new Error(`unexpected request number ${queries.length}`);
          }
          return toGraphqlData(page);
        },
      });

      const result = await repository.fetchStatusTransitionsOfIssue(
        issueUrl,
        projectId,
      );

      expect({
        case: testCase.name,
        result,
        queryCount: queries.length,
      }).toEqual({
        case: testCase.name,
        result: {
          transitions: testCase.expectedRecords,
          remainingGraphqlRequestCount: testCase.expectedRemaining,
        },
        queryCount: testCase.pages.length,
      });
    }
  });

  test('each query asks for one issue of the repository with the status change timeline and rate limit', async () => {
    const queries: string[] = [];
    const repository = new GithubIssueStatusTransitionRepository({
      owner,
      repo,
      fetchGraphql: async (query: string) => {
        queries.push(query);
        const page: FakePage =
          queries.length === 1
            ? {
                hasNextPage: true,
                endCursor: 'cursor-page-1',
                nodes: [firstNode],
                remaining: 4990,
              }
            : {
                hasNextPage: false,
                endCursor: null,
                nodes: [secondNode],
                remaining: 4989,
              };
        return toGraphqlData(page);
      },
    });

    await repository.fetchStatusTransitionsOfIssue(issueUrl, projectId);

    expect(queries).toHaveLength(2);
    for (const query of queries) {
      expect({
        issueNumbers: issueNumbersOf(query),
        hasOwner: query.includes(owner),
        hasRepo: query.includes(repo),
        requestsStatusChangedEvents: query.includes(
          'PROJECT_V2_ITEM_STATUS_CHANGED_EVENT',
        ),
        requestsEventProject: query.includes('project {'),
        requestsRateLimit: query.includes('rateLimit'),
        pageSize: query.includes('first: 100'),
      }).toEqual({
        issueNumbers: [String(issueNumber)],
        hasOwner: true,
        hasRepo: true,
        requestsStatusChangedEvents: true,
        requestsEventProject: true,
        requestsRateLimit: true,
        pageSize: true,
      });
    }
  });

  test('the second query carries the end cursor of the first page and the first query carries none', async () => {
    const queries: string[] = [];
    const repository = new GithubIssueStatusTransitionRepository({
      owner,
      repo,
      fetchGraphql: async (query: string) => {
        queries.push(query);
        const page: FakePage =
          queries.length === 1
            ? {
                hasNextPage: true,
                endCursor: 'cursor-page-1',
                nodes: [firstNode],
                remaining: 4990,
              }
            : {
                hasNextPage: false,
                endCursor: null,
                nodes: [secondNode],
                remaining: 4989,
              };
        return toGraphqlData(page);
      },
    });

    await repository.fetchStatusTransitionsOfIssue(issueUrl, projectId);

    expect({
      firstQueryHasCursor: queries[0].includes('cursor-page-1'),
      secondQueryHasCursor: queries[1].includes('cursor-page-1'),
    }).toEqual({
      firstQueryHasCursor: false,
      secondQueryHasCursor: true,
    });
  });

  test('a failed request propagates its error instead of returning partial records', async () => {
    const repository = new GithubIssueStatusTransitionRepository({
      owner,
      repo,
      fetchGraphql: async () => {
        throw new Error('network unavailable');
      },
    });

    await expect(
      repository.fetchStatusTransitionsOfIssue(issueUrl, projectId),
    ).rejects.toThrow('network unavailable');
  });

  test('the projectId argument selects the status changes of that project and drops the others', async () => {
    const repository = new GithubIssueStatusTransitionRepository({
      owner,
      repo,
      fetchGraphql: async () =>
        toGraphqlData({
          hasNextPage: false,
          endCursor: null,
          nodes: [firstNode, otherProjectNode],
          remaining: 4950,
        }),
    });

    const result = await repository.fetchStatusTransitionsOfIssue(
      issueUrl,
      otherProjectId,
    );

    expect(result).toEqual({
      transitions: [
        expectedRecord('2026-01-05T12:00:00Z', 'Preparation', 'Done'),
      ],
      remainingGraphqlRequestCount: 4950,
    });
  });
});
