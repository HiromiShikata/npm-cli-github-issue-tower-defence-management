const mockPost = jest.fn();

jest.mock('ky', () => {
  const actualKy: typeof import('ky') = jest.requireActual('ky');
  return {
    default: {
      post: mockPost,
      get: jest.fn(),
      put: jest.fn(),
      patch: jest.fn(),
      delete: jest.fn(),
      extend: jest.fn(),
      create: jest.fn(),
      stop: jest.fn(),
    },
    HTTPError: actualKy.HTTPError,
    __esModule: true,
  };
});

import { HTTPError } from 'ky';
import {
  GraphqlProjectItemRepository,
  PAGINATION_DELAY_MS,
  PROJECT_ITEM_ASSIGNEES_FIRST,
  PROJECT_ITEM_LABELS_FIRST,
  ProjectFieldWriteVerificationError,
  RATE_LIMIT_DEFAULT_BACKOFF_MS,
  RATE_LIMIT_MAX_RETRIES,
  callWithRateLimitRetry,
  GraphqlRateLimitError,
} from './GraphqlProjectItemRepository';
import { GitHubRateLimitError } from './githubRateLimitRetry';
import { GRAPHQL_RETRY_LIMIT } from '../githubGraphqlClient';
import { LocalStorageRepository } from '../LocalStorageRepository';

const mockJsonResponse = <T>(data: T) => ({
  json: jest.fn().mockResolvedValue(data),
});

const makeHttpError = (
  status: number,
  headers: Record<string, string> = {},
): HTTPError => {
  const response = new Response('rate limited', {
    status,
    headers,
  });
  const request = new Request('https://api.github.com/graphql');
  const normalizedOptions: ConstructorParameters<typeof HTTPError>[2] = {
    method: 'post',
    headers: new Headers(),
    retry: {
      limit: 0,
      methods: [],
      statusCodes: [],
      afterStatusCodes: [],
      maxRetryAfter: Number.POSITIVE_INFINITY,
      backoffLimit: Number.POSITIVE_INFINITY,
      delay: () => 0,
      jitter: false,
      retryOnTimeout: false,
    },
    prefix: '',
    onDownloadProgress: undefined,
    onUploadProgress: undefined,
    context: {},
  };
  return new HTTPError(response, request, normalizedOptions);
};

const mockRejectedJsonResponse = (error: HTTPError) => ({
  json: jest.fn().mockRejectedValue(error),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const extractRequestedFirstFromMockCall = (
  call: unknown,
): number | undefined => {
  if (!Array.isArray(call)) {
    return undefined;
  }
  const second: unknown = call[1];
  if (!isRecord(second)) {
    return undefined;
  }
  const json: unknown = second.json;
  if (!isRecord(json)) {
    return undefined;
  }
  const variables: unknown = json.variables;
  if (!isRecord(variables)) {
    return undefined;
  }
  const first: unknown = variables.first;
  return typeof first === 'number' ? first : undefined;
};

const extractRequestedQueryFromMockCall = (
  call: unknown,
): string | undefined => {
  if (!Array.isArray(call)) {
    return undefined;
  }
  const second: unknown = call[1];
  if (!isRecord(second)) {
    return undefined;
  }
  const json: unknown = second.json;
  if (!isRecord(json)) {
    return undefined;
  }
  const query: unknown = json.query;
  return typeof query === 'string' ? query : undefined;
};

const extractErrorMessage = (value: unknown): string => {
  if (value instanceof Error) {
    return value.message;
  }
  return '';
};

describe('GraphqlProjectItemRepository', () => {
  const makePageResponse = (
    hasNextPage: boolean,
    endCursor: string,
    totalCount = 2,
  ) =>
    mockJsonResponse({
      data: {
        node: {
          items: {
            totalCount,
            pageInfo: {
              endCursor,
              startCursor: 'cursor-start',
              hasNextPage,
            },
            nodes: [
              {
                id: `item-${endCursor}`,
                fieldValues: {
                  nodes: [
                    {
                      text: 'some text',
                      field: { name: 'Status' },
                    },
                  ],
                },
                content: {
                  repository: { nameWithOwner: 'owner/repo' },
                  number: 1,
                  title: 'Test Issue',
                  state: 'OPEN',
                  url: 'https://github.com/owner/repo/issues/1',
                  body: 'body',
                  createdAt: '2024-01-01T00:00:00Z',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                },
              },
            ],
          },
        },
      },
    });

  describe('fetchProjectItems', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    it.each([
      { name: 'a GitHub App bot', authorType: 'Bot', expected: true },
      { name: 'a user', authorType: 'User', expected: false },
    ])(
      'sets authorIsBot from the author type when the author is $name',
      async ({ authorType, expected }) => {
        mockPost.mockReset();
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            data: {
              node: {
                items: {
                  totalCount: 1,
                  pageInfo: { endCursor: null, hasNextPage: false },
                  nodes: [
                    {
                      id: 'item-author-type',
                      fieldValues: { nodes: [] },
                      content: {
                        repository: {
                          nameWithOwner: 'owner/repo',
                          isArchived: false,
                        },
                        number: 1,
                        title: 'Issue',
                        state: 'OPEN',
                        url: 'https://github.com/owner/repo/issues/1',
                        body: 'body',
                        createdAt: '2024-01-01T00:00:00Z',
                        updatedAt: '2024-01-01T00:00:00Z',
                        author: {
                          __typename: authorType,
                          login: 'example-app',
                        },
                        labels: { nodes: [] },
                        assignees: { nodes: [] },
                      },
                    },
                  ],
                },
              },
            },
          }),
        );
        const repository = new GraphqlProjectItemRepository(
          new LocalStorageRepository(),
          'dummy-token',
        );

        const result = await repository.fetchProjectItems('test-project-id');

        expect(result.issues[0].authorIsBot).toBe(expected);
      },
    );

    it('reads the older comment pages of an item once while its comment count is unchanged', async () => {
      mockPost.mockReset();
      const notice =
        'Session ended due to API rate limit; returning to Awaiting Workspace without incrementing the consecutive-no-report counter.';
      const report = '## エグゼクティブサマリ\n\n- 結論: 完了\n';
      const listResponse = () =>
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: { endCursor: null, hasNextPage: false },
                nodes: [
                  {
                    id: 'item-notices',
                    fieldValues: { nodes: [] },
                    content: {
                      repository: {
                        nameWithOwner: 'owner/repo',
                        isArchived: false,
                      },
                      number: 1,
                      title: 'Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: null,
                      createdAt: '2024-01-01T00:00:00Z',
                      updatedAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                      comments: {
                        totalCount: 11,
                        pageInfo: { startCursor: 'c10', hasPreviousPage: true },
                        nodes: Array.from({ length: 10 }, (_, index) => ({
                          databaseId: index + 2,
                          updatedAt: '2024-01-01T00:00:00Z',
                          body: notice,
                        })),
                      },
                    },
                  },
                ],
              },
            },
          },
        });
      mockPost
        .mockReturnValueOnce(listResponse())
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              repository: {
                issueOrPullRequest: {
                  comments: {
                    pageInfo: { startCursor: null, hasPreviousPage: false },
                    nodes: [{ body: report }],
                  },
                },
              },
            },
          }),
        )
        .mockReturnValueOnce(listResponse());
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      const first = await repository.fetchProjectItems('test-project-id');
      const second = await repository.fetchProjectItems('test-project-id');

      expect(first.issues[0].lastCommentBodies?.[0]).toBe(report);
      expect(second.issues[0].lastCommentBodies?.[0]).toBe(report);
      expect(mockPost).toHaveBeenCalledTimes(3);
    });

    it('reads the older comment pages again after the item has left the project listing', async () => {
      mockPost.mockReset();
      const notice =
        'Session ended due to API rate limit; returning to Awaiting Workspace without incrementing the consecutive-no-report counter.';
      const report = '## エグゼクティブサマリ\n\n- 結論: 完了\n';
      const listWithItem = () =>
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: { endCursor: null, hasNextPage: false },
                nodes: [
                  {
                    id: 'item-left',
                    fieldValues: { nodes: [] },
                    content: {
                      repository: {
                        nameWithOwner: 'owner/repo',
                        isArchived: false,
                      },
                      number: 1,
                      title: 'Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: null,
                      createdAt: '2024-01-01T00:00:00Z',
                      updatedAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                      comments: {
                        totalCount: 11,
                        pageInfo: { startCursor: 'c10', hasPreviousPage: true },
                        nodes: Array.from({ length: 10 }, (_, index) => ({
                          databaseId: index + 2,
                          updatedAt: '2024-01-01T00:00:00Z',
                          body: notice,
                        })),
                      },
                    },
                  },
                ],
              },
            },
          },
        });
      const listWithoutItems = () =>
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 0,
                pageInfo: { endCursor: null, hasNextPage: false },
                nodes: [],
              },
            },
          },
        });
      const olderPage = () =>
        mockJsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                comments: {
                  pageInfo: { startCursor: null, hasPreviousPage: false },
                  nodes: [{ body: report }],
                },
              },
            },
          },
        });
      mockPost
        .mockReturnValueOnce(listWithItem())
        .mockReturnValueOnce(olderPage())
        .mockReturnValueOnce(listWithoutItems())
        .mockReturnValueOnce(listWithItem())
        .mockReturnValueOnce(olderPage());
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      await repository.fetchProjectItems('test-project-id');
      await repository.fetchProjectItems('test-project-id');
      const returned = await repository.fetchProjectItems('test-project-id');

      expect(returned.issues[0].lastCommentBodies?.[0]).toBe(report);
      expect(mockPost).toHaveBeenCalledTimes(5);
    });

    it('maps an iteration field name and title without producing an unnamed custom field', async () => {
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: { endCursor: null, hasNextPage: false },
                nodes: [
                  {
                    id: 'item-iteration',
                    fieldValues: {
                      nodes: [
                        {
                          title: 'Sprint 42',
                          field: { name: 'Iteration' },
                        },
                      ],
                    },
                    content: {
                      repository: {
                        nameWithOwner: 'owner/repo',
                        isArchived: false,
                      },
                      number: 1,
                      title: 'Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: null,
                      createdAt: '2024-01-01T00:00:00Z',
                      updatedAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                    },
                  },
                ],
              },
            },
          },
        }),
      );
      const result = await new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      ).fetchProjectItems('test-project-id');

      expect(result.issues[0].customFields).toContainEqual({
        name: 'Iteration',
        value: 'Sprint 42',
        optionId: undefined,
      });
      expect(
        extractRequestedQueryFromMockCall(mockPost.mock.calls[0]),
      ).toContain('... on ProjectV2IterationField');
    });

    afterEach(() => {
      jest.useRealTimers();
      mockPost.mockReset();
    });

    it('requests the reduced labels and assignees selection sizes', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      await repository.fetchProjectItems('test-project-id');

      expect(PROJECT_ITEM_LABELS_FIRST).toBe(20);
      expect(PROJECT_ITEM_ASSIGNEES_FIRST).toBe(10);
      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentQuery).toContain(
        `labels(first: ${PROJECT_ITEM_LABELS_FIRST})`,
      );
      expect(sentQuery).toContain(
        `assignees(first: ${PROJECT_ITEM_ASSIGNEES_FIRST})`,
      );
      expect(sentQuery).not.toContain('labels(first: 100)');
      expect(sentQuery).not.toContain('assignees(first: 20)');
    });

    it('requests body field in the Issue content fragment of the GraphQL query', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      await repository.fetchProjectItems('test-project-id');

      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentQuery).toContain('body');
    });

    it('maps body from Issue content node to ProjectItem.body', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(result).toHaveLength(1);
      expect(result[0].body).toBe('body');
    });

    it('maps optionId from a ProjectV2ItemFieldSingleSelectValue node onto the matching ProjectItem.customFields entry', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'item-cursor-1',
                    fieldValues: {
                      nodes: [
                        {
                          name: 'Feature A',
                          optionId: 'STORY_OPTION_ID_1',
                          field: { name: 'Story' },
                        },
                      ],
                    },
                    content: {
                      repository: { nameWithOwner: 'owner/repo' },
                      number: 1,
                      title: 'Test Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: 'body',
                      createdAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                    },
                  },
                ],
              },
            },
          },
        }),
      );

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(result).toHaveLength(1);
      expect(result[0].customFields).toEqual([
        { name: 'Story', value: 'Feature A', optionId: 'STORY_OPTION_ID_1' },
      ]);
    });

    it('maps updatedAt from a Status ProjectV2ItemFieldSingleSelectValue node onto ProjectItem.statusUpdatedAt', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasPreviousPage: false,
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'item-status-1',
                    fieldValues: {
                      nodes: [
                        {
                          name: 'Todo by human',
                          optionId: 'TODO_OPTION_ID',
                          updatedAt: '2026-12-05T18:00:00Z',
                          field: { name: 'Status' },
                        },
                      ],
                    },
                    content: {
                      repository: { nameWithOwner: 'owner/repo' },
                      number: 2,
                      title: 'Status Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/2',
                      body: 'body',
                      createdAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                    },
                  },
                ],
              },
            },
          },
        }),
      );

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(result[0].statusUpdatedAt).toBe('2026-12-05T18:00:00Z');
      expect(result[0].customFields).toEqual([
        { name: 'Status', value: 'Todo by human', optionId: 'TODO_OPTION_ID' },
      ]);
    });

    it('sets ProjectItem.body to null when content node has no body', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'item-1',
                    fieldValues: { nodes: [] },
                    content: {
                      repository: { nameWithOwner: 'owner/repo' },
                      number: 1,
                      title: 'No Body Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      createdAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                    },
                  },
                ],
              },
            },
          },
        }),
      );

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(result).toHaveLength(1);
      expect(result[0].body).toBeNull();
    });

    it('logs the rateLimit cost of the request in one line', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 0,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [],
              },
            },
            rateLimit: { cost: 3, remaining: 4200 },
          },
        }),
      );
      const consoleLogSpy = jest
        .spyOn(console, 'log')
        .mockImplementation(() => {});
      try {
        await repository.fetchProjectItems('test-project-id');
        expect(consoleLogSpy).toHaveBeenCalledWith(
          expect.stringMatching(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z githubGraphqlClient: query=GetProjectItems cost=3 remaining=4200 caller=GraphqlProjectItemRepository\S*$/,
          ),
        );
      } finally {
        consoleLogSpy.mockRestore();
      }
    });

    it('should sleep between paginated requests to avoid 403', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
      mockPost
        .mockReturnValueOnce(makePageResponse(true, 'cursor-1'))
        .mockReturnValueOnce(makePageResponse(false, 'cursor-2'));

      const resultPromise = repository.fetchProjectItems('test-project-id');
      await jest.advanceTimersByTimeAsync(PAGINATION_DELAY_MS);
      const result = (await resultPromise).issues;

      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(2);
      expect(setTimeoutSpy).toHaveBeenCalledWith(
        expect.any(Function),
        PAGINATION_DELAY_MS,
      );
      setTimeoutSpy.mockRestore();
    });

    it('should throw when response contains GraphQL errors alongside partial data', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockImplementation(() =>
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'item-partial',
                    fieldValues: { nodes: [] },
                    content: {
                      repository: { nameWithOwner: 'owner/repo' },
                      number: 1,
                      title: 'Partial Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: 'body',
                      createdAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                    },
                  },
                ],
              },
            },
          },
          errors: [{ message: 'RATE_LIMITED' }],
        }),
      );

      await expect(
        repository.fetchProjectItems('test-project-id'),
      ).rejects.toThrow('GitHub GraphQL errors: [{"message":"RATE_LIMITED"}]');
    });

    it('should throw when data is null in response', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockImplementation(() =>
        mockJsonResponse({
          data: null,
        }),
      );

      await expect(
        repository.fetchProjectItems('test-project-id'),
      ).rejects.toThrow('No data returned from GitHub API');
    });

    it('should throw when node is null in response', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockImplementation(() =>
        mockJsonResponse({
          data: { node: null },
        }),
      );

      await expect(
        repository.fetchProjectItems('test-project-id'),
      ).rejects.toThrow('No data returned from GitHub API');
    });

    it('should warn and retry when page reports hasNextPage=false but totalCount indicates more items remain', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const makeItemNode = () => ({
        id: 'item-1',
        fieldValues: { nodes: [] },
        content: {
          repository: { nameWithOwner: 'owner/repo', isArchived: false },
          number: 1,
          title: 'Test Issue',
          state: 'OPEN',
          url: 'https://github.com/owner/repo/issues/1',
          body: 'body',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
          author: { login: 'author' },
          labels: { nodes: [] },
          assignees: { nodes: [] },
        },
      });

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              node: {
                items: {
                  totalCount: 5,
                  pageInfo: {
                    endCursor: 'cursor-1',
                    startCursor: 'cursor-start',
                    hasNextPage: false,
                  },
                  nodes: [makeItemNode()],
                },
              },
            },
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              node: {
                items: {
                  totalCount: 1,
                  pageInfo: {
                    endCursor: 'cursor-1',
                    startCursor: 'cursor-start',
                    hasNextPage: false,
                  },
                  nodes: [makeItemNode()],
                },
              },
            },
          }),
        );

      try {
        const result = await repository.fetchProjectItems('test-project-id');

        expect(result.issues).toHaveLength(1);
        expect(result.issues[0].id).toBe('item-1');
        expect(mockPost).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            'fetchProjectItems: page 1 has 1 nodes with hasNextPage=false but only 1/5 items accumulated',
          ),
        );
        expect(result.inconsistencyMessage).toBeNull();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('should warn and return empty array when page has no nodes but totalCount is positive even after retry', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const inconsistentPage = () =>
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 2,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [],
              },
            },
          },
        });

      mockPost
        .mockReturnValueOnce(inconsistentPage())
        .mockReturnValueOnce(inconsistentPage());

      try {
        const result = await repository.fetchProjectItems('test-project-id');

        expect(result.issues).toHaveLength(0);
        expect(mockPost).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            'fetchProjectItems: expected 2 items but accumulated 0',
          ),
        );
        expect(result.inconsistencyMessage).not.toBeNull();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('should warn and return accumulated items when the final page reports totalCount = 0 after accumulating items', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const makeItemNode = () => ({
        id: 'item-1',
        fieldValues: { nodes: [] },
        content: {
          repository: { nameWithOwner: 'owner/repo', isArchived: false },
          number: 1,
          title: 'Test Issue',
          state: 'OPEN',
          url: 'https://github.com/owner/repo/issues/1',
          body: 'body',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
          author: { login: 'author' },
          labels: { nodes: [] },
          assignees: { nodes: [] },
        },
      });

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              node: {
                items: {
                  totalCount: 0,
                  pageInfo: {
                    endCursor: 'cursor-1',
                    startCursor: 'cursor-start',
                    hasNextPage: false,
                  },
                  nodes: [makeItemNode()],
                },
              },
            },
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              node: {
                items: {
                  totalCount: 1,
                  pageInfo: {
                    endCursor: 'cursor-1',
                    startCursor: 'cursor-start',
                    hasNextPage: false,
                  },
                  nodes: [makeItemNode()],
                },
              },
            },
          }),
        );

      try {
        const result = (await repository.fetchProjectItems('test-project-id'))
          .issues;

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('item-1');
        expect(mockPost).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            'fetchProjectItems: expected 0 items but accumulated 1',
          ),
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('should not sleep on first request when there is only one page', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
      mockPost.mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(1);
      expect(setTimeoutSpy).not.toHaveBeenCalledWith(
        expect.any(Function),
        PAGINATION_DELAY_MS,
      );
      setTimeoutSpy.mockRestore();
    });

    it('should skip items with FORBIDDEN content access and return the remaining valid items', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 2,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'item-valid',
                    fieldValues: { nodes: [] },
                    content: {
                      repository: {
                        nameWithOwner: 'owner/repo',
                        isArchived: false,
                      },
                      number: 1,
                      title: 'Valid Issue',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: null,
                      createdAt: '2024-01-01T00:00:00Z',
                      updatedAt: '2024-01-01T00:00:00Z',
                      author: { login: 'user' },
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                      stateReason: null,
                    },
                  },
                  {
                    id: 'item-forbidden',
                    fieldValues: { nodes: [] },
                    content: null,
                  },
                ],
              },
            },
          },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['node', 'items', 'nodes', 1, 'content'],
              message:
                '`example-org` forbids access via a personal access token (classic).',
            },
          ],
        }),
      );

      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});
      try {
        const result = (await repository.fetchProjectItems('test-project-id'))
          .issues;
        expect(result).toHaveLength(1);
        expect(result[0].number).toBe(1);
        expect(consoleWarnSpy).toHaveBeenCalledWith(
          expect.stringContaining('FORBIDDEN'),
        );
      } finally {
        consoleWarnSpy.mockRestore();
      }
    });

    it('should throw when errors include a non-FORBIDDEN type alongside FORBIDDEN', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost.mockImplementation(() =>
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 2,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  { id: 'item-1', fieldValues: { nodes: [] }, content: null },
                  { id: 'item-2', fieldValues: { nodes: [] }, content: null },
                ],
              },
            },
          },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['node', 'items', 'nodes', 0, 'content'],
              message: 'FORBIDDEN',
            },
            {
              type: 'INTERNAL',
              path: ['node', 'items', 'nodes', 1, 'content'],
              message: 'Internal server error',
            },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItems('test-project-id'),
      ).rejects.toThrow('GitHub GraphQL errors:');
    });

    it('should stringify full response errors payload including extensions when callGraphql throws', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockImplementation(() =>
        mockJsonResponse({
          errors: [
            {
              message: 'Something went wrong while executing your query.',
              path: ['node', 'items', 'nodes', 7, 'id'],
              locations: [{ line: 11, column: 11 }],
              extensions: { code: 'INTERNAL' },
            },
          ],
        }),
      );

      let capturedError: unknown = null;
      await expect(
        repository
          .fetchProjectItems('test-project-id')
          .catch((error: unknown) => {
            capturedError = error;
            throw error;
          }),
      ).rejects.toThrow(/^GitHub GraphQL errors: /);
      expect(capturedError).toBeInstanceOf(Error);
      const message = extractErrorMessage(capturedError);
      expect(message).toContain('"extensions":{"code":"INTERNAL"}');
      expect(message).toContain('"path":["node","items","nodes",7,"id"]');
      expect(message).toContain('"locations":[{"line":11,"column":11}]');
    });

    it('should fall back to half the page size when first=100 fails and first=50 succeeds', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const failingResponse = mockJsonResponse({
        errors: [
          { message: 'Something went wrong while executing your query.' },
        ],
      });
      const successPageResponse = makePageResponse(false, 'cursor-1', 1);

      mockPost
        .mockReturnValueOnce(failingResponse)
        .mockReturnValueOnce(successPageResponse);

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(1);
      expect(extractRequestedFirstFromMockCall(mockPost.mock.calls[0])).toBe(
        100,
      );
      expect(extractRequestedFirstFromMockCall(mockPost.mock.calls[1])).toBe(
        50,
      );
    });

    it('should exhaust halving down to first=1 and rethrow the stringified errors payload', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockImplementation(() =>
        mockJsonResponse({
          errors: [
            {
              message: 'Something went wrong while executing your query.',
              extensions: { code: 'INTERNAL' },
            },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItems('test-project-id'),
      ).rejects.toThrow(
        /GitHub GraphQL errors: .*"extensions":\{"code":"INTERNAL"\}.*/,
      );

      expect(mockPost).toHaveBeenCalledTimes(7);
      const requestedFirstSeries = mockPost.mock.calls.map((call) =>
        extractRequestedFirstFromMockCall(call),
      );
      expect(requestedFirstSeries).toEqual([100, 50, 25, 12, 6, 3, 1]);
    });

    const makeForbiddenContentResponse = (
      accessibleNodeId: string,
      forbiddenNodeIndex: number,
      totalCount: number,
      hasNextPage: boolean,
      endCursor: string,
    ) =>
      mockJsonResponse({
        data: {
          node: {
            items: {
              totalCount,
              pageInfo: {
                endCursor,
                startCursor: 'cursor-start',
                hasNextPage,
              },
              nodes: [
                {
                  id: accessibleNodeId,
                  fieldValues: { nodes: [] },
                  content: {
                    repository: {
                      nameWithOwner: 'owner/repo',
                      isArchived: false,
                    },
                    number: 1,
                    title: 'Accessible Issue',
                    state: 'OPEN',
                    url: 'https://github.com/owner/repo/issues/1',
                    body: 'body',
                    createdAt: '2024-01-01T00:00:00Z',
                    updatedAt: '2024-01-01T00:00:00Z',
                    author: { login: 'author' },
                    labels: { nodes: [] },
                    assignees: { nodes: [] },
                  },
                },
                {
                  id: 'item-forbidden',
                  fieldValues: { nodes: [] },
                  content: null,
                },
              ],
            },
          },
        },
        errors: [
          {
            type: 'FORBIDDEN',
            path: ['node', 'items', 'nodes', forbiddenNodeIndex, 'content'],
            message:
              '`example-org` forbids access via a personal access token (classic). Please use a GitHub App, OAuth App, or a personal access token with fine-grained permissions.',
          },
        ],
      });

    it('should return accessible items without throwing when one item has a FORBIDDEN content error', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        makeForbiddenContentResponse('item-1', 1, 2, false, 'cursor-1'),
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      try {
        const result = (await repository.fetchProjectItems('test-project-id'))
          .issues;

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('item-1');
        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('FORBIDDEN'),
        );
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('should not issue halving retries when the only errors are FORBIDDEN content errors', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        makeForbiddenContentResponse('item-1', 1, 2, false, 'cursor-1'),
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      try {
        await repository.fetchProjectItems('test-project-id');

        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(extractRequestedFirstFromMockCall(mockPost.mock.calls[0])).toBe(
          100,
        );
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('should continue to the next page using endCursor after a page with FORBIDDEN content items', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost
        .mockReturnValueOnce(
          makeForbiddenContentResponse('item-1', 1, 3, true, 'cursor-1'),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              node: {
                items: {
                  totalCount: 3,
                  pageInfo: {
                    endCursor: 'cursor-2',
                    startCursor: 'cursor-1',
                    hasNextPage: false,
                  },
                  nodes: [
                    {
                      id: 'item-3',
                      fieldValues: { nodes: [] },
                      content: {
                        repository: {
                          nameWithOwner: 'owner/repo',
                          isArchived: false,
                        },
                        number: 3,
                        title: 'Second Page Issue',
                        state: 'OPEN',
                        url: 'https://github.com/owner/repo/issues/3',
                        body: 'body 3',
                        createdAt: '2024-01-01T00:00:00Z',
                        updatedAt: '2024-01-01T00:00:00Z',
                        author: { login: 'author' },
                        labels: { nodes: [] },
                        assignees: { nodes: [] },
                      },
                    },
                  ],
                },
              },
            },
          }),
        );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      try {
        const resultPromise = repository.fetchProjectItems('test-project-id');
        await jest.advanceTimersByTimeAsync(PAGINATION_DELAY_MS);
        const result = (await resultPromise).issues;

        expect(result).toHaveLength(2);
        expect(result.map((r) => r.id)).toEqual(['item-1', 'item-3']);
        expect(mockPost).toHaveBeenCalledTimes(2);
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('should still throw when FORBIDDEN content errors are mixed with other error types', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValue(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 2,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [],
              },
            },
          },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['node', 'items', 'nodes', 1, 'content'],
              message: '`example-org` forbids access.',
            },
            { message: 'Something else went wrong.' },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItems('test-project-id'),
      ).rejects.toThrow('GitHub GraphQL errors:');
    });

    it('should still throw when FORBIDDEN error path points to a non-content field', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValue(
        mockJsonResponse({
          data: null,
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['node', 'items', 'nodes', 0, 'id'],
              message: 'FORBIDDEN',
            },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItems('test-project-id'),
      ).rejects.toThrow('GitHub GraphQL errors:');
    });

    it('skips null entries in closingIssuesReferences nodes from nested FORBIDDEN access', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'item-1',
                    fieldValues: { nodes: [] },
                    content: {
                      repository: {
                        nameWithOwner: 'owner/repo',
                        isArchived: false,
                      },
                      number: 1,
                      title: 'Issue with partial closing refs',
                      state: 'OPEN',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: 'body',
                      createdAt: '2024-01-01T00:00:00Z',
                      updatedAt: '2024-01-01T00:00:00Z',
                      author: { login: 'author' },
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                      closingIssuesReferences: {
                        nodes: [
                          null,
                          { url: 'https://github.com/owner/repo/issues/42' },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          },
          errors: [
            {
              type: 'FORBIDDEN',
              path: [
                'node',
                'items',
                'nodes',
                0,
                'content',
                'closingIssuesReferences',
                'nodes',
                0,
              ],
              message:
                '`example-org` forbids access via a personal access token (classic).',
            },
          ],
        }),
      );

      try {
        const result = (await repository.fetchProjectItems('test-project-id'))
          .issues;

        expect(result).toHaveLength(1);
        expect(result[0].closingIssueReferenceUrls).toEqual([
          'https://github.com/owner/repo/issues/42',
        ]);
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('skipping null closingIssuesReferences node'),
        );
      } finally {
        consoleSpy.mockRestore();
      }
    });

    describe('plainCrossRepoIssueReferenceUrls extraction', () => {
      const buildItemNode = (
        body: string | null,
        nameWithOwner = 'owner/repo',
      ) => ({
        id: 'item-1',
        fieldValues: { nodes: [] },
        content: {
          repository: { nameWithOwner, isArchived: false },
          number: 1,
          title: 'title',
          state: 'OPEN',
          url: `https://github.com/${nameWithOwner}/issues/1`,
          body,
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
          author: { login: 'author' },
          labels: { nodes: [] },
          assignees: { nodes: [] },
        },
      });

      const fetchPlainCrossRepoIssueReferenceUrls = async (
        body: string | null,
      ): Promise<string[]> => {
        const repository = new GraphqlProjectItemRepository(
          new LocalStorageRepository(),
          'dummy-token',
        );
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            data: {
              node: {
                items: {
                  totalCount: 1,
                  pageInfo: {
                    endCursor: 'cursor-1',
                    startCursor: 'cursor-start',
                    hasNextPage: false,
                  },
                  nodes: [buildItemNode(body)],
                },
              },
            },
          }),
        );

        const result = (await repository.fetchProjectItems('test-project-id'))
          .issues;
        expect(result).toHaveLength(1);
        return result[0].plainCrossRepoIssueReferenceUrls;
      };

      const extractionTestCases: {
        name: string;
        body: string | null;
        expected: string[];
      }[] = [
        {
          name: 'excludes a bare-text cross-repo issue URL that is not on a Ref line',
          body: 'See https://github.com/other/repo/issues/99 for details',
          expected: [],
        },
        {
          name: 'excludes a cross-repo issue URL embedded in markdown link syntax outside a Ref line',
          body: 'See [this](https://github.com/other/repo/issues/99) for details',
          expected: [],
        },
        {
          name: 'excludes a same-repository URL',
          body: 'See https://github.com/owner/repo/issues/5 for details',
          expected: [],
        },
        {
          name: 'extracts a same-repository URL from a Ref line',
          body: 'Ref https://github.com/owner/repo/issues/5',
          expected: ['https://github.com/owner/repo/issues/5'],
        },
        {
          name: 'de-duplicates the same URL named by two Ref lines',
          body: 'Ref https://github.com/other/repo/issues/99\nRef https://github.com/other/repo/issues/99',
          expected: ['https://github.com/other/repo/issues/99'],
        },
        {
          name: 'returns only the Ref line URL when a bullet names another cross-repo issue',
          body: 'Ref https://github.com/other/repo/issues/99\n- https://github.com/other/repo/issues/100',
          expected: ['https://github.com/other/repo/issues/99'],
        },
        {
          name: 'returns an empty array when body is null',
          body: null,
          expected: [],
        },
        {
          name: 'returns an empty array when body is an empty string',
          body: '',
          expected: [],
        },
        {
          name: 'excludes a cross-repo pull request URL that is not on a Ref line',
          body: 'See https://github.com/other/repo/pull/7',
          expected: [],
        },
        {
          name: 'excludes a cross-repo pull request URL named by a Ref line',
          body: 'Ref https://github.com/other/repo/pull/7',
          expected: [],
        },
        {
          name: 'extracts a cross-repo issue URL named by a Ref line',
          body: 'Ref https://github.com/other/repo/issues/99',
          expected: ['https://github.com/other/repo/issues/99'],
        },
      ];
      it.each(extractionTestCases)('$name', async ({ body, expected }) => {
        const plainCrossRepoIssueReferenceUrls =
          await fetchPlainCrossRepoIssueReferenceUrls(body);
        expect(plainCrossRepoIssueReferenceUrls).toEqual(expected);
      });
    });

    it('should sleep the 5000ms blanket delay between pages', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
      mockPost
        .mockReturnValueOnce(makePageResponse(true, 'cursor-1'))
        .mockReturnValueOnce(makePageResponse(false, 'cursor-2'));

      const resultPromise = repository.fetchProjectItems('test-project-id');
      await jest.advanceTimersByTimeAsync(PAGINATION_DELAY_MS);
      const result = (await resultPromise).issues;

      expect(result).toHaveLength(2);
      expect(PAGINATION_DELAY_MS).toBe(5000);
      expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 5000);
      setTimeoutSpy.mockRestore();
    });

    it('should back off and retry once when GitHub responds 429, then succeed', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockRejectedJsonResponse(makeHttpError(429, { 'retry-after': '3' })),
        )
        .mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      const resultPromise = repository.fetchProjectItems('test-project-id');
      await jest.advanceTimersByTimeAsync(3000);
      const result = (await resultPromise).issues;

      expect(result).toHaveLength(1);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('should honor the retry-after header duration before retrying after a 429', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockRejectedJsonResponse(makeHttpError(429, { 'retry-after': '7' })),
        )
        .mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      const resultPromise = repository.fetchProjectItems('test-project-id');
      await jest.advanceTimersByTimeAsync(6999);
      expect(mockPost).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      const result = (await resultPromise).issues;

      expect(result).toHaveLength(1);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('should wait until x-ratelimit-reset when 403 has no retry-after and remaining is 0', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const resetEpochSeconds = Math.floor(Date.now() / 1000) + 4;
      mockPost
        .mockReturnValueOnce(
          mockRejectedJsonResponse(
            makeHttpError(403, {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            }),
          ),
        )
        .mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      const resultPromise = repository.fetchProjectItems('test-project-id');
      await jest.advanceTimersByTimeAsync(5000);
      const result = (await resultPromise).issues;

      expect(result).toHaveLength(1);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('should give up and rethrow after exhausting rate-limit retries', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockRejectedJsonResponse(makeHttpError(429, { 'retry-after': '1' })),
      );

      const resultPromise = repository
        .fetchProjectItems('test-project-id')
        .catch((error: unknown) => error);
      await jest.runAllTimersAsync();
      const caught = await resultPromise;

      expect(caught).toBeInstanceOf(HTTPError);
      expect(mockPost).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
    }, 30000);

    it('should not let the page-size halving fallback re-issue a rate-limit request', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockRejectedJsonResponse(makeHttpError(429, { 'retry-after': '1' })),
      );

      const resultPromise = repository
        .fetchProjectItems('test-project-id')
        .catch((error: unknown) => error);
      await jest.runAllTimersAsync();
      await resultPromise;

      const requestedFirstSeries = mockPost.mock.calls.map((call) =>
        extractRequestedFirstFromMockCall(call),
      );
      expect(requestedFirstSeries.every((first) => first === 100)).toBe(true);
    }, 30000);

    it('should back off and retry with the same page size (not halved) when GitHub reports a body-embedded RATE_LIMIT error, then succeed', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            errors: [
              {
                type: 'RATE_LIMIT',
                code: 'graphql_rate_limit',
                message: 'API rate limit exceeded for installation ID 123.',
              },
            ],
          }),
        )
        .mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      const resultPromise = repository.fetchProjectItems('test-project-id');
      await jest.advanceTimersByTimeAsync(RATE_LIMIT_DEFAULT_BACKOFF_MS - 1);
      expect(mockPost).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      const result = (await resultPromise).issues;

      expect(result).toHaveLength(1);
      expect(mockPost).toHaveBeenCalledTimes(2);
      const requestedFirstSeries = mockPost.mock.calls.map((call) =>
        extractRequestedFirstFromMockCall(call),
      );
      expect(requestedFirstSeries).toEqual([100, 100]);
    });

    it('should throw after exhausting rate-limit retries on a persistent body-embedded RATE_LIMIT error without ever halving the page size', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              type: 'RATE_LIMIT',
              code: 'graphql_rate_limit',
              message: 'API rate limit exceeded for installation ID 123.',
            },
          ],
        }),
      );

      const resultPromise = repository
        .fetchProjectItems('test-project-id')
        .catch((error: unknown) => error);
      await jest.runAllTimersAsync();
      const caught = await resultPromise;

      expect(caught).toBeInstanceOf(Error);
      expect(mockPost).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
      const requestedFirstSeries = mockPost.mock.calls.map((call) =>
        extractRequestedFirstFromMockCall(call),
      );
      expect(requestedFirstSeries.every((first) => first === 100)).toBe(true);
    }, 30000);

    it('should emit a console.warn and skip items whose content or repository is null', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'PVTI_null_content',
                    fieldValues: { nodes: [] },
                    content: null,
                  },
                ],
              },
            },
          },
        }),
      );

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(result).toHaveLength(0);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'fetchProjectItems: skipping item with null content or repository. itemId: PVTI_null_content',
        ),
      );
      warnSpy.mockRestore();
    });

    it('requests stateReason in the Issue content fragment of the GraphQL query', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      await repository.fetchProjectItems('test-project-id');

      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentQuery).toContain('stateReason');
    });

    it('maps stateReason REOPENED from Issue content node to ProjectItem.stateReason', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: {
                  endCursor: 'cursor-1',
                  startCursor: 'cursor-start',
                  hasNextPage: false,
                },
                nodes: [
                  {
                    id: 'item-1',
                    fieldValues: { nodes: [] },
                    content: {
                      repository: { nameWithOwner: 'owner/repo' },
                      number: 1,
                      title: 'Test Issue',
                      state: 'OPEN',
                      stateReason: 'REOPENED',
                      url: 'https://github.com/owner/repo/issues/1',
                      body: 'body',
                      createdAt: '2024-01-01T00:00:00Z',
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                    },
                  },
                ],
              },
            },
          },
        }),
      );

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(result).toHaveLength(1);
      expect(result[0].stateReason).toBe('REOPENED');
    });

    it('maps stateReason to null when the field is absent from the content node', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(makePageResponse(false, 'cursor-1', 1));

      const result = (await repository.fetchProjectItems('test-project-id'))
        .issues;

      expect(result).toHaveLength(1);
      expect(result[0].stateReason).toBeNull();
    });
  });

  const extractRequestedVariablesFromMockCall = (
    call: unknown,
  ): Record<string, unknown> | undefined => {
    if (!Array.isArray(call)) {
      return undefined;
    }
    const second: unknown = call[1];
    if (!isRecord(second)) {
      return undefined;
    }
    const json: unknown = second.json;
    if (!isRecord(json)) {
      return undefined;
    }
    const variables: unknown = json.variables;
    return isRecord(variables) ? variables : undefined;
  };

  describe('fetchProjectItemsLight', () => {
    const makeLightPageResponse = (
      hasNextPage: boolean,
      endCursor: string,
      nodes: {
        id: string;
        updatedAt: string;
        content: { url: string; number: number } | null;
      }[],
      totalCount = nodes.length,
    ) =>
      mockJsonResponse({
        data: {
          node: {
            items: {
              totalCount,
              pageInfo: { endCursor, hasNextPage },
              nodes,
            },
          },
        },
      });

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
      mockPost.mockReset();
    });

    it('requests only id, updatedAt and content url/number without fieldValues and passes the query filter', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        makeLightPageResponse(false, 'cursor-1', [
          {
            id: 'PVTI_1',
            updatedAt: '2026-07-07T10:00:00Z',
            content: {
              url: 'https://github.com/o/r/issues/1',
              number: 1,
            },
          },
        ]),
      );

      const result = (
        await repository.fetchProjectItemsLight(
          'test-project-id',
          'updated:>=2026-07-07',
        )
      ).lightItems;

      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentQuery).toContain('updatedAt');
      expect(sentQuery).toContain('url');
      expect(sentQuery).toContain('number');
      expect(sentQuery).not.toContain('fieldValues');
      const sentVariables = extractRequestedVariablesFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentVariables?.query).toBe('updated:>=2026-07-07');
      expect(result).toEqual([
        {
          id: 'PVTI_1',
          updatedAt: '2026-07-07T10:00:00Z',
          url: 'https://github.com/o/r/issues/1',
          number: 1,
        },
      ]);
    });

    it('paginates all pages and accumulates every light item', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost
        .mockReturnValueOnce(
          makeLightPageResponse(
            true,
            'cursor-1',
            [
              {
                id: 'PVTI_1',
                updatedAt: '2026-07-07T10:00:00Z',
                content: { url: 'https://github.com/o/r/issues/1', number: 1 },
              },
            ],
            2,
          ),
        )
        .mockReturnValueOnce(
          makeLightPageResponse(
            false,
            'cursor-2',
            [
              {
                id: 'PVTI_2',
                updatedAt: '2026-07-07T11:00:00Z',
                content: { url: 'https://github.com/o/r/issues/2', number: 2 },
              },
            ],
            2,
          ),
        );

      const resultPromise = repository.fetchProjectItemsLight(
        'test-project-id',
        'updated:>=2026-07-07',
      );
      await jest.advanceTimersByTimeAsync(PAGINATION_DELAY_MS);
      const result = (await resultPromise).lightItems;

      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(result.map((item) => item.id)).toEqual(['PVTI_1', 'PVTI_2']);
    });

    it('skips nodes whose content has no url (draft items) but still counts them for totalCount', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        makeLightPageResponse(
          false,
          'cursor-1',
          [
            {
              id: 'PVTI_draft',
              updatedAt: '2026-07-07T10:00:00Z',
              content: null,
            },
            {
              id: 'PVTI_1',
              updatedAt: '2026-07-07T10:00:00Z',
              content: { url: 'https://github.com/o/r/issues/1', number: 1 },
            },
          ],
          2,
        ),
      );

      const result = (
        await repository.fetchProjectItemsLight(
          'test-project-id',
          'updated:>=2026-07-07',
        )
      ).lightItems;

      expect(result.map((item) => item.id)).toEqual(['PVTI_1']);
    });

    it('retries the full fetch exactly once when the last page reports fewer accumulated items than totalCount and returns the consistent retry result', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost
        .mockReturnValueOnce(
          makeLightPageResponse(
            false,
            'cursor-1',
            [
              {
                id: 'PVTI_1',
                updatedAt: '2026-07-07T10:00:00Z',
                content: { url: 'https://github.com/o/r/issues/1', number: 1 },
              },
            ],
            2,
          ),
        )
        .mockReturnValueOnce(
          makeLightPageResponse(
            false,
            'cursor-1',
            [
              {
                id: 'PVTI_1',
                updatedAt: '2026-07-07T10:00:00Z',
                content: { url: 'https://github.com/o/r/issues/1', number: 1 },
              },
              {
                id: 'PVTI_2',
                updatedAt: '2026-07-07T11:00:00Z',
                content: { url: 'https://github.com/o/r/issues/2', number: 2 },
              },
            ],
            2,
          ),
        );

      const result = (
        await repository.fetchProjectItemsLight(
          'test-project-id',
          'updated:>=2026-07-07',
        )
      ).lightItems;

      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(result.map((item) => item.id)).toEqual(['PVTI_1', 'PVTI_2']);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'page 1 has 1 nodes with hasNextPage=false but only 1/2 items accumulated',
        ),
      );
      warnSpy.mockRestore();
    });

    it('warns and returns the accumulated items without throwing when the retry is still inconsistent', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const inconsistentPage = () =>
        makeLightPageResponse(
          false,
          'cursor-1',
          [
            {
              id: 'PVTI_1',
              updatedAt: '2026-07-07T10:00:00Z',
              content: { url: 'https://github.com/o/r/issues/1', number: 1 },
            },
          ],
          2,
        );
      mockPost
        .mockReturnValueOnce(inconsistentPage())
        .mockReturnValueOnce(inconsistentPage());

      const result = (
        await repository.fetchProjectItemsLight(
          'test-project-id',
          'updated:>=2026-07-07',
        )
      ).lightItems;

      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(result.map((item) => item.id)).toEqual(['PVTI_1']);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'page 1 has 1 nodes with hasNextPage=false but only 1/2 items accumulated',
        ),
      );
      warnSpy.mockRestore();
    });

    it('retries exactly once when the accumulated count exceeds totalCount after the loop and returns the consistent retry result', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost
        .mockReturnValueOnce(
          makeLightPageResponse(
            false,
            'cursor-1',
            [
              {
                id: 'PVTI_1',
                updatedAt: '2026-07-07T10:00:00Z',
                content: { url: 'https://github.com/o/r/issues/1', number: 1 },
              },
              {
                id: 'PVTI_2',
                updatedAt: '2026-07-07T11:00:00Z',
                content: { url: 'https://github.com/o/r/issues/2', number: 2 },
              },
            ],
            1,
          ),
        )
        .mockReturnValueOnce(
          makeLightPageResponse(
            false,
            'cursor-1',
            [
              {
                id: 'PVTI_1',
                updatedAt: '2026-07-07T10:00:00Z',
                content: { url: 'https://github.com/o/r/issues/1', number: 1 },
              },
            ],
            1,
          ),
        );

      const result = (
        await repository.fetchProjectItemsLight(
          'test-project-id',
          'updated:>=2026-07-07',
        )
      ).lightItems;

      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(result.map((item) => item.id)).toEqual(['PVTI_1']);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('expected 1 items but accumulated 2'),
      );
      warnSpy.mockRestore();
    });

    it('should skip FORBIDDEN content errors and return accessible items without throwing', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 2,
                pageInfo: { endCursor: 'cursor-1', hasNextPage: false },
                nodes: [
                  {
                    id: 'PVTI_accessible',
                    updatedAt: '2026-07-07T10:00:00Z',
                    content: {
                      url: 'https://github.com/o/r/issues/1',
                      number: 1,
                    },
                  },
                  {
                    id: 'PVTI_forbidden',
                    updatedAt: '2026-07-07T10:00:00Z',
                    content: null,
                  },
                ],
              },
            },
          },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['node', 'items', 'nodes', 1, 'content'],
              message:
                '`example-org` forbids access via a personal access token (classic).',
            },
          ],
        }),
      );

      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});
      try {
        const result = (
          await repository.fetchProjectItemsLight(
            'test-project-id',
            'updated:>=2026-07-07',
          )
        ).lightItems;
        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('PVTI_accessible');
        expect(consoleWarnSpy).toHaveBeenCalledWith(
          expect.stringContaining('FORBIDDEN'),
        );
      } finally {
        consoleWarnSpy.mockRestore();
      }
    });

    it('should still throw when FORBIDDEN content errors are mixed with other error types', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                totalCount: 2,
                pageInfo: { endCursor: 'cursor-1', hasNextPage: false },
                nodes: [],
              },
            },
          },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['node', 'items', 'nodes', 1, 'content'],
              message: '`example-org` forbids access.',
            },
            { message: 'Something else went wrong.' },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItemsLight(
          'test-project-id',
          'updated:>=2026-07-07',
        ),
      ).rejects.toThrow('GitHub GraphQL errors:');
    });

    it('should still throw when FORBIDDEN error path points to a non-content field', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: null,
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['node', 'items', 'nodes', 0, 'id'],
              message: 'FORBIDDEN',
            },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItemsLight(
          'test-project-id',
          'updated:>=2026-07-07',
        ),
      ).rejects.toThrow('GitHub GraphQL errors:');
    });

    it('should back off and retry once when GitHub reports a body-embedded RATE_LIMIT error, then succeed', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            errors: [
              {
                type: 'RATE_LIMIT',
                code: 'graphql_rate_limit',
                message: 'API rate limit exceeded for installation ID 123.',
              },
            ],
          }),
        )
        .mockReturnValueOnce(
          makeLightPageResponse(false, 'cursor-1', [
            {
              id: 'PVTI_1',
              updatedAt: '2026-07-07T10:00:00Z',
              content: {
                url: 'https://github.com/o/r/issues/1',
                number: 1,
              },
            },
          ]),
        );

      const resultPromise = repository.fetchProjectItemsLight(
        'test-project-id',
        'updated:>=2026-07-07',
      );
      await jest.advanceTimersByTimeAsync(RATE_LIMIT_DEFAULT_BACKOFF_MS - 1);
      expect(mockPost).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      const result = (await resultPromise).lightItems;

      expect(result).toHaveLength(1);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('should throw after exhausting rate-limit retries on a persistent body-embedded RATE_LIMIT error', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              type: 'RATE_LIMIT',
              code: 'graphql_rate_limit',
              message: 'API rate limit exceeded for installation ID 123.',
            },
          ],
        }),
      );

      const resultPromise = repository
        .fetchProjectItemsLight('test-project-id', 'updated:>=2026-07-07')
        .catch((error: unknown) => error);
      await jest.runAllTimersAsync();
      const caught = await resultPromise;

      expect(caught).toBeInstanceOf(Error);
      expect(mockPost).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
    }, 30000);
  });

  describe('fetchProjectItemsByIds', () => {
    const makeByIdsResponse = (nodes: (Record<string, unknown> | null)[]) =>
      mockJsonResponse({
        data: {
          nodes,
        },
      });

    const makeDetailNode = (id: string, url: string, title: string) => ({
      id,
      fieldValues: {
        nodes: [
          {
            name: 'In Progress',
            field: { name: 'Status' },
          },
        ],
      },
      content: {
        repository: { nameWithOwner: 'o/r' },
        number: 1,
        title,
        state: 'OPEN',
        url,
        createdAt: '2026-07-01T00:00:00Z',
        updatedAt: '2026-07-07T10:00:00Z',
        author: { login: 'octocat' },
        labels: { nodes: [{ name: 'bug' }] },
        assignees: { nodes: [{ login: 'octocat' }] },
      },
    });

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
      mockPost.mockReset();
    });

    it('returns an empty array and makes no request when ids is empty', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      const result = await repository.fetchProjectItemsByIds([]);

      expect(result).toEqual([]);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('fetches full detail via nodes(ids:) and maps each to a ProjectItem', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        makeByIdsResponse([
          makeDetailNode('PVTI_1', 'https://github.com/o/r/issues/1', 'first'),
          null,
        ]),
      );

      const result = await repository.fetchProjectItemsByIds(['PVTI_1', 'bad']);

      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentQuery).toContain('nodes(ids: $ids)');
      expect(sentQuery).toContain('... on ProjectV2Item');
      expect(sentQuery).toContain('fieldValues');
      const sentVariables = extractRequestedVariablesFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentVariables?.ids).toEqual(['PVTI_1', 'bad']);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(
        expect.objectContaining({
          id: 'PVTI_1',
          url: 'https://github.com/o/r/issues/1',
          title: 'first',
          body: null,
          labels: ['bug'],
          assignees: ['octocat'],
          customFields: [{ name: 'Status', value: 'In Progress' }],
        }),
      );
    });

    it('batches ids into groups of at most 100', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const ids = Array.from(
        { length: 150 },
        (_unused, index) => `PVTI_${index}`,
      );
      mockPost
        .mockReturnValueOnce(makeByIdsResponse([]))
        .mockReturnValueOnce(makeByIdsResponse([]));

      const resultPromise = repository.fetchProjectItemsByIds(ids);
      await jest.advanceTimersByTimeAsync(PAGINATION_DELAY_MS);
      await resultPromise;

      expect(mockPost).toHaveBeenCalledTimes(2);
      const firstBatch = extractRequestedVariablesFromMockCall(
        mockPost.mock.calls[0],
      );
      const secondBatch = extractRequestedVariablesFromMockCall(
        mockPost.mock.calls[1],
      );
      expect(firstBatch?.ids).toHaveLength(100);
      expect(secondBatch?.ids).toHaveLength(50);
    });

    it('returns accessible items without throwing when a FORBIDDEN error appears on a nodes-batch content path', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            nodes: [
              makeDetailNode(
                'PVTI_1',
                'https://github.com/o/r/issues/1',
                'accessible',
              ),
              {
                id: 'PVTI_2',
                fieldValues: { nodes: [] },
                content: null,
              },
            ],
          },
          errors: [
            {
              type: 'FORBIDDEN',
              path: [
                'nodes',
                1,
                'content',
                'closingIssuesReferences',
                'nodes',
                0,
              ],
              message:
                '`example-org` forbids access via a personal access token (classic).',
            },
          ],
        }),
      );

      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});
      try {
        const result = await repository.fetchProjectItemsByIds([
          'PVTI_1',
          'PVTI_2',
        ]);
        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('PVTI_1');
        expect(consoleWarnSpy).toHaveBeenCalledWith(
          expect.stringContaining('FORBIDDEN'),
        );
      } finally {
        consoleWarnSpy.mockRestore();
      }
    });

    it('throws when response.data is entirely null even if the error type would otherwise be tolerated', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: null,
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['nodes', 0],
              message: 'Could not resolve to a node',
            },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItemsByIds(['PVTI_1']),
      ).rejects.toThrow('GitHub GraphQL errors');
    });

    it('throws when FORBIDDEN errors are present but data is null in fetchProjectItemsByIds', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: null,
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['nodes', 0, 'content'],
              message:
                '`example-org` forbids access via a personal access token (classic).',
            },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItemsByIds(['PVTI_1']),
      ).rejects.toThrow('GitHub GraphQL errors');
    });

    it('still throws when a FORBIDDEN error path does not start with nodes[N].content in fetchProjectItemsByIds', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: { nodes: [] },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['nodes', 0, 'id'],
              message: 'FORBIDDEN',
            },
          ],
        }),
      );

      await expect(
        repository.fetchProjectItemsByIds(['PVTI_1']),
      ).rejects.toThrow('GitHub GraphQL errors:');
    });

    it('should back off and retry once when GitHub reports a body-embedded RATE_LIMIT error, then succeed', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            errors: [
              {
                type: 'RATE_LIMIT',
                code: 'graphql_rate_limit',
                message: 'API rate limit exceeded for installation ID 123.',
              },
            ],
          }),
        )
        .mockReturnValueOnce(
          makeByIdsResponse([
            makeDetailNode(
              'PVTI_1',
              'https://github.com/o/r/issues/1',
              'first',
            ),
          ]),
        );

      const resultPromise = repository.fetchProjectItemsByIds(['PVTI_1']);
      await jest.advanceTimersByTimeAsync(RATE_LIMIT_DEFAULT_BACKOFF_MS - 1);
      expect(mockPost).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      const result = await resultPromise;

      expect(result).toHaveLength(1);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('should throw after exhausting rate-limit retries on a persistent body-embedded RATE_LIMIT error', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              type: 'RATE_LIMIT',
              code: 'graphql_rate_limit',
              message: 'API rate limit exceeded for installation ID 123.',
            },
          ],
        }),
      );

      const resultPromise = repository
        .fetchProjectItemsByIds(['PVTI_1'])
        .catch((error: unknown) => error);
      await jest.runAllTimersAsync();
      const caught = await resultPromise;

      expect(caught).toBeInstanceOf(Error);
      expect(mockPost).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
    }, 30000);

    describe('batch error tolerance (parameterized)', () => {
      type BatchErrorToleranceTestCase = {
        name: string;
        errors:
          | { type: string; path: (string | number)[]; message: string }[]
          | undefined;
        data: { nodes: (Record<string, unknown> | null)[] } | null;
        expectedItemIds: string[] | 'throws';
        expectsWarning: boolean;
      };

      const item1 = makeDetailNode(
        'PVTI_1',
        'https://github.com/o/r/issues/1',
        'first',
      );
      const item2 = makeDetailNode(
        'PVTI_2',
        'https://github.com/o/r/issues/2',
        'second',
      );

      const cases: BatchErrorToleranceTestCase[] = [
        {
          name: 'no errors and both nodes present returns both items',
          errors: undefined,
          data: { nodes: [item1, item2] },
          expectedItemIds: ['PVTI_1', 'PVTI_2'],
          expectsWarning: false,
        },
        {
          name: 'FORBIDDEN error at nodes[index].content is tolerated and the null node is skipped',
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['nodes', 1, 'content'],
              message: 'forbidden content',
            },
          ],
          data: { nodes: [item1, null] },
          expectedItemIds: ['PVTI_1'],
          expectsWarning: true,
        },
        {
          name: 'NOT_FOUND error at bare nodes[index] path is tolerated and the null node is skipped',
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['nodes', 0],
              message: 'Could not resolve to a node',
            },
          ],
          data: { nodes: [null, item2] },
          expectedItemIds: ['PVTI_2'],
          expectsWarning: true,
        },
        {
          name: 'NOT_FOUND error with data entirely null still throws',
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['nodes', 0],
              message: 'Could not resolve to a node',
            },
          ],
          data: null,
          expectedItemIds: 'throws',
          expectsWarning: false,
        },
        {
          name: 'FORBIDDEN content-path error with data entirely null still throws',
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['nodes', 0, 'content'],
              message: 'forbidden content',
            },
          ],
          data: null,
          expectedItemIds: 'throws',
          expectsWarning: false,
        },
        {
          name: 'an untolerated error type alongside a tolerated NOT_FOUND still throws',
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['nodes', 0],
              message: 'Could not resolve to a node',
            },
            {
              type: 'INTERNAL',
              path: ['nodes', 1],
              message: 'Internal error',
            },
          ],
          data: { nodes: [null, null] },
          expectedItemIds: 'throws',
          expectsWarning: false,
        },
        {
          name: 'FORBIDDEN error whose path does not end in content still throws',
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['nodes', 0, 'id'],
              message: 'forbidden',
            },
          ],
          data: { nodes: [null] },
          expectedItemIds: 'throws',
          expectsWarning: false,
        },
      ];

      it.each(cases)(
        '$name',
        async ({ errors, data, expectedItemIds, expectsWarning }) => {
          const repository = new GraphqlProjectItemRepository(
            new LocalStorageRepository(),
            'dummy-token',
          );
          mockPost.mockReturnValueOnce(mockJsonResponse({ data, errors }));
          const consoleWarnSpy = jest
            .spyOn(console, 'warn')
            .mockImplementation(() => {});

          try {
            if (expectedItemIds === 'throws') {
              await expect(
                repository.fetchProjectItemsByIds(['PVTI_1', 'PVTI_2']),
              ).rejects.toThrow('GitHub GraphQL errors');
            } else {
              const result = await repository.fetchProjectItemsByIds([
                'PVTI_1',
                'PVTI_2',
              ]);
              expect(result.map((projectItem) => projectItem.id)).toEqual(
                expectedItemIds,
              );
            }
            if (expectsWarning) {
              expect(consoleWarnSpy).toHaveBeenCalled();
            }
          } finally {
            consoleWarnSpy.mockRestore();
          }
        },
      );
    });
  });

  describe('callWithRateLimitRetry', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should return the result without retrying when the request succeeds', async () => {
      const request = jest.fn().mockResolvedValue('ok');

      const result = await callWithRateLimitRetry(request);

      expect(result).toBe('ok');
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('should retry on a 429 then return the eventual success value', async () => {
      const request = jest
        .fn()
        .mockRejectedValueOnce(makeHttpError(429, { 'retry-after': '2' }))
        .mockResolvedValueOnce('recovered');

      const resultPromise = callWithRateLimitRetry(request);
      await jest.advanceTimersByTimeAsync(2000);
      const result = await resultPromise;

      expect(result).toBe('recovered');
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('should retry on a 403 rate-limit response then succeed', async () => {
      const resetEpochSeconds = Math.floor(Date.now() / 1000) + 3;
      const request = jest
        .fn()
        .mockRejectedValueOnce(
          makeHttpError(403, {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(resetEpochSeconds),
          }),
        )
        .mockResolvedValueOnce('recovered');

      const resultPromise = callWithRateLimitRetry(request);
      await jest.advanceTimersByTimeAsync(4000);
      const result = await resultPromise;

      expect(result).toBe('recovered');
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('should not retry a non-rate-limit HTTP error such as 500', async () => {
      const httpError = makeHttpError(500);
      const request = jest.fn().mockRejectedValue(httpError);

      await expect(callWithRateLimitRetry(request)).rejects.toBe(httpError);
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('should rethrow immediately for a non-HTTPError', async () => {
      const plainError = new Error('boom');
      const request = jest.fn().mockRejectedValue(plainError);

      await expect(callWithRateLimitRetry(request)).rejects.toBe(plainError);
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('should stop after the maximum number of rate-limit retries', async () => {
      const httpError = makeHttpError(429, { 'retry-after': '1' });
      const request = jest.fn().mockRejectedValue(httpError);

      const resultPromise = callWithRateLimitRetry(request).catch(
        (error: unknown) => error,
      );
      await jest.runAllTimersAsync();
      const caught = await resultPromise;

      expect(caught).toBe(httpError);
      expect(request).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
    }, 30000);

    it('logs the GraphQL RATE_LIMIT error message in the line that announces the backoff', async () => {
      const logSpy = jest
        .spyOn(console, 'log')
        .mockImplementation(() => undefined);
      try {
        const request = jest
          .fn()
          .mockRejectedValueOnce(
            new GraphqlRateLimitError(
              'API rate limit exceeded for test-message',
            ),
          )
          .mockResolvedValueOnce('recovered');

        const resultPromise = callWithRateLimitRetry(request);
        await jest.runAllTimersAsync();

        await expect(resultPromise).resolves.toBe('recovered');
        const backoffLine = logSpy.mock.calls
          .map((call) => String(call[0]))
          .find((line) => line.includes('Backing off'));
        expect(backoffLine).toContain(
          'GraphQL RATE_LIMIT error (rate limit). Backing off',
        );
        expect(backoffLine).toContain(
          'API rate limit exceeded for test-message',
        );
      } finally {
        logSpy.mockRestore();
      }
    });
  });

  describe('getProjectItemFields', () => {
    afterEach(() => {
      mockPost.mockClear();
    });

    it('should return project item fields', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: {
                projectItems: {
                  nodes: [
                    {
                      id: 'item-1',
                      fieldValues: {
                        nodes: [
                          {
                            __typename: 'ProjectV2ItemFieldDateValue',
                            date: '2024-04-25',
                            field: { name: 'NextActionDate' },
                          },
                          {
                            __typename: 'ProjectV2ItemFieldSingleSelectValue',
                            name: 'In Progress',
                            field: { name: 'Status' },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      const result = await repository.getProjectItemFields('owner', 'repo', 1);

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(result).toEqual([
        {
          fieldName: 'NextActionDate',
          fieldValue: '2024-04-25',
        },
        {
          fieldName: 'Status',
          fieldValue: 'In Progress',
        },
      ]);
    });
  });

  describe('fetchProjectItemByUrl', () => {
    afterEach(() => {
      mockPost.mockClear();
    });

    const makeContentNode = (url: string, number: number, title: string) => ({
      number,
      title,
      state: 'OPEN',
      url,
      body: 'body text',
      createdAt: '2024-01-01T00:00:00Z',
      author: { login: 'octocat' },
      labels: { nodes: [{ name: 'bug' }] },
      assignees: { nodes: [{ login: 'octocat' }] },
      repository: { nameWithOwner: 'owner/repo' },
      projectItems: {
        nodes: [
          {
            id: `item-${number}`,
            fieldValues: {
              nodes: [
                {
                  __typename: 'ProjectV2ItemFieldSingleSelectValue',
                  name: 'Preparation',
                  field: { name: 'Status' },
                },
              ],
            },
          },
        ],
      },
    });

    it('throws instead of reporting absence when the GraphQL response carries errors', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      try {
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            data: { repository: null },
            errors: [{ message: 'Transient repository lookup failure' }],
          }),
        );
        await expect(
          repository.fetchProjectItemByUrl(
            'https://github.com/owner/repo/issues/7',
          ),
        ).rejects.toThrow();
      } finally {
        mockPost.mockClear();
      }
    });

    it('throws for incomplete GraphQL response shapes carrying errors', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const responses = [
        { errors: [{ message: 'Missing data' }] },
        { data: { repository: {} }, errors: [{ message: 'Missing issue' }] },
        {
          data: { repository: { issue: null, pullRequest: null } },
          errors: [{ message: 'Issue lookup failed' }],
        },
      ];
      try {
        const outcomes = [];
        for (const response of responses) {
          mockPost.mockReturnValueOnce(mockJsonResponse(response));
          outcomes.push(
            await repository
              .fetchProjectItemByUrl('https://github.com/owner/repo/issues/7')
              .then(
                () => 'resolved',
                () => 'rejected',
              ),
          );
        }
        expect(outcomes).toEqual(responses.map(() => 'rejected'));
      } finally {
        mockPost.mockClear();
      }
    });

    it('returns null for a confirmed absent item without GraphQL errors', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      try {
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            data: { repository: { issue: null, pullRequest: null } },
          }),
        );
        await expect(
          repository.fetchProjectItemByUrl(
            'https://github.com/owner/repo/issues/7',
          ),
        ).resolves.toBeNull();
      } finally {
        mockPost.mockClear();
      }
    });

    it('returns the issue item when the pull request alias reports NOT_FOUND', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const url = 'https://github.com/owner/repo/issues/19849';
      const data = {
        repository: {
          issue: makeContentNode(url, 19849, 'Issue Title'),
          pullRequest: null,
        },
      };
      try {
        mockPost.mockReturnValueOnce(mockJsonResponse({ data }));
        const expected = await repository.fetchProjectItemByUrl(url);
        expect(expected?.url).toBe(url);
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            data,
            errors: [
              {
                type: 'NOT_FOUND',
                path: ['repository', 'pullRequest'],
                message:
                  'Could not resolve to a PullRequest with the number of 19849.',
              },
            ],
          }),
        );
        await expect(repository.fetchProjectItemByUrl(url)).resolves.toEqual(
          expected,
        );
      } finally {
        mockPost.mockClear();
      }
    });

    it('returns the pull request item when the issue alias reports NOT_FOUND', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const url = 'https://github.com/owner/repo/pull/9';
      try {
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            data: {
              repository: {
                issue: null,
                pullRequest: makeContentNode(url, 9, 'PR Title'),
              },
            },
            errors: [
              {
                type: 'NOT_FOUND',
                path: ['repository', 'issue'],
                message: 'Could not resolve to an Issue with the number of 9.',
              },
            ],
          }),
        );
        const result = await repository.fetchProjectItemByUrl(url);
        expect(result?.url).toBe(url);
      } finally {
        mockPost.mockClear();
      }
    });

    it('returns null when both aliases are null and one reports NOT_FOUND', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      try {
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            data: { repository: { issue: null, pullRequest: null } },
            errors: [
              {
                type: 'NOT_FOUND',
                path: ['repository', 'issue'],
                message: 'Could not resolve to an Issue with the number of 9.',
              },
            ],
          }),
        );
        await expect(
          repository.fetchProjectItemByUrl(
            'https://github.com/owner/repo/issues/9',
          ),
        ).resolves.toBeNull();
      } finally {
        mockPost.mockClear();
      }
    });

    it('should return project item for an issue URL', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: makeContentNode(
                'https://github.com/owner/repo/issues/7',
                7,
                'Issue Title',
              ),
              pullRequest: null,
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/issues/7',
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(result).not.toBeNull();
      expect(result?.url).toBe('https://github.com/owner/repo/issues/7');
      expect(result?.title).toBe('Issue Title');
      expect(result?.id).toBe('item-7');
      expect(result?.customFields).toEqual([
        { name: 'Status', value: 'Preparation' },
      ]);
    });

    it('should return project item for a pull request URL when repository.issue is null', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: null,
              pullRequest: makeContentNode(
                'https://github.com/owner/repo/pull/9',
                9,
                'PR Title',
              ),
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/pull/9',
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(result).not.toBeNull();
      expect(result?.url).toBe('https://github.com/owner/repo/pull/9');
      expect(result?.title).toBe('PR Title');
      expect(result?.id).toBe('item-9');
      expect(result?.customFields).toEqual([
        { name: 'Status', value: 'Preparation' },
      ]);
    });

    it('should query both issue and pullRequest fields in a single request', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: null,
              pullRequest: makeContentNode(
                'https://github.com/owner/repo/pull/3',
                3,
                'PR Title',
              ),
            },
          },
        }),
      );

      await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/pull/3',
      );

      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(typeof sentQuery).toBe('string');
      expect(sentQuery).toContain('issue(number: $number)');
      expect(sentQuery).toContain('pullRequest(number: $number)');
    });

    it('should return null when neither issue nor pullRequest exists', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: null,
              pullRequest: null,
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/issues/123',
      );

      expect(result).toBeNull();
    });

    it('should return null when repository is null (NOT_FOUND partial result) instead of throwing', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: null,
          },
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['repository'],
              message:
                'Could not resolve to a Repository with the name owner/repo.',
            },
          ],
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/issues/2350',
      );

      expect(result).toBeNull();
    });

    const makeMultiProjectPrNode = (
      url: string,
      number: number,
      nodes: {
        id: string;
        projectId: string;
      }[],
    ) => ({
      number,
      title: 'PR Title',
      state: 'OPEN',
      url,
      body: 'body text',
      createdAt: '2024-01-01T00:00:00Z',
      author: { login: 'octocat' },
      labels: { nodes: [] },
      assignees: { nodes: [] },
      repository: { nameWithOwner: 'owner/repo' },
      projectItems: {
        nodes: nodes.map((node) => ({
          id: node.id,
          project: { id: node.projectId },
          fieldValues: {
            nodes: [
              {
                __typename: 'ProjectV2ItemFieldSingleSelectValue',
                name: 'Preparation',
                field: { name: 'Status' },
              },
            ],
          },
        })),
      },
    });

    it('should select the project item belonging to the given project id when the PR is on multiple projects', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: null,
              pullRequest: makeMultiProjectPrNode(
                'https://github.com/owner/repo/pull/11',
                11,
                [
                  { id: 'item-other-project', projectId: 'project-other' },
                  { id: 'item-current-project', projectId: 'project-current' },
                ],
              ),
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/pull/11',
        'project-current',
      );

      expect(result).not.toBeNull();
      expect(result?.id).toBe('item-current-project');
    });

    it('should return null and warn instead of throwing when the PR has no project item on the given project', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: null,
              pullRequest: makeMultiProjectPrNode(
                'https://github.com/owner/repo/pull/12',
                12,
                [{ id: 'item-other-project', projectId: 'project-other' }],
              ),
            },
          },
        }),
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/pull/12',
        'project-current',
      );

      expect(result).toBeNull();
      expect(warnSpy).toHaveBeenCalled();

      warnSpy.mockRestore();
    });

    it('maps stateReason from the single-item Issue response', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: {
                ...makeContentNode(
                  'https://github.com/owner/repo/issues/42',
                  42,
                  'Reopened Issue',
                ),
                stateReason: 'REOPENED',
              },
              pullRequest: null,
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/issues/42',
      );

      expect(result).not.toBeNull();
      expect(result?.stateReason).toBe('REOPENED');
    });

    it('should return the full content data with an empty id and no custom fields when issue exists but projectItems is empty and no projectId is given', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: {
                number: 585,
                title: 'Issue Without Visible Project',
                state: 'OPEN',
                url: 'https://github.com/example-org/example-repo/issues/585',
                body: 'body text',
                createdAt: '2024-01-01T00:00:00Z',
                author: { login: 'octocat' },
                labels: { nodes: [{ name: 'bug' }] },
                assignees: { nodes: [{ login: 'octocat' }] },
                repository: {
                  nameWithOwner: 'example-org/example-repo',
                  isArchived: false,
                },
                projectItems: {
                  nodes: [],
                },
              },
              pullRequest: null,
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/example-org/example-repo/issues/585',
      );

      expect(result).not.toBeNull();
      expect(result?.title).toBe('Issue Without Visible Project');
      expect(result?.url).toBe(
        'https://github.com/example-org/example-repo/issues/585',
      );
      expect(result?.state).toBe('OPEN');
      expect(result?.stateReason).toBeNull();
      expect(result?.closingIssueReferenceUrls).toEqual([]);
      expect(result?.id).toBe('');
      expect(result?.customFields).toEqual([]);
    });

    it('should return a stale pull request candidate with empty id instead of null when the pull request has no project item and no projectId is given', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: null,
              pullRequest: {
                number: 3602,
                title: 'Stale PR with no board item',
                state: 'OPEN',
                url: 'https://github.com/HiromiShikata/test-repository/pull/3602',
                body: 'closes https://github.com/HiromiShikata/test-repository/issues/3601',
                createdAt: '2026-09-30T12:00:00Z',
                author: { login: 'octocat' },
                labels: { nodes: [] },
                assignees: { nodes: [] },
                repository: {
                  nameWithOwner: 'HiromiShikata/test-repository',
                  isArchived: false,
                },
                closingIssuesReferences: {
                  nodes: [
                    {
                      url: 'https://github.com/HiromiShikata/test-repository/issues/3601',
                    },
                  ],
                },
                projectItems: {
                  nodes: [],
                },
              },
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/HiromiShikata/test-repository/pull/3602',
      );

      expect(result).not.toBeNull();
      expect(result?.closingIssueReferenceUrls).toEqual([
        'https://github.com/HiromiShikata/test-repository/issues/3601',
      ]);
      expect(result?.createdAt).toBe('2026-09-30T12:00:00Z');
      expect(result?.url).toBe(
        'https://github.com/HiromiShikata/test-repository/pull/3602',
      );
      expect(result?.state).toBe('OPEN');
      expect(result?.id).toBe('');
    });

    it('should return null when projectId is given and issue has no matching project item even with other items present', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: {
                number: 585,
                title: 'Issue In Other Project',
                state: 'OPEN',
                url: 'https://github.com/example-org/example-repo/issues/585',
                body: 'body text',
                createdAt: '2024-01-01T00:00:00Z',
                author: { login: 'octocat' },
                labels: { nodes: [] },
                assignees: { nodes: [] },
                repository: {
                  nameWithOwner: 'example-org/example-repo',
                  isArchived: false,
                },
                projectItems: {
                  nodes: [
                    {
                      id: 'item-other',
                      project: { id: 'project-other' },
                      fieldValues: { nodes: [] },
                    },
                  ],
                },
              },
              pullRequest: null,
            },
          },
        }),
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              items: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/example-org/example-repo/issues/585',
        'project-target',
      );

      expect(result).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it('skips null entries in closingIssuesReferences nodes when fetching by URL', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: {
                number: 42,
                title: 'PR with partial closing refs',
                state: 'OPEN',
                url: 'https://github.com/owner/repo/pull/42',
                body: 'body',
                createdAt: '2024-01-01T00:00:00Z',
                updatedAt: '2024-01-01T00:00:00Z',
                author: { login: 'author' },
                labels: { nodes: [] },
                assignees: { nodes: [] },
                repository: {
                  nameWithOwner: 'owner/repo',
                  isArchived: false,
                },
                closingIssuesReferences: {
                  nodes: [
                    null,
                    { url: 'https://github.com/owner/repo/issues/7' },
                  ],
                },
                projectItems: {
                  nodes: [
                    {
                      id: 'item-42',
                      project: null,
                      fieldValues: { nodes: [] },
                    },
                  ],
                },
              },
              pullRequest: null,
            },
          },
        }),
      );

      try {
        const result = await repository.fetchProjectItemByUrl(
          'https://github.com/owner/repo/pull/42',
        );

        expect(result).not.toBeNull();
        expect(result?.closingIssueReferenceUrls).toEqual([
          'https://github.com/owner/repo/issues/7',
        ]);
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('skipping null closingIssuesReferences node'),
        );
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('does not extract plainCrossRepoIssueReferenceUrls for a prose cross-repo URL in the body via fetchProjectItemByUrl', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: {
                number: 50,
                title: 'Issue Title',
                state: 'OPEN',
                url: 'https://github.com/owner/repo/issues/50',
                body: 'See https://github.com/other/repo/issues/99 for details',
                createdAt: '2024-01-01T00:00:00Z',
                updatedAt: '2024-01-01T00:00:00Z',
                author: { login: 'author' },
                labels: { nodes: [] },
                assignees: { nodes: [] },
                repository: {
                  nameWithOwner: 'owner/repo',
                  isArchived: false,
                },
                projectItems: {
                  nodes: [
                    {
                      id: 'item-50',
                      project: null,
                      fieldValues: { nodes: [] },
                    },
                  ],
                },
              },
              pullRequest: null,
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/issues/50',
      );

      expect(result).not.toBeNull();
      expect(result?.plainCrossRepoIssueReferenceUrls).toEqual([]);
    });

    it('maps isArchived true from the ProjectV2Item node to isArchivedFromProject true on the issue branch', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const contentNode = makeContentNode(
        'https://github.com/owner/repo/issues/60',
        60,
        'Archived Project Item Issue',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: {
                ...contentNode,
                projectItems: {
                  nodes: [
                    { ...contentNode.projectItems.nodes[0], isArchived: true },
                  ],
                },
              },
              pullRequest: null,
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/issues/60',
      );

      expect(result).not.toBeNull();
      expect(result?.isArchivedFromProject).toBe(true);
    });

    it('maps isArchived false from the ProjectV2Item node to isArchivedFromProject false on the pullRequest branch', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      const contentNode = makeContentNode(
        'https://github.com/owner/repo/pull/61',
        61,
        'Active Project Item PR',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issue: null,
              pullRequest: {
                ...contentNode,
                projectItems: {
                  nodes: [
                    {
                      ...contentNode.projectItems.nodes[0],
                      isArchived: false,
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      const result = await repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/pull/61',
      );

      expect(result).not.toBeNull();
      expect(result?.isArchivedFromProject).toBe(false);
    });

    describe('rate limit retry', () => {
      beforeEach(() => {
        jest.useFakeTimers();
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('should retry on a 429 rate-limit response then succeed', async () => {
        const localStorageRepository = new LocalStorageRepository();
        const repository = new GraphqlProjectItemRepository(
          localStorageRepository,
          'dummy-token',
        );

        mockPost
          .mockReturnValueOnce(
            mockRejectedJsonResponse(
              makeHttpError(429, { 'retry-after': '1' }),
            ),
          )
          .mockReturnValueOnce(
            mockJsonResponse({
              data: {
                repository: {
                  issue: makeContentNode(
                    'https://github.com/owner/repo/issues/70',
                    70,
                    'Issue Title',
                  ),
                  pullRequest: null,
                },
              },
            }),
          );

        const resultPromise = repository.fetchProjectItemByUrl(
          'https://github.com/owner/repo/issues/70',
        );
        await jest.runAllTimersAsync();
        const result = await resultPromise;

        expect(result).not.toBeNull();
        expect(result?.id).toBe('item-70');
        expect(mockPost).toHaveBeenCalledTimes(2);
      });

      it('should give up and rethrow after exhausting rate-limit retries', async () => {
        const localStorageRepository = new LocalStorageRepository();
        const repository = new GraphqlProjectItemRepository(
          localStorageRepository,
          'dummy-token',
        );

        mockPost.mockReturnValue(
          mockRejectedJsonResponse(makeHttpError(429, { 'retry-after': '1' })),
        );

        const resultPromise = repository
          .fetchProjectItemByUrl('https://github.com/owner/repo/issues/71')
          .catch((error: unknown) => error);
        await jest.runAllTimersAsync();
        const caught = await resultPromise;

        expect(caught).toBeInstanceOf(HTTPError);
        expect(mockPost).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
      }, 30000);
    });
  });

  describe('getProjectItemById', () => {
    afterEach(() => {
      mockPost.mockReset();
    });

    it.each([
      {
        name: 'issue content',
        content: {
          __typename: 'Issue',
          url: 'https://github.com/o/r/issues/1',
        },
        expected: {
          itemId: 'PVTI_1',
          projectId: 'PVT_1',
          url: 'https://github.com/o/r/issues/1',
          isPr: false,
        },
      },
      {
        name: 'pull request content',
        content: {
          __typename: 'PullRequest',
          url: 'https://github.com/o/r/pull/2',
        },
        expected: {
          itemId: 'PVTI_1',
          projectId: 'PVT_1',
          url: 'https://github.com/o/r/pull/2',
          isPr: true,
        },
      },
    ])('maps $name and its project id', async ({ content, expected }) => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            node: {
              __typename: 'ProjectV2Item',
              id: 'PVTI_1',
              project: { id: 'PVT_1' },
              content,
            },
          },
        }),
      );

      await expect(repository.getProjectItemById('PVTI_1')).resolves.toEqual(
        expected,
      );
    });

    it.each([
      ['node is null', { data: { node: null } }],
      [
        'node is not found',
        {
          data: { node: null },
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['node'],
              message:
                'Could not resolve to a node with the global id of PVTI_missing',
            },
          ],
        },
      ],
      [
        'node is not a project item',
        { data: { node: { __typename: 'Issue' } } },
      ],
      [
        'content is a draft issue',
        {
          data: {
            node: {
              __typename: 'ProjectV2Item',
              id: 'PVTI_1',
              project: { id: 'PVT_1' },
              content: { __typename: 'DraftIssue' },
            },
          },
        },
      ],
    ])('returns null when %s', async (_name, response) => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(mockJsonResponse(response));

      await expect(
        repository.getProjectItemById('PVTI_missing'),
      ).resolves.toBeNull();
    });

    it.each([
      [
        'NOT_FOUND on a different path',
        {
          data: { node: null },
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['other'],
              message: 'lookup failed',
            },
          ],
        },
      ],
      [
        'mixed NOT_FOUND and another error',
        {
          data: { node: null },
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['node'],
              message: 'node missing',
            },
            { type: 'FORBIDDEN', path: ['node'], message: 'access denied' },
          ],
        },
      ],
    ])('throws when %s', async (_name, response) => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(mockJsonResponse(response));

      await expect(
        repository.getProjectItemById('PVTI_missing'),
      ).rejects.toThrow();
    });

    it('throws GraphQL errors instead of hiding them', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({ errors: [{ message: 'lookup failed' }] }),
      );

      await expect(repository.getProjectItemById('PVTI_error')).rejects.toThrow(
        'lookup failed',
      );
    });

    describe('rate limit retry', () => {
      beforeEach(() => {
        jest.useFakeTimers();
        mockPost.mockReset();
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      const rateLimitResponse = () =>
        mockJsonResponse({
          errors: [{ type: 'RATE_LIMIT', message: 'quota exhausted' }],
        });

      const pullRequestItemResponse = () =>
        mockJsonResponse({
          data: {
            node: {
              __typename: 'ProjectV2Item',
              id: 'PVTI_1',
              project: { id: 'PVT_1' },
              content: {
                __typename: 'PullRequest',
                url: 'https://github.com/o/r/pull/2',
              },
            },
          },
        });

      it('backs off on a RATE_LIMIT error, logs the backoff, retries, and returns the item from the successful response', async () => {
        const logSpy = jest
          .spyOn(console, 'log')
          .mockImplementation(() => undefined);
        try {
          const repository = new GraphqlProjectItemRepository(
            new LocalStorageRepository(),
            'dummy-token',
          );
          mockPost
            .mockReturnValueOnce(rateLimitResponse())
            .mockReturnValueOnce(pullRequestItemResponse());

          const resultPromise = repository.getProjectItemById('PVTI_1');
          await jest.advanceTimersByTimeAsync(
            RATE_LIMIT_DEFAULT_BACKOFF_MS - 1,
          );
          expect(mockPost).toHaveBeenCalledTimes(1);
          await jest.advanceTimersByTimeAsync(1);

          await expect(resultPromise).resolves.toEqual({
            itemId: 'PVTI_1',
            projectId: 'PVT_1',
            url: 'https://github.com/o/r/pull/2',
            isPr: true,
          });
          expect(mockPost).toHaveBeenCalledTimes(2);
          const backoffLine = logSpy.mock.calls
            .map((call) => String(call[0]))
            .find((line) => line.includes('Backing off'));
          expect(backoffLine).toContain(
            'GraphQL RATE_LIMIT error (rate limit). Backing off',
          );
        } finally {
          logSpy.mockRestore();
        }
      });

      it('rejects with GraphqlRateLimitError after RATE_LIMIT_MAX_RETRIES retries are exhausted', async () => {
        const repository = new GraphqlProjectItemRepository(
          new LocalStorageRepository(),
          'dummy-token',
        );
        mockPost.mockImplementation(() => rateLimitResponse());

        const resultPromise = repository
          .getProjectItemById('PVTI_1')
          .catch((error: unknown) => error);
        await jest.runAllTimersAsync();
        const error = await resultPromise;

        expect(error).toBeInstanceOf(GraphqlRateLimitError);
        expect(mockPost).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
      });

      it('rejects a non-rate-limit GraphQL error immediately without retrying', async () => {
        const repository = new GraphqlProjectItemRepository(
          new LocalStorageRepository(),
          'dummy-token',
        );
        mockPost.mockReturnValueOnce(
          mockJsonResponse({
            errors: [{ type: 'FORBIDDEN', message: 'access denied' }],
          }),
        );

        const resultPromise = repository
          .getProjectItemById('PVTI_1')
          .catch((error: unknown) => error);
        await jest.runAllTimersAsync();
        const error = await resultPromise;

        expect(error).not.toBeInstanceOf(GraphqlRateLimitError);
        expect(extractErrorMessage(error)).toContain('access denied');
        expect(mockPost).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('fetchItemId', () => {
    afterEach(() => {
      mockPost.mockReset();
    });

    it('resolves the matching project item id for an issue number when GitHub returns it under repository.issueOrPullRequest', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                projectItems: {
                  nodes: [
                    { id: 'item-id-for-issue', project: { id: 'project-id' } },
                  ],
                },
              },
            },
          },
        }),
      );

      const result = await repository.fetchItemId(
        'project-id',
        'owner',
        'repo',
        123,
      );

      expect(result).toBe('item-id-for-issue');
    });

    it('resolves the matching project item id for a pull request number when GitHub returns it under repository.issueOrPullRequest', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                projectItems: {
                  nodes: [
                    {
                      id: 'item-id-for-pull-request',
                      project: { id: 'project-id' },
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      const result = await repository.fetchItemId(
        'project-id',
        'owner',
        'repo',
        456,
      );

      expect(result).toBe('item-id-for-pull-request');
    });

    it('sends a GraphQL query requesting projectItems inside both the Issue and PullRequest fragments of issueOrPullRequest, not just repository.issue', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            repository: {
              issueOrPullRequest: {
                projectItems: {
                  nodes: [{ id: 'item-id', project: { id: 'project-id' } }],
                },
              },
            },
          },
        }),
      );

      await repository.fetchItemId('project-id', 'owner', 'repo', 789);

      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentQuery).toEqual(expect.any(String));
      expect(sentQuery).toContain('issueOrPullRequest(number:');
      expect(sentQuery).not.toMatch(/\bissue\(number:/);
      expect(sentQuery).toMatch(/on Issue\s*\{[^}]*projectItems/);
      expect(sentQuery).toMatch(/on PullRequest\s*\{[^}]*projectItems/);
    });
  });

  describe('removeItemFromProjectByIssueUrl', () => {
    afterEach(() => {
      mockPost.mockReset();
    });

    it('resolves without throwing for a pull request URL when GitHub returns the fixed query response shape carrying repository.issueOrPullRequest, then a successful deleteProjectV2Item mutation', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              repository: {
                issueOrPullRequest: {
                  projectItems: {
                    nodes: [
                      {
                        id: 'item-id-for-pull-request',
                        project: { id: 'project-id' },
                      },
                    ],
                  },
                },
              },
            },
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              deleteProjectV2Item: {
                clientMutationId: 'mutation-id',
              },
            },
          }),
        );

      await expect(
        repository.removeItemFromProjectByIssueUrl(
          'https://github.com/owner/repo/pull/42',
          'project-id',
        ),
      ).resolves.toBeUndefined();
    });
  });

  describe('updateProjectField', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      mockPost.mockClear();
      jest.useRealTimers();
    });

    it('resolves without retrying when the mutation succeeds on the first attempt', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          data: {
            updateProjectV2ItemFieldValue: {
              clientMutationId: null,
              projectV2Item: {
                fieldValues: {
                  nodes: [
                    {
                      name: 'OptionName',
                      optionId: 'opt-id',
                      field: { id: 'field-id', name: 'Status' },
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      await expect(
        repository.updateProjectField('proj-id', 'field-id', 'item-id', {
          singleSelectOptionId: 'opt-id',
        }),
      ).resolves.toBe('applied');

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('throws immediately without retrying for non-transient GraphQL errors', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [{ message: 'UNAUTHORIZED' }],
        }),
      );

      await expect(
        repository.updateProjectField('proj-id', 'field-id', 'item-id', {
          text: 'value',
        }),
      ).rejects.toThrow('UNAUTHORIZED');

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('retries and succeeds when GitHub returns a transient internal error on the first attempt', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            errors: [
              {
                message:
                  'Something went wrong while executing your query on 2026-09-08T23:00:00Z.',
              },
            ],
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              updateProjectV2ItemFieldValue: {
                clientMutationId: null,
                projectV2Item: {
                  fieldValues: {
                    nodes: [
                      {
                        text: 'value',
                        field: { id: 'field-id', name: 'Status' },
                      },
                    ],
                  },
                },
              },
            },
          }),
        );

      const resultPromise = repository.updateProjectField(
        'proj-id',
        'field-id',
        'item-id',
        { text: 'value' },
      );
      await jest.runAllTimersAsync();

      await expect(resultPromise).resolves.toBe('applied');
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('throws after postGithubGraphqlJson exhausts its transient retries', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              message:
                'Something went wrong while executing your query on 2026-09-08T23:00:00Z.',
            },
          ],
        }),
      );

      const resultPromise = repository
        .updateProjectField('proj-id', 'field-id', 'item-id', { text: 'v' })
        .catch((e: unknown) => e);
      await jest.runAllTimersAsync();

      const caught = await resultPromise;
      expect(caught).toBeInstanceOf(Error);
      expect(extractErrorMessage(caught)).toContain(
        'Something went wrong while executing your query',
      );
      expect(mockPost).toHaveBeenCalledTimes(GRAPHQL_RETRY_LIMIT + 1);
    });

    it('resolves without throwing when all errors have FORBIDDEN type', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              type: 'FORBIDDEN',
              message:
                'umino-bot does not have the correct permissions to execute `UpdateProjectV2ItemFieldValue`',
            },
          ],
        }),
      );

      await expect(
        repository.updateProjectField('proj-id', 'field-id', 'item-id', {
          singleSelectOptionId: 'opt-id',
        }),
      ).resolves.toBe('skipped');

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('still throws when FORBIDDEN errors are mixed with other error types in updateProjectField', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              type: 'FORBIDDEN',
              message: 'forbidden',
            },
            {
              message: 'some other error',
            },
          ],
        }),
      );

      await expect(
        repository.updateProjectField('proj-id', 'field-id', 'item-id', {
          text: 'value',
        }),
      ).rejects.toThrow('forbidden\nsome other error');

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('resolves without throwing when the error message is the archived-item message', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              message: 'The item is archived and cannot be updated',
            },
          ],
        }),
      );

      await expect(
        repository.updateProjectField('proj-id', 'field-id', 'item-id', {
          singleSelectOptionId: 'opt-id',
        }),
      ).resolves.toBe('skipped');

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('includes input parameters in the error message when graphql returns a non-transient error', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              message:
                'Did not receive a single select option Id to update a field of type single_select',
            },
          ],
        }),
      );

      const resultPromise = repository
        .updateProjectField('proj-id-123', 'field-id-456', 'item-id-789', {
          singleSelectOptionId: 'opt-abc',
        })
        .catch((e: unknown) => e);
      await jest.runAllTimersAsync();

      const caught = await resultPromise;
      expect(caught).toBeInstanceOf(Error);
      expect(extractErrorMessage(caught)).toContain('proj-id-123');
      expect(extractErrorMessage(caught)).toContain('field-id-456');
      expect(extractErrorMessage(caught)).toContain('item-id-789');
      expect(extractErrorMessage(caught)).toContain('opt-abc');
      expect(extractErrorMessage(caught)).toContain(
        'Did not receive a single select option Id to update a field of type single_select',
      );
    });

    it('still throws when archived-item error is mixed with other error types in updateProjectField', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              message: 'The item is archived and cannot be updated',
            },
            {
              message: 'some other error',
            },
          ],
        }),
      );

      await expect(
        repository.updateProjectField('proj-id', 'field-id', 'item-id', {
          text: 'value',
        }),
      ).rejects.toThrow(
        'The item is archived and cannot be updated\nsome other error',
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('throws the original error unchanged, not wrapped as ProjectFieldWriteVerificationError, when the error message contains "Could not resolve to a node with the global id"', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              message:
                "Could not resolve to a node with the global id of 'item-id'.",
            },
          ],
        }),
      );

      const resultPromise = repository
        .updateProjectField('proj-id', 'field-id', 'item-id', {
          text: 'value',
        })
        .catch((e: unknown) => e);
      await jest.runAllTimersAsync();

      const caught = await resultPromise;
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(ProjectFieldWriteVerificationError);
      expect(extractErrorMessage(caught)).toContain(
        'Could not resolve to a node with the global id',
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    type ProjectFieldWriteVerificationCase = {
      caseName: string;
      value:
        | { text: string }
        | { number: number }
        | { date: string }
        | { singleSelectOptionId: string };
      fieldValueNode:
        Record<string, unknown> | Record<string, unknown>[] | null;
      intendedValueString: string;
      expected: 'resolves' | 'mismatch' | 'noMatch';
      actualValueString?: string;
    };

    const projectFieldWriteVerificationCases: ProjectFieldWriteVerificationCase[] =
      [
        {
          caseName: 'singleSelectOptionId: actual value matches intended',
          value: { singleSelectOptionId: 'A' },
          fieldValueNode: {
            name: 'Option A',
            optionId: 'A',
            field: { id: 'field-id', name: 'Status' },
          },
          intendedValueString: 'A',
          expected: 'resolves',
        },
        {
          caseName: 'singleSelectOptionId: actual value differs from intended',
          value: { singleSelectOptionId: 'A' },
          fieldValueNode: {
            name: 'Option B',
            optionId: 'B',
            field: { id: 'field-id', name: 'Status' },
          },
          intendedValueString: 'A',
          expected: 'mismatch',
          actualValueString: 'B',
        },
        {
          caseName: 'singleSelectOptionId: no node matches the written fieldId',
          value: { singleSelectOptionId: 'A' },
          fieldValueNode: null,
          intendedValueString: 'A',
          expected: 'noMatch',
        },
        {
          caseName: 'text: actual value matches intended',
          value: { text: 'foo' },
          fieldValueNode: {
            text: 'foo',
            field: { id: 'field-id', name: 'Notes' },
          },
          intendedValueString: 'foo',
          expected: 'resolves',
        },
        {
          caseName: 'text: actual value differs from intended',
          value: { text: 'foo' },
          fieldValueNode: {
            text: 'bar',
            field: { id: 'field-id', name: 'Notes' },
          },
          intendedValueString: 'foo',
          expected: 'mismatch',
          actualValueString: 'bar',
        },
        {
          caseName: 'number: actual value matches intended',
          value: { number: 5 },
          fieldValueNode: {
            number: 5,
            field: { id: 'field-id', name: 'Estimate' },
          },
          intendedValueString: '5',
          expected: 'resolves',
        },
        {
          caseName: 'number: actual value differs from intended',
          value: { number: 5 },
          fieldValueNode: {
            number: 6,
            field: { id: 'field-id', name: 'Estimate' },
          },
          intendedValueString: '5',
          expected: 'mismatch',
          actualValueString: '6',
        },
        {
          caseName: 'date: actual value matches intended',
          value: { date: '2026-10-17' },
          fieldValueNode: {
            date: '2026-10-17',
            field: { id: 'field-id', name: 'Next Action Date' },
          },
          intendedValueString: '2026-10-17',
          expected: 'resolves',
        },
        {
          caseName: 'date: actual value differs from intended',
          value: { date: '2026-10-17' },
          fieldValueNode: {
            date: '2026-10-18',
            field: { id: 'field-id', name: 'Next Action Date' },
          },
          intendedValueString: '2026-10-17',
          expected: 'mismatch',
          actualValueString: '2026-10-18',
        },
        {
          caseName:
            'text: matches the correct node when a non-matching node precedes it with a different value',
          value: { text: 'foo' },
          fieldValueNode: [
            { text: 'WRONG', field: { id: 'other-field-id', name: 'Other' } },
            { text: 'foo', field: { id: 'field-id', name: 'Notes' } },
          ],
          intendedValueString: 'foo',
          expected: 'resolves',
        },
        {
          caseName:
            'text: detects mismatch on the matching node even though a preceding non-matching node holds the intended value',
          value: { text: 'foo' },
          fieldValueNode: [
            { text: 'foo', field: { id: 'other-field-id', name: 'Other' } },
            { text: 'bar', field: { id: 'field-id', name: 'Notes' } },
          ],
          intendedValueString: 'foo',
          expected: 'mismatch',
          actualValueString: 'bar',
        },
        {
          caseName:
            'text: matches the correct node when a preceding node carries no field value (e.g. Assignees)',
          value: { text: 'foo' },
          fieldValueNode: [
            { assignees: { nodes: [] } },
            { text: 'foo', field: { id: 'field-id', name: 'Notes' } },
          ],
          intendedValueString: 'foo',
          expected: 'resolves',
        },
      ];

    it.each(projectFieldWriteVerificationCases)(
      'verifies the written value against the mutation response ($caseName)',
      async ({
        value,
        fieldValueNode,
        intendedValueString,
        expected,
        actualValueString,
      }) => {
        const localStorageRepository = new LocalStorageRepository();
        const repository = new GraphqlProjectItemRepository(
          localStorageRepository,
          'dummy-token',
        );

        mockPost.mockReturnValue(
          mockJsonResponse({
            data: {
              updateProjectV2ItemFieldValue: {
                clientMutationId: null,
                projectV2Item: {
                  fieldValues: {
                    nodes:
                      fieldValueNode === null
                        ? []
                        : Array.isArray(fieldValueNode)
                          ? fieldValueNode
                          : [fieldValueNode],
                  },
                },
              },
            },
          }),
        );

        let result: unknown;
        try {
          result = await repository.updateProjectField(
            'write-verification-project-id',
            'field-id',
            'write-verification-item-id',
            value,
          );
        } catch (e: unknown) {
          result = e;
        }

        if (expected === 'resolves') {
          expect(result).toBe('applied');
          return;
        }

        expect(result).toBeInstanceOf(ProjectFieldWriteVerificationError);
        expect(extractErrorMessage(result)).toContain(
          'write-verification-item-id',
        );
        expect(extractErrorMessage(result)).toContain('field-id');
        expect(extractErrorMessage(result)).toContain(intendedValueString);
        if (expected === 'mismatch') {
          expect(extractErrorMessage(result)).toContain(actualValueString);
        } else {
          expect(extractErrorMessage(result)).toContain(
            'no matching field value was found',
          );
        }
      },
    );

    it('requests fieldValues(first: 50) in the write-verification query', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          data: {
            updateProjectV2ItemFieldValue: {
              clientMutationId: null,
              projectV2Item: {
                fieldValues: {
                  nodes: [
                    {
                      name: 'Option A',
                      optionId: 'A',
                      field: { id: 'field-id', name: 'Status' },
                    },
                  ],
                },
              },
            },
          },
        }),
      );

      await repository.updateProjectField('proj-id', 'field-id', 'item-id', {
        singleSelectOptionId: 'A',
      });

      const sentQuery = extractRequestedQueryFromMockCall(
        mockPost.mock.calls[0],
      );
      expect(sentQuery).toContain('fieldValues(first: 50)');
    });
  });

  describe('updateProjectField write verification', () => {
    const requestStartedAt = '2026-10-19T17:54:08.498Z';
    const fixedNow = Date.parse(requestStartedAt);
    const fieldId = 'field-id';
    const itemId = 'item-id';
    const field = { id: fieldId, name: 'Field' };
    const cases: {
      name: string;
      value:
        | { singleSelectOptionId: string }
        | { text: string }
        | { number: number }
        | { date: string };
      node: Record<string, unknown> | null;
      actual: string | null;
      updatedAt: string | null | undefined;
      expected: 'applied' | 'overwrittenByAnotherWriter' | 'error';
    }[] = [
      {
        name: 'single select matching',
        value: { singleSelectOptionId: 'A' },
        node: { optionId: 'A', field },
        actual: 'A',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'applied',
      },
      {
        name: 'text matching',
        value: { text: 'foo' },
        node: { text: 'foo', field },
        actual: 'foo',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'applied',
      },
      {
        name: 'number matching',
        value: { number: 5 },
        node: { number: 5, field },
        actual: '5',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'applied',
      },
      {
        name: 'date matching',
        value: { date: '2026-10-17' },
        node: { date: '2026-10-17', field },
        actual: '2026-10-17',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'applied',
      },
      {
        name: 'single select later overwrite',
        value: { singleSelectOptionId: 'A' },
        node: { optionId: 'B', field },
        actual: 'B',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'overwrittenByAnotherWriter',
      },
      {
        name: 'single select same second overwrite',
        value: { singleSelectOptionId: 'A' },
        node: { optionId: 'B', field },
        actual: 'B',
        updatedAt: '2026-10-19T17:54:08Z',
        expected: 'overwrittenByAnotherWriter',
      },
      {
        name: 'single select inclusive boundary',
        value: { singleSelectOptionId: 'A' },
        node: { optionId: 'B', field },
        actual: 'B',
        updatedAt: '2026-10-19T17:54:07Z',
        expected: 'overwrittenByAnotherWriter',
      },
      {
        name: 'single select before boundary',
        value: { singleSelectOptionId: 'A' },
        node: { optionId: 'B', field },
        actual: 'B',
        updatedAt: '2026-10-19T17:54:06Z',
        expected: 'error',
      },
      {
        name: 'text later overwrite',
        value: { text: 'foo' },
        node: { text: 'bar', field },
        actual: 'bar',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'overwrittenByAnotherWriter',
      },
      {
        name: 'number later overwrite',
        value: { number: 5 },
        node: { number: 6, field },
        actual: '6',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'overwrittenByAnotherWriter',
      },
      {
        name: 'date later overwrite',
        value: { date: '2026-10-17' },
        node: { date: '2026-10-18', field },
        actual: '2026-10-18',
        updatedAt: '2026-10-19T17:54:09Z',
        expected: 'overwrittenByAnotherWriter',
      },
      {
        name: 'text before boundary',
        value: { text: 'foo' },
        node: { text: 'bar', field },
        actual: 'bar',
        updatedAt: '2026-10-19T17:54:06Z',
        expected: 'error',
      },
      {
        name: 'single select absent timestamp',
        value: { singleSelectOptionId: 'A' },
        node: { optionId: 'B', field },
        actual: 'B',
        updatedAt: undefined,
        expected: 'error',
      },
      {
        name: 'single select null timestamp',
        value: { singleSelectOptionId: 'A' },
        node: { optionId: 'B', field },
        actual: 'B',
        updatedAt: null,
        expected: 'error',
      },
      {
        name: 'missing field value node',
        value: { singleSelectOptionId: 'A' },
        node: null,
        actual: null,
        updatedAt: undefined,
        expected: 'error',
      },
    ];

    afterEach(() => {
      mockPost.mockReset();
      jest.restoreAllMocks();
    });

    it.each(cases)(
      '$name',
      async ({ value, node, actual, updatedAt, expected }) => {
        const getCurrentTimeMilliseconds = jest.fn(() => fixedNow);
        const repository = new GraphqlProjectItemRepository(
          new LocalStorageRepository(),
          'dummy-token',
          getCurrentTimeMilliseconds,
        );
        const warn = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const responseNode =
          node === null
            ? null
            : { ...node, ...(updatedAt === undefined ? {} : { updatedAt }) };
        mockPost.mockReturnValue(
          mockJsonResponse({
            data: {
              updateProjectV2ItemFieldValue: {
                clientMutationId: null,
                projectV2Item: {
                  fieldValues: {
                    nodes: responseNode === null ? [] : [responseNode],
                  },
                },
              },
            },
          }),
        );

        const result = await repository
          .updateProjectField('project-id', fieldId, itemId, value)
          .catch((error: unknown) => error);
        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(getCurrentTimeMilliseconds).toHaveBeenCalledTimes(1);
        expect(
          getCurrentTimeMilliseconds.mock.invocationCallOrder[0],
        ).toBeLessThan(mockPost.mock.invocationCallOrder[0]);
        const query = extractRequestedQueryFromMockCall(mockPost.mock.calls[0]);
        expect(query).toContain('fieldValues(first: 50)');
        for (const valueKind of ['Text', 'Number', 'Date', 'SingleSelect']) {
          expect(query).toMatch(
            new RegExp(
              `ProjectV2ItemField${valueKind}Value\\s*\\{\\s*updatedAt`,
            ),
          );
        }
        const intendedValue =
          'singleSelectOptionId' in value
            ? value.singleSelectOptionId
            : 'text' in value
              ? value.text
              : 'number' in value
                ? String(value.number)
                : value.date;
        if (expected === 'error') {
          expect(result).toBeInstanceOf(ProjectFieldWriteVerificationError);
          expect(extractErrorMessage(result)).toContain(itemId);
          expect(extractErrorMessage(result)).toContain(fieldId);
          expect(extractErrorMessage(result)).toContain(intendedValue);
          if (actual === null) {
            expect(extractErrorMessage(result)).toContain(
              'no matching field value was found',
            );
          } else {
            expect(extractErrorMessage(result)).toContain(actual);
            expect(extractErrorMessage(result)).toContain(
              String(updatedAt ?? 'null'),
            );
            expect(extractErrorMessage(result)).toContain(requestStartedAt);
            if (result instanceof ProjectFieldWriteVerificationError) {
              expect(result.actualValueUpdatedAt).toBe(updatedAt ?? null);
              expect(result.requestStartedAt).toBe(requestStartedAt);
            }
          }
        } else {
          expect(result).toBe(expected);
          if (expected === 'overwrittenByAnotherWriter') {
            const warning = warn.mock.calls.flat().join(' ');
            for (const required of [
              itemId,
              fieldId,
              intendedValue,
              actual,
              updatedAt,
            ]) {
              expect(warning).toContain(required);
            }
          } else {
            expect(warn).not.toHaveBeenCalled();
          }
        }
      },
    );

    it.each([
      {
        name: 'all FORBIDDEN errors',
        errors: [{ type: 'FORBIDDEN', message: 'forbidden' }],
        expected: 'skipped',
      },
      {
        name: 'all archived errors',
        errors: [{ message: 'The item is archived and cannot be updated' }],
        expected: 'skipped',
      },
      {
        name: 'unresolved node error',
        errors: [{ message: 'Could not resolve to a node with the global id' }],
        expected: 'error',
      },
    ])('$name', async ({ errors, expected }) => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      mockPost.mockReturnValue(mockJsonResponse({ errors }));
      const result = await repository
        .updateProjectField('project-id', fieldId, itemId, { text: 'value' })
        .catch((error: unknown) => error);
      if (expected === 'error') {
        expect(result).toBeInstanceOf(Error);
        expect(result).not.toBeInstanceOf(ProjectFieldWriteVerificationError);
        expect(extractErrorMessage(result)).toContain(errors[0].message);
      } else {
        expect(result).toBe('skipped');
        expect(warn).toHaveBeenCalled();
      }
    });

    it.each(['overwrittenByAnotherWriter', 'verificationError'])(
      'updateProjectTextField preserves its void result or original error for %s',
      async (outcome) => {
        const repository = new GraphqlProjectItemRepository(
          new LocalStorageRepository(),
          'dummy-token',
        );
        const verificationError = new ProjectFieldWriteVerificationError(
          itemId,
          fieldId,
          'foo',
          'bar',
        );
        const update = jest.spyOn(repository, 'updateProjectField');
        if (outcome === 'verificationError') {
          update.mockRejectedValue(verificationError);
          await expect(
            repository.updateProjectTextField(
              'project-id',
              fieldId,
              itemId,
              'foo',
            ),
          ).rejects.toBe(verificationError);
        } else {
          update.mockResolvedValue('overwrittenByAnotherWriter');
          await expect(
            repository.updateProjectTextField(
              'project-id',
              fieldId,
              itemId,
              'foo',
            ),
          ).resolves.toBeUndefined();
        }
      },
    );
  });

  describe('clearProjectField', () => {
    afterEach(() => {
      mockPost.mockClear();
    });

    it('resolves without throwing when the mutation succeeds', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          data: {
            clearProjectV2ItemFieldValue: { clientMutationId: null },
          },
        }),
      );

      await expect(
        repository.clearProjectField('proj-id', 'field-id', 'item-id'),
      ).resolves.toBeUndefined();

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('resolves without throwing when the error message is the archived-item message', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              message: 'The item is archived and cannot be updated',
            },
          ],
        }),
      );

      await expect(
        repository.clearProjectField('proj-id', 'field-id', 'item-id'),
      ).resolves.toBe('skipped');

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('throws when an unexpected error occurs in clearProjectField', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [{ message: 'UNAUTHORIZED' }],
        }),
      );

      await expect(
        repository.clearProjectField('proj-id', 'field-id', 'item-id'),
      ).rejects.toThrow('UNAUTHORIZED');

      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('still throws when archived-item error is mixed with other error types in clearProjectField', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost.mockReturnValue(
        mockJsonResponse({
          errors: [
            {
              message: 'The item is archived and cannot be updated',
            },
            {
              message: 'some other error',
            },
          ],
        }),
      );

      await expect(
        repository.clearProjectField('proj-id', 'field-id', 'item-id'),
      ).rejects.toThrow(
        'The item is archived and cannot be updated\nsome other error',
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
    });
  });

  describe('addIssueToProject', () => {
    afterEach(() => {
      mockPost.mockReset();
    });

    it('returns the new item id when the mutation succeeds', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              repository: {
                issueOrPullRequest: { id: 'content-node-id' },
              },
            },
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              addProjectV2ItemById: { item: { id: 'new-item-id' } },
            },
          }),
        );

      const result = await repository.addIssueToProject(
        'proj-id',
        'https://github.com/owner/repo/issues/1',
      );

      expect(result).toBe('new-item-id');
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('returns the existing item id when the issue is already in the project', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              repository: {
                issueOrPullRequest: { id: 'content-node-id' },
              },
            },
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            errors: [{ message: 'Content already exists in this project' }],
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              repository: {
                issueOrPullRequest: {
                  projectItems: {
                    nodes: [
                      { id: 'existing-item-id', project: { id: 'proj-id' } },
                    ],
                  },
                },
              },
            },
          }),
        );

      const result = await repository.addIssueToProject(
        'proj-id',
        'https://github.com/owner/repo/issues/1',
      );

      expect(result).toBe('existing-item-id');
      expect(mockPost).toHaveBeenCalledTimes(3);
    });

    it('throws when a non-duplicate error is returned from the mutation', async () => {
      const localStorageRepository = new LocalStorageRepository();
      const repository = new GraphqlProjectItemRepository(
        localStorageRepository,
        'dummy-token',
      );

      mockPost
        .mockReturnValueOnce(
          mockJsonResponse({
            data: {
              repository: {
                issueOrPullRequest: { id: 'content-node-id' },
              },
            },
          }),
        )
        .mockReturnValueOnce(
          mockJsonResponse({
            errors: [{ message: 'UNAUTHORIZED' }],
          }),
        );

      await expect(
        repository.addIssueToProject(
          'proj-id',
          'https://github.com/owner/repo/issues/1',
        ),
      ).rejects.toThrow('UNAUTHORIZED');

      expect(mockPost).toHaveBeenCalledTimes(2);
    });
  });

  describe('GraphQL project item selection and rate-limit classification', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      mockPost.mockReset();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('selects and maps ProjectV2Item.isArchived for full and batched item fetches', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const pagePayload = {
        data: {
          node: {
            items: {
              totalCount: 1,
              pageInfo: {
                endCursor: 'cursor',
                startCursor: 'start',
                hasNextPage: false,
              },
              nodes: [
                {
                  id: 'item-1',
                  isArchived: true,
                  fieldValues: { nodes: [] },
                  content: {
                    repository: { nameWithOwner: 'owner/repo' },
                    number: 1,
                    title: 'Issue',
                    state: 'OPEN',
                    url: 'https://github.com/owner/repo/issues/1',
                    body: null,
                    createdAt: '2024-01-01T00:00:00Z',
                    labels: { nodes: [] },
                    assignees: { nodes: [] },
                  },
                },
              ],
            },
          },
        },
      };
      mockPost.mockReturnValueOnce(mockJsonResponse(pagePayload));

      const fullResult = await repository.fetchProjectItems('project');
      expect(fullResult.issues[0]?.isArchivedFromProject).toBe(true);
      expect(
        extractRequestedQueryFromMockCall(mockPost.mock.calls[0]),
      ).toContain('isArchived');

      mockPost.mockReset();
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            nodes: [
              {
                id: 'item-1',
                isArchived: true,
                fieldValues: { nodes: [] },
                content: {
                  repository: { nameWithOwner: 'owner/repo' },
                  number: 1,
                  title: 'Issue',
                  state: 'OPEN',
                  url: 'https://github.com/owner/repo/issues/1',
                  body: null,
                  createdAt: '2024-01-01T00:00:00Z',
                  labels: { nodes: [] },
                  assignees: { nodes: [] },
                },
              },
            ],
          },
        }),
      );
      const batchResult = await repository.fetchProjectItemsByIds(['item-1']);
      expect(batchResult[0]?.isArchivedFromProject).toBe(true);
      expect(
        extractRequestedQueryFromMockCall(mockPost.mock.calls[0]),
      ).toContain('isArchived');
    });

    it('classifies the three existing list query rate-limit sites as GitHubRateLimitError', async () => {
      const calls = [
        () =>
          new GraphqlProjectItemRepository(
            new LocalStorageRepository(),
            'dummy-token',
          ).fetchProjectItems('project'),
        () =>
          new GraphqlProjectItemRepository(
            new LocalStorageRepository(),
            'dummy-token',
          ).fetchProjectItemsLight('project'),
        () =>
          new GraphqlProjectItemRepository(
            new LocalStorageRepository(),
            'dummy-token',
          ).fetchProjectItemsByIds(['item-1']),
      ];
      for (const call of calls) {
        mockPost.mockImplementation(() => rateLimitResponseForSelection());
        const result = call().catch((error: unknown) => error);
        await jest.runAllTimersAsync();
        await expect(result).resolves.toBeInstanceOf(GitHubRateLimitError);
        mockPost.mockReset();
      }
    });
  });

  const rateLimitResponseForSelection = () =>
    mockJsonResponse({
      errors: [{ type: 'RATE_LIMIT', message: 'quota exhausted' }],
    });

  describe('GraphQL body rate-limit classification', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      mockPost.mockReset();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const rateLimitResponse = (message: string) =>
      mockJsonResponse({
        errors: [{ type: 'RATE_LIMIT', message }],
      });

    it('retries fetchProjectItemByUrl after a body-embedded rate limit and returns the later item', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      const content = {
        number: 7,
        title: 'Issue title',
        state: 'OPEN',
        url: 'https://github.com/owner/repo/issues/7',
        body: 'body',
        createdAt: '2024-01-01T00:00:00Z',
        author: { login: 'octocat' },
        labels: { nodes: [] },
        assignees: { nodes: [] },
        repository: { nameWithOwner: 'owner/repo' },
        projectItems: { nodes: [{ id: 'item-7', fieldValues: { nodes: [] } }] },
      };
      mockPost
        .mockReturnValueOnce(rateLimitResponse('quota exhausted'))
        .mockReturnValueOnce(
          mockJsonResponse({
            data: { repository: { issue: content, pullRequest: null } },
          }),
        );

      const resultPromise = repository.fetchProjectItemByUrl(
        'https://github.com/owner/repo/issues/7',
      );
      await jest.runAllTimersAsync();

      await expect(resultPromise).resolves.toMatchObject({ id: 'item-7' });
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('throws GitHubRateLimitError with the GraphQL message after body rate-limit retries are exhausted', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockImplementation(() => rateLimitResponse('quota exhausted'));

      const resultPromise = repository
        .fetchProjectItemByUrl('https://github.com/owner/repo/issues/8')
        .catch((error: unknown) => error);
      await jest.runAllTimersAsync();
      const error = await resultPromise;

      expect(error).toBeInstanceOf(GitHubRateLimitError);
      expect(error).toHaveProperty(
        'message',
        expect.stringContaining('quota exhausted'),
      );
      expect(mockPost).toHaveBeenCalledTimes(RATE_LIMIT_MAX_RETRIES + 1);
    });

    it('classifies every non-list GraphQL rate-limit call as GitHubRateLimitError without retrying', async () => {
      const operations = [
        {
          name: 'fetchItemId',
          invoke: (repository: GraphqlProjectItemRepository) =>
            repository.fetchItemId('project', 'owner', 'repo', 1),
        },
        {
          name: 'getProjectItemFields',
          invoke: (repository: GraphqlProjectItemRepository) =>
            repository.getProjectItemFields('owner', 'repo', 1),
        },
        {
          name: 'updateProjectField',
          invoke: (repository: GraphqlProjectItemRepository) =>
            repository.updateProjectField('project', 'field', 'item', {
              text: 'v',
            }),
        },
        {
          name: 'clearProjectField',
          invoke: (repository: GraphqlProjectItemRepository) =>
            repository.clearProjectField('project', 'field', 'item'),
        },
        {
          name: 'removeItemFromProject',
          invoke: (repository: GraphqlProjectItemRepository) =>
            repository.removeItemFromProject('project', 'item'),
        },
      ];

      for (const operation of operations) {
        mockPost.mockReturnValueOnce(
          rateLimitResponse(`${operation.name} limited`),
        );
        const repository = new GraphqlProjectItemRepository(
          new LocalStorageRepository(),
          'dummy-token',
        );
        await expect(operation.invoke(repository)).rejects.toBeInstanceOf(
          GitHubRateLimitError,
        );
        expect(mockPost).toHaveBeenCalledTimes(1);
        mockPost.mockClear();
      }
    });

    it('classifies both addIssueToProject GraphQL rate-limit checks as GitHubRateLimitError', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(rateLimitResponse('lookup limited'));
      await expect(
        repository.addIssueToProject(
          'project',
          'https://github.com/owner/repo/issues/1',
        ),
      ).rejects.toBeInstanceOf(GitHubRateLimitError);
      expect(mockPost).toHaveBeenCalledTimes(1);

      mockPost.mockReset();
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: { repository: { issueOrPullRequest: { id: 'content' } } },
        }),
      );
      mockPost.mockReturnValueOnce(rateLimitResponse('mutation limited'));
      await expect(
        repository.addIssueToProject(
          'project',
          'https://github.com/owner/repo/issues/1',
        ),
      ).rejects.toBeInstanceOf(GitHubRateLimitError);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('keeps non-rate-limit addIssueToProject errors as plain Error', async () => {
      const repository = new GraphqlProjectItemRepository(
        new LocalStorageRepository(),
        'dummy-token',
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: { repository: { issueOrPullRequest: { id: 'content' } } },
        }),
      );
      mockPost.mockReturnValueOnce(
        mockJsonResponse({ errors: [{ message: 'UNAUTHORIZED' }] }),
      );

      const error = await repository
        .addIssueToProject('project', 'https://github.com/owner/repo/issues/1')
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(GraphqlRateLimitError);
      expect(error).not.toBeInstanceOf(GitHubRateLimitError);
    });
  });
});

describe('GraphqlProjectItemRepository request callbacks', () => {
  it('calls onRequest once for each HTTP request', async () => {
    const repository = new GraphqlProjectItemRepository(
      new LocalStorageRepository(),
      'dummy-token',
    );
    mockPost.mockReturnValue(
      mockJsonResponse({
        data: {
          repository: {
            issue: {
              number: 7,
              title: 'Issue',
              state: 'OPEN',
              url: 'https://github.com/example/repo/issues/7',
              body: 'body',
              createdAt: '2024-01-01T00:00:00Z',
              updatedAt: '2024-01-01T00:00:00Z',
              author: { login: 'author' },
              labels: { nodes: [] },
              assignees: { nodes: [] },
              repository: {
                nameWithOwner: 'example/repo',
                isArchived: false,
              },
              projectItems: {
                nodes: [
                  {
                    id: 'item-7',
                    isArchived: false,
                    project: { id: 'project-id' },
                    fieldValues: { nodes: [] },
                  },
                ],
              },
            },
            pullRequest: null,
          },
        },
      }),
    );
    const onRequest = jest.fn();

    await repository.fetchProjectItemByUrl(
      'https://github.com/example/repo/issues/7',
      'project-id',
      onRequest,
    );

    expect(onRequest).toHaveBeenCalledTimes(1);
  });
});
