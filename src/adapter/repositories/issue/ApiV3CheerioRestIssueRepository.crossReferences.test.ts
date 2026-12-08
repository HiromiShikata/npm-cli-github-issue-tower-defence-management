import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { RestIssueRepository } from './RestIssueRepository';

const ISSUE_URL = 'https://github.com/test-owner/test-repository/issues/101';
const GRAPHQL_URL = 'https://api.github.com/graphql';

type CrossReferenceSourceNode =
  | {
      __typename: 'Issue';
      number: number;
      title: string;
      state: 'OPEN' | 'CLOSED';
      stateReason: string | null;
      url: string;
      repository: { nameWithOwner?: string };
    }
  | {
      __typename: 'PullRequest';
      number: number;
      title: string;
      state: 'OPEN' | 'CLOSED' | 'MERGED';
      url: string;
      repository: { nameWithOwner: string };
    }
  | { __typename: 'Commit'; oid: string };

const crossReferenceNode = (
  createdAt: string,
  source: CrossReferenceSourceNode,
) => ({
  __typename: 'CrossReferencedEvent',
  createdAt,
  source,
});

const pageResponse = (
  nodes: unknown[],
  pageInfo: { hasNextPage: boolean; endCursor: string | null },
) => ({
  data: {
    repository: {
      issue: {
        timelineItems: { nodes, pageInfo },
      },
    },
  },
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const graphqlVariablesOf = (init?: RequestInit): Record<string, unknown> => {
  const body: unknown = JSON.parse(
    typeof init?.body === 'string' ? init.body : '{}',
  );
  if (typeof body !== 'object' || body === null || !('variables' in body)) {
    return {};
  }
  return typeof body.variables === 'object' && body.variables !== null
    ? Object.fromEntries(Object.entries(body.variables))
    : {};
};

const createRepository = (): ApiV3CheerioRestIssueRepository => {
  const apiV3IssueRepository = mock<ApiV3IssueRepository>();
  const restIssueRepository = mock<RestIssueRepository>();
  const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
  const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
  localStorageCacheRepository.withLock.mockImplementation((_key, fn) => fn());
  const projectRepository = mock<ProjectRepository>();
  const dateRepository = mock<DateRepository>();
  dateRepository.now.mockResolvedValue(new Date('2026-01-01T00:00:00.000Z'));
  const localStorageRepository = mock<LocalStorageRepository>();
  return new ApiV3CheerioRestIssueRepository(
    apiV3IssueRepository,
    restIssueRepository,
    graphqlProjectItemRepository,
    localStorageCacheRepository,
    projectRepository,
    dateRepository,
    localStorageRepository,
    'dummy',
    jest.fn().mockResolvedValue(undefined),
  );
};

const issueSource = (
  number: number,
  state: 'OPEN' | 'CLOSED',
  stateReason: string | null,
): CrossReferenceSourceNode => ({
  __typename: 'Issue',
  number,
  title: `Example issue ${number}`,
  state,
  stateReason,
  url: `https://github.com/owner/example-repo/issues/${number}`,
  repository: { nameWithOwner: 'owner/example-repo' },
});

const pullRequestSource = (
  number: number,
  state: 'OPEN' | 'CLOSED' | 'MERGED',
): CrossReferenceSourceNode => ({
  __typename: 'PullRequest',
  number,
  title: `Example pull request ${number}`,
  state,
  url: `https://github.com/test-owner/test-repository/pull/${number}`,
  repository: { nameWithOwner: 'test-owner/test-repository' },
});

describe('ApiV3CheerioRestIssueRepository.getIssueOrPullRequestCrossReferences', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    {
      name: 'maps issue and pull request states and drops non-issue sources',
      pages: [
        {
          nodes: [
            crossReferenceNode(
              '2026-01-01T00:00:01Z',
              issueSource(1, 'OPEN', null),
            ),
            crossReferenceNode(
              '2026-01-01T00:00:02Z',
              issueSource(2, 'CLOSED', 'COMPLETED'),
            ),
            crossReferenceNode(
              '2026-01-01T00:00:03Z',
              issueSource(3, 'CLOSED', 'NOT_PLANNED'),
            ),
            crossReferenceNode(
              '2026-01-01T00:00:04Z',
              issueSource(4, 'CLOSED', 'REOPENED'),
            ),
            crossReferenceNode(
              '2026-01-01T00:00:10Z',
              issueSource(10, 'CLOSED', 'DUPLICATE'),
            ),
            crossReferenceNode(
              '2026-01-01T00:00:05Z',
              pullRequestSource(5, 'OPEN'),
            ),
            crossReferenceNode(
              '2026-01-01T00:00:06Z',
              pullRequestSource(6, 'MERGED'),
            ),
            crossReferenceNode(
              '2026-01-01T00:00:07Z',
              pullRequestSource(7, 'CLOSED'),
            ),
            crossReferenceNode('2026-01-01T00:00:08Z', {
              __typename: 'Commit',
              oid: 'abc123',
            }),
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      ],
      expected: [
        {
          referencedAt: new Date('2026-01-01T00:00:01Z'),
          source: {
            kind: 'issue',
            repositoryNameWithOwner: 'owner/example-repo',
            number: 1,
            title: 'Example issue 1',
            state: 'open',
            stateReason: null,
            url: 'https://github.com/owner/example-repo/issues/1',
          },
        },
        {
          referencedAt: new Date('2026-01-01T00:00:02Z'),
          source: {
            kind: 'issue',
            repositoryNameWithOwner: 'owner/example-repo',
            number: 2,
            title: 'Example issue 2',
            state: 'closed',
            stateReason: 'completed',
            url: 'https://github.com/owner/example-repo/issues/2',
          },
        },
        {
          referencedAt: new Date('2026-01-01T00:00:03Z'),
          source: {
            kind: 'issue',
            repositoryNameWithOwner: 'owner/example-repo',
            number: 3,
            title: 'Example issue 3',
            state: 'closed',
            stateReason: 'not_planned',
            url: 'https://github.com/owner/example-repo/issues/3',
          },
        },
        {
          referencedAt: new Date('2026-01-01T00:00:04Z'),
          source: {
            kind: 'issue',
            repositoryNameWithOwner: 'owner/example-repo',
            number: 4,
            title: 'Example issue 4',
            state: 'closed',
            stateReason: null,
            url: 'https://github.com/owner/example-repo/issues/4',
          },
        },
        {
          referencedAt: new Date('2026-01-01T00:00:10Z'),
          source: {
            kind: 'issue',
            repositoryNameWithOwner: 'owner/example-repo',
            number: 10,
            title: 'Example issue 10',
            state: 'closed',
            stateReason: 'not_planned',
            url: 'https://github.com/owner/example-repo/issues/10',
          },
        },
        {
          referencedAt: new Date('2026-01-01T00:00:05Z'),
          source: {
            kind: 'pull_request',
            repositoryNameWithOwner: 'test-owner/test-repository',
            number: 5,
            title: 'Example pull request 5',
            state: 'open',
            stateReason: null,
            url: 'https://github.com/test-owner/test-repository/pull/5',
          },
        },
        {
          referencedAt: new Date('2026-01-01T00:00:06Z'),
          source: {
            kind: 'pull_request',
            repositoryNameWithOwner: 'test-owner/test-repository',
            number: 6,
            title: 'Example pull request 6',
            state: 'merged',
            stateReason: null,
            url: 'https://github.com/test-owner/test-repository/pull/6',
          },
        },
        {
          referencedAt: new Date('2026-01-01T00:00:07Z'),
          source: {
            kind: 'pull_request',
            repositoryNameWithOwner: 'test-owner/test-repository',
            number: 7,
            title: 'Example pull request 7',
            state: 'closed',
            stateReason: null,
            url: 'https://github.com/test-owner/test-repository/pull/7',
          },
        },
      ],
    },
    {
      name: 'concatenates every page when GitHub reports a next page',
      pages: [
        {
          nodes: [
            crossReferenceNode(
              '2026-01-01T00:00:01Z',
              issueSource(1, 'OPEN', null),
            ),
          ],
          pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
        },
        {
          nodes: [
            crossReferenceNode(
              '2026-01-01T00:00:09Z',
              pullRequestSource(9, 'MERGED'),
            ),
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      ],
      expectedNumbers: [1, 9],
    },
    {
      name: 'returns an empty list when the issue has no cross references',
      pages: [
        {
          nodes: [],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      ],
      expected: [],
    },
  ])('$name', async (testCase) => {
    const pages = testCase.pages.map((page) =>
      pageResponse(page.nodes, page.pageInfo),
    );
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          if (url !== GRAPHQL_URL) {
            throw new Error(`Unexpected request: ${url}`);
          }
          const body = typeof init?.body === 'string' ? init.body : '';
          if (!body.includes('IssueCrossReferences')) {
            throw new Error('Unexpected GraphQL operation');
          }
          const callIndex = fetchSpy.mock.calls.length - 1;
          const page = pages[callIndex];
          if (page === undefined) {
            throw new Error(`No page fixture for call ${callIndex}`);
          }
          return jsonResponse(page);
        },
      );

    const result =
      await createRepository().getIssueOrPullRequestCrossReferences(ISSUE_URL);

    if ('expected' in testCase) {
      expect(result).toEqual(testCase.expected);
    } else {
      expect(result.map((reference) => reference.source.number)).toEqual(
        testCase.expectedNumbers,
      );
    }
    expect(
      result.every((reference) => reference.referencedAt instanceof Date),
    ).toBe(true);
  });

  it('requests the next page with the previous endCursor as after', async () => {
    const requestedAfter: unknown[] = [];
    const pages = [
      pageResponse(
        [
          crossReferenceNode(
            '2026-01-01T00:00:01Z',
            issueSource(1, 'OPEN', null),
          ),
        ],
        { hasNextPage: true, endCursor: 'cursor-1' },
      ),
      pageResponse([], { hasNextPage: false, endCursor: null }),
    ];
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          requestedAfter.push(graphqlVariablesOf(init).after ?? null);
          const page = pages[requestedAfter.length - 1];
          if (page === undefined) {
            throw new Error('Unexpected extra page request');
          }
          return jsonResponse(page);
        },
      );

    await createRepository().getIssueOrPullRequestCrossReferences(ISSUE_URL);

    expect(requestedAfter).toEqual([null, 'cursor-1']);
  });

  it('skips and reports a reference whose issue source lacks required fields', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(global, 'fetch').mockImplementation(async () =>
      jsonResponse(
        pageResponse(
          [
            crossReferenceNode('2026-01-01T00:00:01Z', {
              __typename: 'Issue',
              number: 1,
              title: 'Example issue 1',
              state: 'OPEN',
              stateReason: null,
              url: 'https://github.com/owner/example-repo/issues/1',
              repository: {},
            }),
          ],
          { hasNextPage: false, endCursor: null },
        ),
      ),
    );

    const result =
      await createRepository().getIssueOrPullRequestCrossReferences(ISSUE_URL);

    expect(result).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('unexpected shape'),
    );
  });

  it('queries the pullRequest connection for a pull request URL', async () => {
    const queries: string[] = [];
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = typeof init?.body === 'string' ? init.body : '';
          queries.push(body);
          return jsonResponse(
            pageResponse([], { hasNextPage: false, endCursor: null }),
          );
        },
      );

    await createRepository().getIssueOrPullRequestCrossReferences(
      'https://github.com/test-owner/test-repository/pull/202',
    );

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('pullRequest(number: $issueNumber)');
    expect(queries[0]).not.toContain('issue(number: $issueNumber)');
  });

  it('throws when GitHub returns GraphQL errors instead of an empty list', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async () =>
      jsonResponse({
        data: { repository: { issue: null } },
        errors: [{ type: 'NOT_FOUND', message: 'Could not resolve' }],
      }),
    );

    await expect(
      createRepository().getIssueOrPullRequestCrossReferences(ISSUE_URL),
    ).rejects.toThrow('GitHub GraphQL returned errors');
  });

  it('propagates a GraphQL failure instead of returning an empty list', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () =>
        jsonResponse({ message: 'Bad credentials' }, 401),
      );

    await expect(
      createRepository().getIssueOrPullRequestCrossReferences(ISSUE_URL),
    ).rejects.toThrow();
  });
});
