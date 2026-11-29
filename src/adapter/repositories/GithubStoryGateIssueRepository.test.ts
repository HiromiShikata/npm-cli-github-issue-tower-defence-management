import {
  type GithubIssueReference,
  StoryGateGithubRequestError,
} from '../../domain/usecases/adapter-interfaces/StoryGateIssueRepository';
import {
  CLOSING_PULL_REQUESTS_QUERY,
  GithubStoryGateIssueRepository,
  ISSUE_PROJECT_ITEMS_QUERY,
  PROJECT_ITEM_SINGLE_SELECT_UPDATE_MUTATION,
} from './GithubStoryGateIssueRepository';

const ISSUE: GithubIssueReference = {
  owner: 'owner',
  repo: 'repo',
  number: 3,
  url: 'https://github.com/owner/repo/issues/3',
};
const ISSUE_API_URL = 'https://api.github.com/repos/owner/repo/issues/3';
const GRAPHQL_URL = 'https://api.github.com/graphql';

const jsonResponse = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const noWait = jest.fn(async (_milliseconds: number): Promise<void> => {});

const repositoryCreate = (): GithubStoryGateIssueRepository =>
  new GithubStoryGateIssueRepository('test-token', noWait);

const requestOf = (
  fetchSpy: jest.SpiedFunction<typeof fetch>,
  callIndex: number,
): { url: string; method: string | undefined; body: unknown } => {
  const [input, init] = fetchSpy.mock.calls[callIndex];
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  const rawBody = init?.body;
  const body: unknown =
    typeof rawBody === 'string' ? JSON.parse(rawBody) : undefined;
  return { url, method: init?.method, body };
};

const authorizationOf = (
  fetchSpy: jest.SpiedFunction<typeof fetch>,
  callIndex: number,
): string | null => {
  const [, init] = fetchSpy.mock.calls[callIndex];
  return new Headers(init?.headers).get('authorization');
};

const selectField = (id: string, options: string[]) => ({
  id,
  options: options.map((name, index) => ({
    id: `${id}_${index}`,
    name,
    color: index === 0 ? 'GRAY' : 'GREEN',
  })),
});

describe('GithubStoryGateIssueRepository', () => {
  beforeEach(() => {
    noWait.mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('findIssue', () => {
    it.each([
      {
        name: 'an open issue with labels',
        response: {
          state: 'open',
          body: 'Issue body',
          labels: [{ name: 'story' }, { name: 'bug' }],
        },
        expected: {
          url: ISSUE.url,
          state: 'OPEN',
          body: 'Issue body',
          labels: ['story', 'bug'],
        },
      },
      {
        name: 'a closed issue without a body',
        response: { state: 'closed', body: null, labels: [] },
        expected: { url: ISSUE.url, state: 'CLOSED', body: '', labels: [] },
      },
    ])('maps $name', async ({ response, expected }) => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(jsonResponse(response));

      const issue = await repositoryCreate().findIssue(ISSUE);

      expect(issue).toEqual(expected);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(requestOf(fetchSpy, 0)).toEqual({
        url: ISSUE_API_URL,
        method: 'GET',
        body: undefined,
      });
      expect(authorizationOf(fetchSpy, 0)).toBe('Bearer test-token');
    });

    it('returns null for HTTP 404', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404));

      await expect(repositoryCreate().findIssue(ISSUE)).resolves.toBeNull();
    });

    it('includes the permission message and allowlisted response headers for HTTP 403', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        jsonResponse(
          { message: 'Resource not accessible by integration' },
          403,
          {
            'x-ratelimit-remaining': '4999',
            'x-ratelimit-reset': '1761432000',
            'retry-after': '60',
            'x-github-request-id': 'request-permission',
            'x-secret-header': 'must-not-appear',
            authorization: 'must-not-appear',
          },
        ),
      );

      const thrown = await repositoryCreate()
        .findIssue(ISSUE)
        .catch((error: unknown) => error);

      if (!(thrown instanceof StoryGateGithubRequestError)) {
        throw thrown;
      }
      expect(
        thrown.message.startsWith(`GET ${ISSUE_API_URL} returned HTTP 403 - `),
      ).toBe(true);
      expect(thrown.message).toContain(
        'Resource not accessible by integration',
      );
      expect(thrown.message).toContain('x-ratelimit-remaining=4999');
      expect(thrown.message).toContain('x-ratelimit-reset=1761432000');
      expect(thrown.message).toContain('retry-after=60');
      expect(thrown.message).toContain(
        'x-github-request-id=request-permission',
      );
      expect(thrown.message).not.toContain('x-secret-header');
      expect(thrown.message).not.toContain('must-not-appear');
      expect(thrown.message).not.toContain('test-token');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves the existing rate-limit error for an HTTP 403 response', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        jsonResponse({ message: 'API rate limit exceeded' }, 403, {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
        }),
      );

      const thrown = await repositoryCreate()
        .findIssue(ISSUE)
        .catch((error: unknown) => error);

      if (!(thrown instanceof StoryGateGithubRequestError)) {
        throw thrown;
      }
      expect(thrown.message).toBe(`GET ${ISSUE_API_URL} returned HTTP 403`);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(noWait).not.toHaveBeenCalled();
    });

    it('does not expose a non-JSON HTTP 403 response body', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('plain forbidden body', {
          status: 403,
          headers: { 'x-github-request-id': 'request-non-json' },
        }),
      );

      const thrown = await repositoryCreate()
        .findIssue(ISSUE)
        .catch((error: unknown) => error);

      if (!(thrown instanceof StoryGateGithubRequestError)) {
        throw thrown;
      }
      expect(
        thrown.message.startsWith(`GET ${ISSUE_API_URL} returned HTTP 403 - `),
      ).toBe(true);
      expect(thrown.message).toContain('x-github-request-id=request-non-json');
      expect(thrown.message).not.toContain('plain forbidden body');
    });

    it('truncates an HTTP 403 response message to 500 characters', async () => {
      const longMessage = `${'a'.repeat(500)}TAIL`;
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(jsonResponse({ message: longMessage }, 403));

      const thrown = await repositoryCreate()
        .findIssue(ISSUE)
        .catch((error: unknown) => error);

      if (!(thrown instanceof StoryGateGithubRequestError)) {
        throw thrown;
      }
      expect(
        thrown.message.startsWith(`GET ${ISSUE_API_URL} returned HTTP 403 - `),
      ).toBe(true);
      expect(thrown.message).toContain('a'.repeat(500));
      expect(thrown.message).not.toContain('TAIL');
    });

    it('includes the response message and headers for an HTTP 500 response', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        jsonResponse({ message: 'Internal server failure' }, 500, {
          'x-github-request-id': 'request-server-error',
        }),
      );

      const thrown = await repositoryCreate()
        .findIssue(ISSUE)
        .catch((error: unknown) => error);

      if (!(thrown instanceof StoryGateGithubRequestError)) {
        throw thrown;
      }
      expect(
        thrown.message.startsWith(`GET ${ISSUE_API_URL} returned HTTP 500 - `),
      ).toBe(true);
      expect(thrown.message).toContain('Internal server failure');
      expect(thrown.message).toContain(
        'x-github-request-id=request-server-error',
      );
      expect(fetchSpy).toHaveBeenCalledTimes(4);
    });

    it('rejects with the failing request after HTTP 500 persists', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(jsonResponse({ message: 'Server Error' }, 500));

      const promise = repositoryCreate().findIssue(ISSUE);

      await expect(promise).rejects.toThrow(StoryGateGithubRequestError);
      await expect(promise).rejects.toThrow(ISSUE_API_URL);
      await expect(promise).rejects.toThrow('500');
      const thrown = await promise.catch((caught: unknown) => caught);
      if (!(thrown instanceof StoryGateGithubRequestError)) {
        throw thrown;
      }
      expect(thrown.status).toBe(500);
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(noWait).toHaveBeenCalledTimes(3);
      expect(noWait).toHaveBeenNthCalledWith(1, 1000);
      expect(noWait).toHaveBeenNthCalledWith(2, 2000);
      expect(noWait).toHaveBeenNthCalledWith(3, 4000);
    });

    it('retries HTTP 500 once and then returns the successful response', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(jsonResponse({ message: 'Server Error' }, 500))
        .mockResolvedValueOnce(
          jsonResponse({ state: 'open', body: 'After retry', labels: [] }),
        );

      const issue = await repositoryCreate().findIssue(ISSUE);

      expect(issue).toEqual({
        url: ISSUE.url,
        state: 'OPEN',
        body: 'After retry',
        labels: [],
      });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(noWait).toHaveBeenCalledTimes(1);
      expect(noWait).toHaveBeenCalledWith(1000);
    });

    it('retries HTTP 429 after the injected wait', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          jsonResponse({ message: 'rate limited' }, 429, {
            'retry-after': '7',
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({ state: 'open', body: 'After retry', labels: [] }),
        );

      const issue = await repositoryCreate().findIssue(ISSUE);

      expect(issue).toEqual({
        url: ISSUE.url,
        state: 'OPEN',
        body: 'After retry',
        labels: [],
      });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(noWait).toHaveBeenCalledTimes(1);
      expect(noWait).toHaveBeenCalledWith(7000);
    });

    it('rejects when HTTP 429 persists', async () => {
      jest.spyOn(global, 'fetch').mockImplementation(async () =>
        jsonResponse({ message: 'rate limited' }, 429, {
          'retry-after': '1',
        }),
      );

      await expect(repositoryCreate().findIssue(ISSUE)).rejects.toThrow(
        StoryGateGithubRequestError,
      );
      expect(noWait).toHaveBeenCalled();
    });

    it('rejects when fetch throws for every attempt', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockRejectedValue(new Error('network down'));

      await expect(repositoryCreate().findIssue(ISSUE)).rejects.toThrow(
        StoryGateGithubRequestError,
      );
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(noWait).toHaveBeenCalledTimes(3);
      expect(noWait).toHaveBeenNthCalledWith(1, 1000);
      expect(noWait).toHaveBeenNthCalledWith(2, 2000);
      expect(noWait).toHaveBeenNthCalledWith(3, 4000);
    });

    it('retries a network error once and then returns the successful response', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockRejectedValueOnce(new Error('network down'))
        .mockResolvedValueOnce(
          jsonResponse({ state: 'open', body: 'After retry', labels: [] }),
        );

      const issue = await repositoryCreate().findIssue(ISSUE);

      expect(issue).toEqual({
        url: ISSUE.url,
        state: 'OPEN',
        body: 'After retry',
        labels: [],
      });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(noWait).toHaveBeenCalledTimes(1);
      expect(noWait).toHaveBeenCalledWith(1000);
    });
  });

  describe('listIssueComments', () => {
    it('reads every page and maps each comment', async () => {
      const firstPage = Array.from({ length: 100 }, (_, index) => ({
        html_url: `${ISSUE.url}#issuecomment-${index + 1}`,
        created_at: new Date(Date.UTC(2026, 8, 1, 0, index)).toISOString(),
        body: `comment ${index + 1}`,
      }));
      const secondPage = [
        {
          html_url: `${ISSUE.url}#issuecomment-101`,
          created_at: '2026-09-02T00:00:00Z',
          body: 'comment 101',
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(jsonResponse(firstPage))
        .mockResolvedValueOnce(jsonResponse(secondPage));

      const comments = await repositoryCreate().listIssueComments(ISSUE);

      expect(comments).toHaveLength(101);
      expect(comments[0]).toEqual({
        url: `${ISSUE.url}#issuecomment-1`,
        createdAt: firstPage[0].created_at,
        body: 'comment 1',
      });
      expect(comments[100]).toEqual({
        url: `${ISSUE.url}#issuecomment-101`,
        createdAt: '2026-09-02T00:00:00Z',
        body: 'comment 101',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const [firstRequest, secondRequest] = [0, 1].map((index) =>
        requestOf(fetchSpy, index),
      );
      expect(firstRequest.method).toBe('GET');
      expect(new URL(firstRequest.url).pathname).toBe(
        '/repos/owner/repo/issues/3/comments',
      );
      expect(new URL(firstRequest.url).searchParams.get('page')).toBe('1');
      expect(new URL(secondRequest.url).searchParams.get('page')).toBe('2');
    });

    it('rejects for HTTP 500 after every retry is exhausted', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(jsonResponse({ message: 'Server Error' }, 500));

      await expect(repositoryCreate().listIssueComments(ISSUE)).rejects.toThrow(
        StoryGateGithubRequestError,
      );
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(noWait).toHaveBeenCalledTimes(3);
      expect(noWait).toHaveBeenNthCalledWith(1, 1000);
      expect(noWait).toHaveBeenNthCalledWith(2, 2000);
      expect(noWait).toHaveBeenNthCalledWith(3, 4000);
    });
  });

  describe('findIssueProjectItems', () => {
    const storyField = selectField('FIELD_story', ['retired', 'feature A']);
    const agentField = selectField('FIELD_agent', ['developer-agent']);
    const statusField = selectField('FIELD_status', ['Awaiting Workspace']);

    it.each([
      {
        name: 'a field named Story',
        upperStoryField: storyField,
        lowerStoryField: null,
        upperStory: { name: 'feature A' },
        lowerStory: null,
      },
      {
        name: 'a field named story',
        upperStoryField: null,
        lowerStoryField: storyField,
        upperStory: null,
        lowerStory: { name: 'feature A' },
      },
    ])(
      'maps the Story of $name',
      async ({ upperStoryField, lowerStoryField, upperStory, lowerStory }) => {
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          jsonResponse({
            data: {
              repository: {
                issueOrPullRequest: {
                  state: 'OPEN',
                  projectItems: {
                    nodes: [
                      {
                        id: 'ITEM_1',
                        project: {
                          id: 'PVT_board',
                          upperStoryField,
                          lowerStoryField,
                          agentField,
                          statusField,
                        },
                        upperStory,
                        lowerStory,
                        agent: { name: 'developer-agent' },
                        status: { name: 'Awaiting Workspace' },
                      },
                    ],
                  },
                },
              },
            },
          }),
        );

        const snapshot = await repositoryCreate().findIssueProjectItems(ISSUE);

        expect(snapshot).toEqual({
          state: 'OPEN',
          items: [
            {
              projectId: 'PVT_board',
              itemId: 'ITEM_1',
              storyField: {
                fieldId: 'FIELD_story',
                options: [
                  { id: 'FIELD_story_0', name: 'retired', color: 'GRAY' },
                  { id: 'FIELD_story_1', name: 'feature A', color: 'GREEN' },
                ],
              },
              storyName: 'feature A',
              agentField: {
                fieldId: 'FIELD_agent',
                options: [
                  {
                    id: 'FIELD_agent_0',
                    name: 'developer-agent',
                    color: 'GRAY',
                  },
                ],
              },
              agentName: 'developer-agent',
              statusField: {
                fieldId: 'FIELD_status',
                options: [
                  {
                    id: 'FIELD_status_0',
                    name: 'Awaiting Workspace',
                    color: 'GRAY',
                  },
                ],
              },
              statusName: 'Awaiting Workspace',
            },
          ],
        });
        expect(requestOf(fetchSpy, 0)).toEqual({
          url: GRAPHQL_URL,
          method: 'POST',
          body: {
            query: ISSUE_PROJECT_ITEMS_QUERY,
            variables: { owner: 'owner', repo: 'repo', number: 3 },
          },
        });
        expect(authorizationOf(fetchSpy, 0)).toBe('Bearer test-token');
      },
    );

    it('maps a closed issue without Story, Agent or Status values', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                state: 'CLOSED',
                projectItems: {
                  nodes: [
                    {
                      id: 'ITEM_1',
                      project: {
                        id: 'PVT_board',
                        upperStoryField: null,
                        lowerStoryField: null,
                        agentField: null,
                        statusField: null,
                      },
                      upperStory: null,
                      lowerStory: null,
                      agent: null,
                      status: null,
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      const snapshot = await repositoryCreate().findIssueProjectItems(ISSUE);

      expect(snapshot).toEqual({
        state: 'CLOSED',
        items: [
          {
            projectId: 'PVT_board',
            itemId: 'ITEM_1',
            storyField: null,
            storyName: null,
            agentField: null,
            agentName: null,
            statusField: null,
            statusName: null,
          },
        ],
      });
    });

    it('returns null when the issue is not found', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: { repository: null },
          errors: [
            {
              type: 'NOT_FOUND',
              message: 'Could not resolve to a Repository',
            },
          ],
        }),
      );

      await expect(
        repositoryCreate().findIssueProjectItems(ISSUE),
      ).resolves.toBeNull();
    });

    it('rejects when GraphQL returns errors', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: null,
          errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }],
        }),
      );

      const promise = repositoryCreate().findIssueProjectItems(ISSUE);

      await expect(promise).rejects.toThrow(StoryGateGithubRequestError);
      await expect(promise).rejects.toThrow('Resource not accessible');
    });

    it('rejects with the GraphQL URL after HTTP 500 persists', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(jsonResponse({ message: 'Server Error' }, 500));

      await expect(
        repositoryCreate().findIssueProjectItems(ISSUE),
      ).rejects.toThrow(GRAPHQL_URL);
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(noWait).toHaveBeenCalledTimes(3);
      expect(noWait).toHaveBeenNthCalledWith(1, 1000);
      expect(noWait).toHaveBeenNthCalledWith(2, 2000);
      expect(noWait).toHaveBeenNthCalledWith(3, 4000);
    });

    it('retries HTTP 429 after the injected wait', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          jsonResponse({ message: 'rate limited' }, 429, {
            'retry-after': '3',
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            data: {
              repository: {
                issueOrPullRequest: {
                  state: 'OPEN',
                  projectItems: { nodes: [] },
                },
              },
            },
          }),
        );

      const snapshot = await repositoryCreate().findIssueProjectItems(ISSUE);

      expect(snapshot).toEqual({ state: 'OPEN', items: [] });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(noWait).toHaveBeenCalledWith(3000);
    });
  });

  describe('listClosingPullRequests', () => {
    const RECORDED_PR_URL =
      'https://github.com/example-owner/example-tasks/pull/12';
    const closingResponseWithComments = (
      commentBodies: string[],
      timelineNodes: unknown[] = [],
    ) =>
      jsonResponse({
        data: {
          repository: {
            issueOrPullRequest: {
              comments: {
                nodes: commentBodies.map((body) => ({ body })),
              },
              timelineItems: { nodes: timelineNodes },
            },
          },
        },
      });
    const resourceResponse = (state: string) =>
      jsonResponse({ data: { pr0: { state } } });

    it.each([
      {
        case: 'an open pull request recorded as pullRequestUrl in a task comment is included even though its body does not reference the task',
        commentBodies: [
          `From: :robot: developer (model)\n\`\`\`json\n{"pullRequestUrl": "${RECORDED_PR_URL}"}\n\`\`\``,
        ],
        recordedState: 'OPEN',
        expected: [{ url: RECORDED_PR_URL, state: 'OPEN' }],
        expectedFetchCount: 2,
      },
      {
        case: 'a merged pull request recorded in a task comment is included with its MERGED state',
        commentBodies: [
          `From: :robot: developer (model)\n\`\`\`json\n{"pullRequestUrl": "${RECORDED_PR_URL}"}\n\`\`\``,
        ],
        recordedState: 'MERGED',
        expected: [{ url: RECORDED_PR_URL, state: 'MERGED' }],
        expectedFetchCount: 2,
      },
      {
        case: 'a null pullRequestUrl adds no pull request and no lookup',
        commentBodies: ['```json\n{"pullRequestUrl": null}\n```'],
        recordedState: 'OPEN',
        expected: [],
        expectedFetchCount: 1,
      },
    ])(
      '$case',
      async ({
        commentBodies,
        recordedState,
        expected,
        expectedFetchCount,
      }) => {
        const fetchSpy = jest
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(closingResponseWithComments(commentBodies))
          .mockResolvedValueOnce(resourceResponse(recordedState));

        const pullRequests =
          await repositoryCreate().listClosingPullRequests(ISSUE);

        expect(pullRequests).toEqual(expected);
        expect(fetchSpy).toHaveBeenCalledTimes(expectedFetchCount);
      },
    );

    it('reads every page of the task comments before looking up the recorded pull requests', async () => {
      const firstPage = jsonResponse({
        data: {
          repository: {
            issueOrPullRequest: {
              comments: {
                nodes: [],
                pageInfo: { endCursor: 'comments-page-2', hasNextPage: true },
              },
              timelineItems: { nodes: [] },
            },
          },
        },
      });
      const secondPage = jsonResponse({
        data: {
          repository: {
            issueOrPullRequest: {
              comments: {
                nodes: [
                  {
                    body: `\`\`\`json\n{"pullRequestUrl": "${RECORDED_PR_URL}"}\n\`\`\``,
                  },
                ],
                pageInfo: { endCursor: null, hasNextPage: false },
              },
              timelineItems: { nodes: [] },
            },
          },
        },
      });
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce(secondPage)
        .mockResolvedValueOnce(resourceResponse('OPEN'));

      const pullRequests =
        await repositoryCreate().listClosingPullRequests(ISSUE);

      expect(pullRequests).toEqual([{ url: RECORDED_PR_URL, state: 'OPEN' }]);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it('does not look up a recorded pull request that the timeline already returned', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        closingResponseWithComments(
          [`\`\`\`json\n{"pullRequestUrl": "${RECORDED_PR_URL}"}\n\`\`\``],
          [
            {
              willCloseTarget: true,
              source: { url: RECORDED_PR_URL, state: 'OPEN', body: '' },
            },
          ],
        ),
      );

      const pullRequests =
        await repositoryCreate().listClosingPullRequests(ISSUE);

      expect(pullRequests).toEqual([{ url: RECORDED_PR_URL, state: 'OPEN' }]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps a pull request whose body carries a closing keyword for the issue when willCloseTarget is false', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                timelineItems: {
                  nodes: [
                    {
                      willCloseTarget: false,
                      source: {
                        url: 'https://github.com/owner/repo/pull/12',
                        state: 'OPEN',
                        body: 'Closes https://github.com/owner/repo/issues/3',
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      const pullRequests =
        await repositoryCreate().listClosingPullRequests(ISSUE);

      expect(pullRequests).toEqual([
        { url: 'https://github.com/owner/repo/pull/12', state: 'OPEN' },
      ]);
    });

    it('excludes a pull request whose body only mentions the issue', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                timelineItems: {
                  nodes: [
                    {
                      willCloseTarget: false,
                      source: {
                        url: 'https://github.com/owner/repo/pull/13',
                        state: 'OPEN',
                        body: '- https://github.com/owner/repo/issues/3',
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      const pullRequests =
        await repositoryCreate().listClosingPullRequests(ISSUE);

      expect(pullRequests).toEqual([]);
    });

    it('maps related pull requests once each', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                timelineItems: {
                  nodes: [
                    {
                      willCloseTarget: true,
                      source: {
                        url: 'https://github.com/owner/repo/pull/9',
                        state: 'OPEN',
                      },
                    },
                    {
                      willCloseTarget: true,
                      source: {
                        url: 'https://github.com/owner/repo/pull/10',
                        state: 'MERGED',
                      },
                    },
                    {
                      willCloseTarget: false,
                      source: {
                        url: 'https://github.com/owner/repo/pull/11',
                        state: 'OPEN',
                      },
                    },
                    {
                      willCloseTarget: true,
                      source: {
                        url: 'https://github.com/owner/repo/pull/9',
                        state: 'OPEN',
                      },
                    },
                    { willCloseTarget: true, source: {} },
                  ],
                },
              },
            },
          },
        }),
      );

      const pullRequests =
        await repositoryCreate().listClosingPullRequests(ISSUE);

      expect(pullRequests).toEqual([
        { url: 'https://github.com/owner/repo/pull/9', state: 'OPEN' },
        { url: 'https://github.com/owner/repo/pull/10', state: 'MERGED' },
      ]);
      expect(requestOf(fetchSpy, 0)).toEqual({
        url: GRAPHQL_URL,
        method: 'POST',
        body: {
          query: CLOSING_PULL_REQUESTS_QUERY,
          variables: { owner: 'owner', repo: 'repo', number: 3 },
        },
      });
    });
  });

  describe('updateProjectItemSingleSelectValue', () => {
    it('sends the single select mutation', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: {
            updateProjectV2ItemFieldValue: { projectV2Item: { id: 'ITEM_1' } },
          },
        }),
      );

      await repositoryCreate().updateProjectItemSingleSelectValue({
        projectId: 'PVT_board',
        itemId: 'ITEM_1',
        fieldId: 'FIELD_story',
        optionId: 'OPT_feature_a',
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(requestOf(fetchSpy, 0)).toEqual({
        url: GRAPHQL_URL,
        method: 'POST',
        body: {
          query: PROJECT_ITEM_SINGLE_SELECT_UPDATE_MUTATION,
          variables: {
            projectId: 'PVT_board',
            itemId: 'ITEM_1',
            fieldId: 'FIELD_story',
            optionId: 'OPT_feature_a',
          },
        },
      });
    });

    it('rejects when the mutation returns GraphQL errors', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: null,
          errors: [{ type: 'FORBIDDEN', message: 'Write access denied' }],
        }),
      );

      await expect(
        repositoryCreate().updateProjectItemSingleSelectValue({
          projectId: 'PVT_board',
          itemId: 'ITEM_1',
          fieldId: 'FIELD_story',
          optionId: 'OPT_feature_a',
        }),
      ).rejects.toThrow('Write access denied');
    });
  });
});
