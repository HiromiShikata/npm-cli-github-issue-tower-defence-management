import { buildTriageRequest } from '../hooks/useConsoleOperations';
import type { ConsoleListItem } from '../logic/types';
import { consoleListItemsFixture } from '../testing/fixtures';
import type { ConsoleCreateIssueRequest } from './consoleApi';
import {
  ADD_STORY_OPERATION_PATH,
  ConsoleNetworkError,
  createConsoleApiClient,
  DELETE_STORY_OPERATION_PATH,
  fetchConsoleTimerSettings,
  fetchConsoleUnwrittenOperations,
  fetchProjectList,
  fetchProjectReadmeConfig,
  ISSUE_RENAME_OPERATION_PATH,
  postConsoleAddStory,
  postConsoleComment,
  postConsoleCreateIssue,
  postConsoleDeleteStory,
  postConsoleIssueBodyUpdate,
  postConsoleIssueCommentBodyUpdate,
  postConsoleIssueRename,
  postConsoleOperation,
  postConsoleReorderStory,
  postConsoleReviewComment,
  postConsoleSortStoriesByColor,
  postConsoleStoryColor,
  postConsoleStoryRename,
  postConsoleUpdateStoryDescription,
  postProjectMaxPreparingUpdate,
  STORY_RENAME_OPERATION_PATH,
  saveConsoleTimerSettings,
  setElapsedCommentFailureHandler,
} from './consoleApi';

describe('console unwritten operations API', () => {
  it('preserves failure status and defaults a missing status to false', async () => {
    const failedOperation = {
      id: 'failed-operation',
      issueUrl: 'https://github.com/example/repository/issues/42',
      acceptedAt: '2026-12-29T00:00:00.000Z',
      failed: true,
    };
    const waitingOperation = {
      id: 'waiting-operation',
      issueUrl: null,
      acceptedAt: '2026-12-29T00:00:01.000Z',
    };
    const fetchMock = mockFetchOnce({
      operations: [failedOperation, waitingOperation],
    });

    await expect(fetchConsoleUnwrittenOperations()).resolves.toStrictEqual([
      failedOperation,
      { ...waitingOperation, failed: false },
    ]);
    expect(fetchMock).toHaveBeenCalledWith('/api/unwritten');
  });
});

describe('console timer settings API', () => {
  it('reads null settings from the server', async () => {
    const fetchMock = mockFetchOnce(null);
    await expect(fetchConsoleTimerSettings()).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith('/api/timersettings');
  });

  it('posts timer settings and parses the response', async () => {
    const settings = { timerMode: true, projectMinutes: { acme: 1 } };
    const fetchMock = mockFetchOnce(settings);
    await expect(saveConsoleTimerSettings(settings)).resolves.toEqual(settings);
    expect(fetchMock).toHaveBeenCalledWith('/api/timersettings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
  });

  it('rejects unsuccessful timer settings responses', async () => {
    mockFetchOnce({}, false);
    await expect(fetchConsoleTimerSettings()).rejects.toThrow('HTTP 500');
  });

  it.each([
    {
      name: 'read response',
      invoke: () => fetchConsoleTimerSettings(),
      body: { timerMode: true, projectMinutes: { acme: -1 } },
    },
    {
      name: 'save response',
      invoke: () =>
        saveConsoleTimerSettings({
          timerMode: true,
          projectMinutes: { acme: 1 },
        }),
      body: { timerMode: 'true', projectMinutes: {} },
    },
  ])('rejects an invalid $name', async ({ invoke, body }) => {
    mockFetchOnce(body);
    await expect(invoke()).rejects.toThrow('Invalid timer settings response');
  });

  it('surfaces a network error while reading timer settings', async () => {
    const networkError = new TypeError('Failed to fetch');
    global.fetch = jest
      .fn()
      .mockRejectedValue(networkError) as unknown as typeof fetch;

    await expect(fetchConsoleTimerSettings()).rejects.toBe(networkError);
  });
});

describe('postConsoleSortStoriesByColor', () => {
  it('posts the project code as JSON', async () => {
    const fetchMock = mockFetchOnce({});
    await postConsoleSortStoriesByColor({ pjcode: 'acme' });
    expect(fetchMock).toHaveBeenCalledWith('/api/sortstoriesbycolor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pjcode: 'acme' }),
    });
  });

  it('throws the operation error reason when the response fails', async () => {
    mockFetchOnce({ error: 'Sorting failed' }, false);
    await expect(
      postConsoleSortStoriesByColor({ pjcode: 'acme' }),
    ).rejects.toThrow('Sorting failed');
  });
});

import { createIssueWithRetry } from './createIssueWithRetry';

const mockFetchOnce = (body: unknown, ok = true): jest.Mock => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const mockFetchFailureOnce = (status: number, rawBody: string): jest.Mock => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: false,
    status,
    text: async () => rawBody,
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

type MockCacheEntry = { json: jest.Mock };
type MockCache = {
  match: jest.Mock<Promise<MockCacheEntry | undefined>>;
  put: jest.Mock<Promise<void>>;
};

const installMockCaches = (
  matchResult: MockCacheEntry | undefined,
): MockCache => {
  const mockCache: MockCache = {
    match: jest.fn(async () => matchResult),
    put: jest.fn(async () => undefined),
  };
  Object.defineProperty(global, 'caches', {
    value: { open: jest.fn(async () => mockCache) },
    writable: true,
    configurable: true,
  });
  return mockCache;
};

const removeMockCaches = (): void => {
  Reflect.deleteProperty(global as Record<string, unknown>, 'caches');
};

describe('createConsoleApiClient', () => {
  beforeEach(() => {
    removeMockCaches();
  });

  afterEach(() => {
    removeMockCaches();
  });

  it('reads the item body from the api root without a token query', async () => {
    const fetchMock = mockFetchOnce({ body: '# Title' });
    const client = createConsoleApiClient();
    const body = await client.fetchItemBody('https://github.com/o/r/issues/1');
    expect(body).toBe('# Title');
    const requested = fetchMock.mock.calls[0][0] as string;
    expect(requested).toContain('/api/itembody?url=');
    expect(requested).not.toContain('k=');
  });

  it('anchors every read endpoint at the server root regardless of route', async () => {
    const readers: ((url: string) => Promise<unknown>)[] = [];
    const client = createConsoleApiClient();
    readers.push((url) => client.fetchItemBody(url));
    readers.push((url) => client.fetchComments(url));
    readers.push((url) => client.fetchPrFiles(url));
    readers.push((url) => client.fetchPrCommits(url));
    readers.push((url) => client.fetchRelatedPrs(url));
    readers.push((url) => client.fetchIssueState(url));
    readers.push((url) => client.fetchPullRequestStatus(url));
    const expectedPaths = [
      '/api/itembody',
      '/api/comments',
      '/api/prfiles',
      '/api/prcommits',
      '/api/relatedprs',
      '/api/issuetitle',
      '/api/pullrequeststatus',
    ];
    for (let index = 0; index < readers.length; index += 1) {
      const fetchMock = mockFetchOnce({});
      await readers[index]('https://github.com/o/r/issues/1');
      const requested = fetchMock.mock.calls[0][0] as string;
      expect(requested.startsWith(expectedPaths[index])).toBe(true);
      expect(requested.startsWith('/api/')).toBe(true);
      expect(requested.startsWith('./')).toBe(false);
      expect(requested.startsWith('/projects')).toBe(false);
    }
  });

  it('parses comments from the api response', async () => {
    mockFetchOnce({
      comments: [
        {
          id: 7,
          author: 'a',
          body: 'hello',
          createdAt: '2026-06-19T00:00:00.000Z',
        },
      ],
    });
    const client = createConsoleApiClient();
    const comments = await client.fetchComments(
      'https://github.com/o/r/issues/1',
    );
    expect(comments).toEqual([
      {
        id: 7,
        author: 'a',
        body: 'hello',
        createdAt: '2026-06-19T00:00:00.000Z',
      },
    ]);
  });

  it('parses changed files supporting path and filename keys', async () => {
    mockFetchOnce({
      files: [
        { path: 'a.ts', additions: 3, deletions: 1, status: 'modified' },
        { filename: 'b.ts', additions: 9, deletions: 0, status: 'added' },
      ],
    });
    const client = createConsoleApiClient();
    const files = await client.fetchPrFiles('https://github.com/o/r/pull/1');
    expect(files.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
  });

  it('returns no files when the response files array is null', async () => {
    mockFetchOnce({ files: null });
    const client = createConsoleApiClient();
    expect(await client.fetchPrFiles('https://github.com/o/r/pull/1')).toEqual(
      [],
    );
  });

  it('parses the issue state', async () => {
    mockFetchOnce({
      state: 'closed',
      merged: true,
      isPullRequest: true,
      title: 'Decorate PR links',
    });
    const client = createConsoleApiClient();
    expect(
      await client.fetchIssueState('https://github.com/o/r/pull/1'),
    ).toEqual({
      state: 'closed',
      merged: true,
      isPullRequest: true,
      title: 'Decorate PR links',
      stateReason: '',
    });
  });

  it('defaults the title to an empty string when absent', async () => {
    mockFetchOnce({ state: 'open', merged: false, isPullRequest: false });
    const client = createConsoleApiClient();
    expect(
      await client.fetchIssueState('https://github.com/o/r/issues/1'),
    ).toEqual({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: '',
      stateReason: '',
    });
  });

  it('reads the stateReason field through from the payload when present', async () => {
    mockFetchOnce({
      state: 'closed',
      merged: false,
      isPullRequest: false,
      title: 'Not planned issue',
      stateReason: 'not_planned',
    });
    const client = createConsoleApiClient();
    expect(
      await client.fetchIssueState('https://github.com/o/r/issues/2'),
    ).toEqual({
      state: 'closed',
      merged: false,
      isPullRequest: false,
      title: 'Not planned issue',
      stateReason: 'not_planned',
    });
  });

  it('parses pull request commits', async () => {
    mockFetchOnce({
      commits: [
        {
          sha: 'abc1234',
          message: 'fix: thing',
          author: 'dev',
          authoredAt: '2026-06-19T00:00:00.000Z',
        },
      ],
    });
    const client = createConsoleApiClient();
    const commits = await client.fetchPrCommits(
      'https://github.com/o/r/pull/1',
    );
    expect(commits[0].sha).toBe('abc1234');
  });

  it('parses related pull requests with summaries', async () => {
    mockFetchOnce({
      relatedPullRequests: [
        {
          url: 'https://github.com/o/r/pull/9',
          branchName: 'feat',
          createdAt: '2026-06-19T00:00:00.000Z',
          isDraft: false,
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: ['build'],
          ciStatusAvailability: 'AVAILABLE',
          summary: {
            title: 'Linked',
            body: 'body',
            additions: 10,
            deletions: 2,
            changedFiles: 3,
          },
        },
      ],
    });
    const client = createConsoleApiClient();
    const related = await client.fetchRelatedPrs(
      'https://github.com/o/r/issues/1',
    );
    expect(related[0].url).toBe('https://github.com/o/r/pull/9');
    expect(related[0].summary?.changedFiles).toBe(3);
    expect(related[0].missingRequiredCheckNames).toEqual(['build']);
  });

  it('parses the pull request status when found', async () => {
    mockFetchOnce({
      found: true,
      status: {
        isConflicted: true,
        mergeableStatus: 'CONFLICTING',
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isBranchOutOfDate: true,
        missingRequiredCheckNames: ['build', 'test'],
      },
    });
    const client = createConsoleApiClient();
    expect(
      await client.fetchPullRequestStatus('https://github.com/o/r/pull/1'),
    ).toEqual({
      found: true,
      isConflicted: true,
      mergeableStatus: 'CONFLICTING',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: true,
      missingRequiredCheckNames: ['build', 'test'],
    });
  });

  it('defaults the mergeable status to unknown when the server omits it', async () => {
    mockFetchOnce({
      found: true,
      status: {
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    });
    const client = createConsoleApiClient();
    const status = await client.fetchPullRequestStatus(
      'https://github.com/o/r/pull/1',
    );
    expect(status.mergeableStatus).toBe('UNKNOWN');
  });

  it('returns a not-found pull request status when the server reports none', async () => {
    mockFetchOnce({ found: false, status: null });
    const client = createConsoleApiClient();
    expect(
      await client.fetchPullRequestStatus('https://github.com/o/r/pull/1'),
    ).toEqual({
      found: false,
      isConflicted: false,
      mergeableStatus: 'UNKNOWN',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    });
  });

  it('throws on a non-ok response when no cache is available', async () => {
    mockFetchOnce({}, false);
    const client = createConsoleApiClient();
    await expect(
      client.fetchComments('https://github.com/o/r/issues/1'),
    ).rejects.toThrow('HTTP 500');
  });

  it('throws the error message from the JSON body of a non-ok response instead of the HTTP status code', async () => {
    const rateLimitMessage =
      'Failed to fetch body for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
    mockFetchOnce({ error: rateLimitMessage }, false);
    const client = createConsoleApiClient();
    await expect(
      client.fetchItemBody('https://github.com/o/r/issues/1'),
    ).rejects.toThrow(rateLimitMessage);
  });

  it('rejects an aborted read without reading the local copy', async () => {
    const cachedBody = {
      comments: [
        {
          id: 9,
          author: 'alice',
          body: 'hello',
          createdAt: '2026-06-19T00:00:00.000Z',
        },
      ],
    };
    const cache = installMockCaches({ json: jest.fn(async () => cachedBody) });
    const abortError = Object.assign(new Error('aborted'), {
      name: 'AbortError',
    });
    global.fetch = jest
      .fn()
      .mockRejectedValue(abortError) as unknown as typeof fetch;
    const controller = new AbortController();
    const client = createConsoleApiClient();

    await expect(
      client.fetchComments(
        'https://github.com/o/r/issues/1',
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(cache.match).not.toHaveBeenCalled();
  });

  it('returns cached comments when the network fetch rejects', async () => {
    const cachedBody = {
      comments: [
        {
          id: 9,
          author: 'alice',
          body: 'hello',
          createdAt: '2026-06-19T00:00:00.000Z',
        },
      ],
    };
    installMockCaches({ json: jest.fn(async () => cachedBody) });
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('offline')) as unknown as typeof fetch;

    const client = createConsoleApiClient();
    const comments = await client.fetchComments(
      'https://github.com/o/r/issues/1',
    );
    expect(comments).toEqual([
      {
        id: 9,
        author: 'alice',
        body: 'hello',
        createdAt: '2026-06-19T00:00:00.000Z',
      },
    ]);
  });

  it('throws when the network fails and no cache entry exists', async () => {
    installMockCaches(undefined);
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('offline')) as unknown as typeof fetch;

    const client = createConsoleApiClient();
    await expect(
      client.fetchComments('https://github.com/o/r/issues/1'),
    ).rejects.toThrow('offline');
  });
});

describe('postConsoleOperation', () => {
  it.each([
    {
      name: 'a non-JSON page',
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
      text: async () => '<html>proxy error</html>',
    },
    {
      name: 'an ok:false body',
      json: async () => ({ ok: false, error: 'upstream rejected' }),
      text: async () =>
        JSON.stringify({ ok: false, error: 'upstream rejected' }),
    },
  ])('rejects a 2xx response with $name', async ({ json, text }) => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json,
      text,
    }) as unknown as typeof fetch;
    const assertion = expect(
      postConsoleOperation('/api/triage', { action: 'close' }),
    ).rejects.toThrow();
    await assertion;
  });

  it('notifies the registered handler when the server keeps an elapsed comment pending', async () => {
    const handler = jest.fn();
    setElapsedCommentFailureHandler(handler);
    mockFetchOnce({ ok: true, elapsedCommentFailed: true });
    try {
      await postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(null);
    } finally {
      setElapsedCommentFailureHandler(null);
    }
  });

  it('does not throw when the elapsed-comment failure handler is cleared', async () => {
    setElapsedCommentFailureHandler(null);
    mockFetchOnce({ ok: true, elapsedCommentFailed: true });
    await expect(
      postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
      }),
    ).resolves.toEqual({ ok: true, elapsedCommentFailed: true });
  });

  it('posts a JSON body to the operation endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleOperation('/api/review', {
      pjcode: 'acme',
      action: 'approve_and_merge',
      prUrl: 'https://github.com/o/r/pull/1',
      projectItemId: 'PVTI_1',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/review');
    expect(init).toMatchObject({ method: 'POST' });
  });

  it('sends acceptsInProgress for triage actions with an action id', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleOperation('/api/triage', {
      pjcode: 'acme',
      action: 'close',
      issueUrl: 'https://github.com/o/r/issues/1',
      projectItemId: 'PVTI_1',
      actionId: 'triage-action',
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse((init as { body: string }).body)).toMatchObject({
      actionId: 'triage-action',
      acceptsInProgress: true,
    });
  });

  it('resolves to the parsed JSON body of a successful response', async () => {
    mockFetchOnce({ ok: true, closedAtMs: 1767225640000 });
    await expect(
      postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
      }),
    ).resolves.toEqual({ ok: true, closedAtMs: 1767225640000 });
  });

  it('resolves a triage in_progress response with the final actionstatus result', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            state: 'in_progress',
            actionId: 'triage-final',
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            state: 'completed',
            result: { ok: true, closedAtMs: 1767225640000 },
          }),
      }) as unknown as typeof fetch;

    await expect(
      postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
        actionId: 'triage-final',
      }),
    ).resolves.toEqual({ ok: true, closedAtMs: 1767225640000 });
  });

  it('rejects a triage in_progress response when actionstatus answers failed', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            state: 'in_progress',
            actionId: 'triage-failed',
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            state: 'failed',
            error: 'GitHub write rejected',
          }),
      }) as unknown as typeof fetch;

    await expect(
      postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
        actionId: 'triage-failed',
      }),
    ).rejects.toThrow('GitHub write rejected');
  });

  it('maps a finished failed actionstatus response like the direct operation response', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            state: 'in_progress',
            actionId: 'triage-finished-rate-limit',
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            state: 'failed',
            statusCode: 429,
            error: 'GitHub API rate limit exceeded',
            result: {
              ok: false,
              error: 'GitHub API rate limit exceeded',
              commentPosted: false,
              rateLimitResetAt: '2026-09-05T15:20:00.000Z',
            },
          }),
      }) as unknown as typeof fetch;

    const error = await postConsoleOperation('/api/triage', {
      pjcode: 'acme',
      action: 'close',
      issueUrl: 'https://github.com/o/r/issues/1',
      projectItemId: 'PVTI_1',
      actionId: 'triage-finished-rate-limit',
    }).catch((cause: unknown) => cause);

    expect(error).toMatchObject({
      name: 'ConsoleOperationRejectedError',
      message:
        'GitHub API rate limit exceeded; Rate limit resets at 2026-09-05T15:20:00.000Z.',
      commentPosted: false,
      httpStatus: 429,
      payload: {
        ok: false,
        error: 'GitHub API rate limit exceeded',
        commentPosted: false,
      },
    });
  });

  it('reports a truncated operation response body as a network failure, not a parse failure', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => {
        throw new TypeError('terminated');
      },
    }) as unknown as typeof fetch;
    await expect(
      postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
      }),
    ).rejects.toBeInstanceOf(ConsoleNetworkError);
  });

  it('polls actionstatus again when its response body is cut off, then resolves the final result', async () => {
    let statusCalls = 0;
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/actionstatus') {
        statusCalls += 1;
        if (statusCalls === 1) {
          return {
            ok: true,
            status: 200,
            text: async () => {
              throw new TypeError('terminated');
            },
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: true,
              state: 'completed',
              result: { ok: true, closedAtMs: 1767225640000 },
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            state: 'in_progress',
            actionId: 'triage-cut-off',
          }),
      };
    }) as unknown as typeof fetch;

    await expect(
      postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
        actionId: 'triage-cut-off',
      }),
    ).resolves.toEqual({ ok: true, closedAtMs: 1767225640000 });
    expect(statusCalls).toBe(2);
  });

  it('rejects when the successful response body cannot be parsed', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
      text: async () => '',
    }) as unknown as typeof fetch;
    await expect(
      postConsoleOperation('/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_1',
      }),
    ).rejects.toThrow('Unexpected end of JSON input');
  });

  const failingReview = (): Promise<unknown> =>
    postConsoleOperation('/api/review', {
      pjcode: 'acme',
      action: 'approve_and_merge',
      prUrl: 'https://github.com/o/r/pull/1',
      projectItemId: 'PVTI_1',
    });

  it('throws the error reason from a JSON error body', async () => {
    mockFetchFailureOnce(
      502,
      JSON.stringify({ error: 'Failed to approve PR: HTTP 422' }),
    );
    await expect(failingReview()).rejects.toThrow(
      'Failed to approve PR: HTTP 422',
    );
  });

  it('throws the raw body when the error body is not JSON', async () => {
    mockFetchFailureOnce(500, 'Internal Server Error');
    await expect(failingReview()).rejects.toThrow('Internal Server Error');
  });

  it('falls back to the status code when the error body is empty', async () => {
    mockFetchFailureOnce(500, '');
    await expect(failingReview()).rejects.toThrow('HTTP 500');
  });

  it('serializes expectedStatusName as a string, as null, or omits it, matching the value passed to the request builder', async () => {
    const itemWithStringStatus: ConsoleListItem = {
      ...consoleListItemsFixture[1],
      status: 'Preparation',
    };
    const stringRequest = buildTriageRequest(
      'acme',
      itemWithStringStatus,
      'set_status',
      { statusName: 'Awaiting Workspace' },
    );
    const fetchMockForString = mockFetchOnce({ ok: true });
    await postConsoleOperation('/api/triage', stringRequest);
    const [, stringInit] = fetchMockForString.mock.calls[0];
    const stringBody = JSON.parse(stringInit.body);
    expect(stringBody.expectedStatusName).toBe('Preparation');

    const itemWithNullStatus: ConsoleListItem = {
      ...consoleListItemsFixture[1],
      status: null,
    };
    const nullRequest = buildTriageRequest(
      'acme',
      itemWithNullStatus,
      'set_status',
      { statusName: 'Awaiting Workspace' },
    );
    const fetchMockForNull = mockFetchOnce({ ok: true });
    await postConsoleOperation('/api/triage', nullRequest);
    const [, nullInit] = fetchMockForNull.mock.calls[0];
    const nullBody = JSON.parse(nullInit.body);
    expect('expectedStatusName' in nullBody).toBe(true);
    expect(nullBody.expectedStatusName).toBeNull();

    const legacyPreDeployRequest = {
      pjcode: 'acme',
      action: 'set_status',
      issueUrl: itemWithStringStatus.url,
      projectItemId: itemWithStringStatus.projectItemId,
      statusName: 'Awaiting Workspace',
    };
    const fetchMockForAbsentKey = mockFetchOnce({ ok: true });
    await postConsoleOperation('/api/triage', legacyPreDeployRequest);
    const [, absentKeyInit] = fetchMockForAbsentKey.mock.calls[0];
    const absentKeyBody = JSON.parse(absentKeyInit.body);
    expect('expectedStatusName' in absentKeyBody).toBe(false);
  });
});

describe('postConsoleReviewComment', () => {
  it('posts the inline review comment body to the reviewcomment endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleReviewComment({
      pjcode: 'acme',
      url: 'https://github.com/o/r/pull/1',
      path: 'src/index.ts',
      line: 42,
      side: 'RIGHT',
      body: 'Consider extracting this into a helper.',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/reviewcomment');
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      pjcode: 'acme',
      url: 'https://github.com/o/r/pull/1',
      path: 'src/index.ts',
      line: 42,
      side: 'RIGHT',
      body: 'Consider extracting this into a helper.',
    });
  });

  it('throws the GitHub error reason surfaced by the server', async () => {
    mockFetchFailureOnce(
      502,
      JSON.stringify({
        error:
          'Failed to create review comment on PR https://github.com/o/r/pull/1: line must be part of the diff',
      }),
    );
    await expect(
      postConsoleReviewComment({
        pjcode: 'acme',
        url: 'https://github.com/o/r/pull/1',
        path: 'src/index.ts',
        line: 42,
        side: 'RIGHT',
        body: 'Consider extracting this into a helper.',
      }),
    ).rejects.toThrow('line must be part of the diff');
  });
});

describe('story write helpers return the story list the server answered with', () => {
  const answeredStories = [
    { id: 'opt_a', name: 'Alpha', color: 'RED', description: 'first' },
  ];
  const expectedStories = [{ id: 'opt_a', name: 'Alpha', color: 'RED' }];
  const writes: [string, () => Promise<unknown>][] = [
    [
      'color',
      () =>
        postConsoleStoryColor({
          pjcode: 'acme',
          storyOptionId: 'opt_a',
          newColor: 'RED',
          nameWithOwner: 'acme/portal',
        }),
    ],
    [
      'reorder',
      () =>
        postConsoleReorderStory({
          pjcode: 'acme',
          storyOptionId: 'opt_a',
          direction: 'up',
        }),
    ],
    ['sort by color', () => postConsoleSortStoriesByColor({ pjcode: 'acme' })],
    [
      'delete',
      () =>
        postConsoleDeleteStory({
          pjcode: 'acme',
          storyOptionId: 'opt_a',
        }),
    ],
    [
      'rename',
      () =>
        postConsoleStoryRename({
          pjcode: 'acme',
          storyOptionId: 'opt_a',
          newName: 'Alpha',
        }),
    ],
    [
      'description',
      () =>
        postConsoleUpdateStoryDescription({
          pjcode: 'acme',
          storyOptionId: 'opt_a',
          description: 'first',
        }),
    ],
  ];

  it.each(writes)(
    'returns the stories from the %s response body',
    async (_name, write) => {
      mockFetchOnce({ ok: true, stories: answeredStories });
      expect(await write()).toEqual(expectedStories);
    },
  );

  it.each(writes)(
    'returns null when the %s response carries no story list',
    async (_name, write) => {
      mockFetchOnce({ ok: true });
      expect(await write()).toBeNull();
    },
  );
});

describe('postConsoleAddStory', () => {
  it('posts the story name to the addstory endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleAddStory({
      pjcode: 'acme',
      storyName: 'My new story',
      color: 'GREEN',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ADD_STORY_OPERATION_PATH);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      pjcode: 'acme',
      storyName: 'My new story',
      color: 'GREEN',
    });
  });

  it('returns the stories array from the response body', async () => {
    const stories = [
      { id: 'opt_first', name: 'First story', color: 'BLUE', description: '' },
      { id: 'opt_new', name: 'My new story', color: 'RED', description: '' },
    ];
    mockFetchOnce({ ok: true, stories });
    const result = await postConsoleAddStory({
      pjcode: 'acme',
      storyName: 'My new story',
      color: 'RED',
    });
    expect(result).toEqual([
      { id: 'opt_first', name: 'First story', color: 'BLUE' },
      { id: 'opt_new', name: 'My new story', color: 'RED' },
    ]);
  });

  it('returns null when the response body has no stories field, so the caller re-reads the stories tab', async () => {
    mockFetchOnce({ ok: true });
    const result = await postConsoleAddStory({
      pjcode: 'acme',
      storyName: 'My new story',
      color: 'RED',
    });
    expect(result).toBeNull();
  });

  it('throws the error reason surfaced by the server', async () => {
    mockFetchFailureOnce(
      400,
      JSON.stringify({ error: 'storyName is required' }),
    );
    await expect(
      postConsoleAddStory({ pjcode: 'acme', storyName: '', color: 'RED' }),
    ).rejects.toThrow('storyName is required');
  });
});

describe('postConsoleDeleteStory', () => {
  it('posts only the pjcode and storyOptionId to the deletestory endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleDeleteStory({
      pjcode: 'acme',
      storyOptionId: 'opt_abc',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(DELETE_STORY_OPERATION_PATH);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      pjcode: 'acme',
      storyOptionId: 'opt_abc',
    });
  });

  it('throws the error reason surfaced by the server', async () => {
    mockFetchFailureOnce(
      400,
      JSON.stringify({ error: 'storyOptionId is required' }),
    );
    await expect(
      postConsoleDeleteStory({
        pjcode: 'acme',
        storyOptionId: '',
      }),
    ).rejects.toThrow('storyOptionId is required');
  });
});

describe('postConsoleStoryRename', () => {
  it('posts storyOptionId and newName to the renamestory endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleStoryRename({
      pjcode: 'acme',
      storyOptionId: 'opt_abc',
      newName: 'New Story Name',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(STORY_RENAME_OPERATION_PATH);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      pjcode: 'acme',
      storyOptionId: 'opt_abc',
      newName: 'New Story Name',
    });
  });

  it('throws the error reason surfaced by the server', async () => {
    mockFetchFailureOnce(400, JSON.stringify({ error: 'newName is required' }));
    await expect(
      postConsoleStoryRename({
        pjcode: 'acme',
        storyOptionId: 'opt_abc',
        newName: '',
      }),
    ).rejects.toThrow('newName is required');
  });
});

describe('fetchProjectReadmeConfig', () => {
  it('fetches from the project readme config endpoint and returns the count', async () => {
    const fetchMock = mockFetchOnce({ maximumPreparingIssuesCount: 5 });
    const result = await fetchProjectReadmeConfig('my-proj');
    expect(result).toEqual({ maximumPreparingIssuesCount: 5 });
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('/api/projectreadmeconfig');
    expect(url).toContain('pjcode=my-proj');
  });

  it('returns null when the response has no numeric count', async () => {
    mockFetchOnce({ maximumPreparingIssuesCount: null });
    const result = await fetchProjectReadmeConfig('my-proj');
    expect(result).toEqual({ maximumPreparingIssuesCount: null });
  });

  it('throws when the response is not ok', async () => {
    mockFetchFailureOnce(
      502,
      JSON.stringify({ error: 'github token is not configured' }),
    );
    await expect(fetchProjectReadmeConfig('my-proj')).rejects.toThrow(
      'github token is not configured',
    );
  });
});

describe('postProjectMaxPreparingUpdate', () => {
  it('includes the project setting seen at press time', async () => {
    const fetchMock = mockFetchOnce({});
    const request = {
      pjcode: 'press-proj',
      maximumPreparingIssuesCount: 7,
      seenMaximumPreparingIssuesCount: 5,
    };

    await postProjectMaxPreparingUpdate(request);

    expect(fetchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ body: JSON.stringify(request) }),
    );
  });

  it('adds the value the settings screen read for that project', async () => {
    mockFetchOnce({ maximumPreparingIssuesCount: 4 });
    await fetchProjectReadmeConfig('read-proj');
    const fetchMock = mockFetchOnce({});

    await postProjectMaxPreparingUpdate({
      pjcode: 'read-proj',
      maximumPreparingIssuesCount: 9,
    });

    expect(fetchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        body: JSON.stringify({
          pjcode: 'read-proj',
          maximumPreparingIssuesCount: 9,
          seenMaximumPreparingIssuesCount: 4,
        }),
      }),
    );
  });

  it('treats a saved value as the one seen for the next save', async () => {
    mockFetchOnce({});
    await postProjectMaxPreparingUpdate({
      pjcode: 'saved-proj',
      maximumPreparingIssuesCount: 6,
    });
    const fetchMock = mockFetchOnce({});

    await postProjectMaxPreparingUpdate({
      pjcode: 'saved-proj',
      maximumPreparingIssuesCount: 8,
    });

    expect(fetchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        body: JSON.stringify({
          pjcode: 'saved-proj',
          maximumPreparingIssuesCount: 8,
          seenMaximumPreparingIssuesCount: 6,
        }),
      }),
    );
  });

  it('POSTs to the project settings endpoint with the count', async () => {
    const fetchMock = mockFetchOnce({});
    await postProjectMaxPreparingUpdate({
      pjcode: 'acme',
      maximumPreparingIssuesCount: 7,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/projectsettings',
      expect.objectContaining({ method: 'POST' }),
    );
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      pjcode: 'acme',
      maximumPreparingIssuesCount: 7,
    });
  });

  it('throws when the response is not ok', async () => {
    mockFetchFailureOnce(
      400,
      JSON.stringify({
        error: 'maximumPreparingIssuesCount must be a positive integer',
      }),
    );
    await expect(
      postProjectMaxPreparingUpdate({
        pjcode: 'acme',
        maximumPreparingIssuesCount: 0,
      }),
    ).rejects.toThrow('maximumPreparingIssuesCount must be a positive integer');
  });
});

describe('postConsoleComment', () => {
  const request = {
    pjcode: 'acme',
    url: 'https://github.com/o/r/issues/1',
    body: 'ok',
  };

  it('notifies the registered handler for an elapsed-comment failure response', async () => {
    const handler = jest.fn();
    setElapsedCommentFailureHandler(handler);
    mockFetchOnce({ ok: true, elapsedCommentFailed: true, comment: null });
    try {
      await postConsoleComment(request);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(request.url);
    } finally {
      setElapsedCommentFailureHandler(null);
    }
  });

  it('returns posted true with the comment on success', async () => {
    mockFetchOnce({
      ok: true,
      comment: {
        id: 5,
        author: 'bot',
        body: 'ok',
        createdAt: '2026-09-05T14:00:00.000Z',
      },
    });
    const result = await postConsoleComment(request);
    expect(result).toEqual({
      posted: true,
      comment: {
        id: 5,
        author: 'bot',
        body: 'ok',
        createdAt: '2026-09-05T14:00:00.000Z',
      },
    });
  });

  it('returns posted false with the server error reason when the HTTP response is not ok', async () => {
    mockFetchFailureOnce(
      502,
      JSON.stringify({ error: 'github token is not configured' }),
    );
    const result = await postConsoleComment(request);
    expect(result).toEqual({
      posted: false,
      error: 'github token is not configured',
      rateLimitResetAt: null,
    });
  });

  it('returns posted false with the error field when the backend returns ok: false', async () => {
    mockFetchOnce({ ok: false, error: 'API rate limit exceeded' });
    const result = await postConsoleComment(request);
    expect(result).toEqual({
      posted: false,
      error: 'API rate limit exceeded',
      rateLimitResetAt: null,
    });
  });

  it('returns posted false with rateLimitResetAt when the backend signals a rate-limit', async () => {
    mockFetchOnce({
      ok: false,
      error: 'HTTP 403 GitHub API rate limit exceeded',
      rateLimitResetAt: '2026-09-05T15:20:00.000Z',
    });
    const result = await postConsoleComment(request);
    expect(result).toEqual({
      posted: false,
      error: 'HTTP 403 GitHub API rate limit exceeded',
      rateLimitResetAt: '2026-09-05T15:20:00.000Z',
    });
  });

  it('reports the GitHub error text when the server returns a rate-limited comment failure', async () => {
    mockFetchOnce({
      ok: false,
      error: 'HTTP 403 GitHub API rate limit exceeded',
      rateLimitResetAt: '2026-09-05T15:20:00.000Z',
    });
    const result = await postConsoleComment(request);
    expect(result).toEqual({
      posted: false,
      error: 'HTTP 403 GitHub API rate limit exceeded',
      rateLimitResetAt: '2026-09-05T15:20:00.000Z',
    });
  });

  it('returns posted false with a fallback error when the comment field is absent', async () => {
    mockFetchOnce({ ok: true });
    const result = await postConsoleComment(request);
    expect(result).toEqual({
      posted: false,
      error: 'comment was not returned',
      rateLimitResetAt: null,
    });
  });

  it('returns main rate-limit text when the queued comment response is rate limited', async () => {
    const rateLimitMessage = 'HTTP 403 GitHub API rate limit exceeded';
    mockFetchOnce({
      ok: false,
      error: rateLimitMessage,
      rateLimitResetAt: '2026-09-05T15:20:00.000Z',
    });
    const result = await postConsoleComment(request);
    expect(result).toEqual({
      posted: false,
      error: rateLimitMessage,
      rateLimitResetAt: '2026-09-05T15:20:00.000Z',
    });
    expect(result).not.toEqual(
      expect.objectContaining({ error: 'comment was not returned' }),
    );
  });
});

describe('fetchProjectList', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses a valid projectUrls map from the response', async () => {
    mockFetchOnce({
      pjcodes: ['acme'],
      projectUrls: {
        acme: 'https://github.com/users/owner/projects/1',
        beta: 'https://github.com/users/owner/projects/2',
      },
    });
    const result = await fetchProjectList();
    expect(result.projectUrls).toEqual({
      acme: 'https://github.com/users/owner/projects/1',
      beta: 'https://github.com/users/owner/projects/2',
    });
    expect(result.actionableCounts).toBeNull();
  });

  it('returns null projectUrls when the field is null', async () => {
    mockFetchOnce({ pjcodes: ['acme'], projectUrls: null });
    const result = await fetchProjectList();
    expect(result.projectUrls).toBeNull();
  });

  it('returns null projectUrls when the field is an array', async () => {
    mockFetchOnce({
      pjcodes: ['acme'],
      projectUrls: ['https://github.com/users/owner/projects/1'],
    });
    const result = await fetchProjectList();
    expect(result.projectUrls).toBeNull();
  });

  it('returns null projectUrls when the field is a non-object primitive', async () => {
    mockFetchOnce({ pjcodes: ['acme'], projectUrls: 42 });
    const result = await fetchProjectList();
    expect(result.projectUrls).toBeNull();
  });

  it('filters out non-string values from the projectUrls map', async () => {
    mockFetchOnce({
      pjcodes: ['acme'],
      projectUrls: {
        acme: 'https://github.com/users/owner/projects/1',
        beta: 99,
        gamma: null,
      },
    });
    const result = await fetchProjectList();
    expect(result.projectUrls).toEqual({
      acme: 'https://github.com/users/owner/projects/1',
    });
  });
});

describe('fetchProjectList disabledPjcodes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses a disabledPjcodes array of strings from the response', async () => {
    mockFetchOnce({
      pjcodes: ['acme', 'sandbox'],
      disabledPjcodes: ['sandbox'],
    });
    const result = await fetchProjectList();
    expect(result.disabledPjcodes).toEqual(['sandbox']);
  });

  it('filters out non-string entries from disabledPjcodes', async () => {
    mockFetchOnce({
      pjcodes: ['acme'],
      disabledPjcodes: ['acme', 42, null],
    });
    const result = await fetchProjectList();
    expect(result.disabledPjcodes).toEqual(['acme']);
  });

  it('defaults disabledPjcodes to an empty array when the field is absent', async () => {
    mockFetchOnce({ pjcodes: ['acme'] });
    const result = await fetchProjectList();
    expect(result.disabledPjcodes).toEqual([]);
  });

  it('defaults disabledPjcodes to an empty array when disabledPjcodes is not an array', async () => {
    mockFetchOnce({ pjcodes: ['acme'], disabledPjcodes: 'sandbox' });
    const result = await fetchProjectList();
    expect(result.disabledPjcodes).toEqual([]);
  });

  it('defaults disabledPjcodes to an empty array on the fallback response when the payload is not an object', async () => {
    mockFetchOnce(null);
    const result = await fetchProjectList();
    expect(result.disabledPjcodes).toEqual([]);
    expect(result.actionableCounts).toBeNull();
  });
});

describe('fetchProjectList actionableCounts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const fetchActionableCountsFor = async (payload: unknown) => {
    mockFetchOnce(payload);
    const result = await fetchProjectList();
    return result.actionableCounts;
  };

  it('parses a well-formed actionableCounts object from the response', async () => {
    const actionableCounts = await fetchActionableCountsFor({
      pjcodes: ['acme', 'beta'],
      actionableCounts: {
        todoByHumanCounts: { acme: 3, beta: 0 },
        awaitingOwnerCounts: { acme: 1, beta: 7 },
      },
    });
    expect(actionableCounts).toEqual({
      todoByHumanCounts: { acme: 3, beta: 0 },
      awaitingOwnerCounts: { acme: 1, beta: 7 },
    });
  });

  it('keeps only the number entries of each count record and drops every other value type', async () => {
    const cases = [
      {
        name: 'non-number values inside todoByHumanCounts',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: {
              acme: 3,
              zero: 0,
              asString: '4',
              asNull: null,
              asBoolean: true,
              asObject: { count: 1 },
              asArray: [2],
            },
            awaitingOwnerCounts: { acme: 1 },
          },
        },
        expected: {
          todoByHumanCounts: { acme: 3, zero: 0 },
          awaitingOwnerCounts: { acme: 1 },
        },
      },
      {
        name: 'non-number values inside awaitingOwnerCounts',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: { acme: 3 },
            awaitingOwnerCounts: {
              acme: 1,
              zero: 0,
              asString: '4',
              asNull: null,
              asBoolean: false,
              asObject: { count: 1 },
              asArray: [2],
            },
          },
        },
        expected: {
          todoByHumanCounts: { acme: 3 },
          awaitingOwnerCounts: { acme: 1, zero: 0 },
        },
      },
      {
        name: 'non-number values inside both records at once',
        payload: {
          pjcodes: ['acme', 'beta'],
          actionableCounts: {
            todoByHumanCounts: { acme: 2, beta: 'two' },
            awaitingOwnerCounts: { acme: null, beta: 5 },
          },
        },
        expected: {
          todoByHumanCounts: { acme: 2 },
          awaitingOwnerCounts: { beta: 5 },
        },
      },
      {
        name: 'only non-number values in both records',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: { acme: '1' },
            awaitingOwnerCounts: { acme: false },
          },
        },
        expected: { todoByHumanCounts: {}, awaitingOwnerCounts: {} },
      },
      {
        name: 'both records empty',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: { todoByHumanCounts: {}, awaitingOwnerCounts: {} },
        },
        expected: { todoByHumanCounts: {}, awaitingOwnerCounts: {} },
      },
    ];

    const actual = [];
    for (const testCase of cases) {
      actual.push({
        name: testCase.name,
        actionableCounts: await fetchActionableCountsFor(testCase.payload),
      });
    }

    expect(actual).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        actionableCounts: testCase.expected,
      })),
    );
  });

  it('returns null unless actionableCounts is an object carrying two object-shaped records', async () => {
    const wellFormed = {
      todoByHumanCounts: { acme: 2 },
      awaitingOwnerCounts: { acme: 1 },
    };
    const cases = [
      {
        name: 'a well-formed object (control)',
        payload: { pjcodes: ['acme'], actionableCounts: wellFormed },
        expected: wellFormed,
      },
      {
        name: 'the field is omitted',
        payload: { pjcodes: ['acme'] },
        expected: null,
      },
      {
        name: 'the field is null',
        payload: { pjcodes: ['acme'], actionableCounts: null },
        expected: null,
      },
      {
        name: 'the field is an array',
        payload: { pjcodes: ['acme'], actionableCounts: [wellFormed] },
        expected: null,
      },
      {
        name: 'the field is a string',
        payload: { pjcodes: ['acme'], actionableCounts: 'acme' },
        expected: null,
      },
      {
        name: 'the field is a number',
        payload: { pjcodes: ['acme'], actionableCounts: 42 },
        expected: null,
      },
      {
        name: 'the field is a boolean',
        payload: { pjcodes: ['acme'], actionableCounts: true },
        expected: null,
      },
      {
        name: 'the field is an empty object',
        payload: { pjcodes: ['acme'], actionableCounts: {} },
        expected: null,
      },
      {
        name: 'todoByHumanCounts is absent',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: { awaitingOwnerCounts: { acme: 1 } },
        },
        expected: null,
      },
      {
        name: 'awaitingOwnerCounts is absent',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: { todoByHumanCounts: { acme: 2 } },
        },
        expected: null,
      },
      {
        name: 'todoByHumanCounts is an array',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: [2],
            awaitingOwnerCounts: { acme: 1 },
          },
        },
        expected: null,
      },
      {
        name: 'todoByHumanCounts is null',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: null,
            awaitingOwnerCounts: { acme: 1 },
          },
        },
        expected: null,
      },
      {
        name: 'todoByHumanCounts is a string',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: 'acme',
            awaitingOwnerCounts: { acme: 1 },
          },
        },
        expected: null,
      },
      {
        name: 'awaitingOwnerCounts is an array',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: { acme: 2 },
            awaitingOwnerCounts: [1],
          },
        },
        expected: null,
      },
      {
        name: 'awaitingOwnerCounts is null',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: { acme: 2 },
            awaitingOwnerCounts: null,
          },
        },
        expected: null,
      },
      {
        name: 'awaitingOwnerCounts is a number',
        payload: {
          pjcodes: ['acme'],
          actionableCounts: {
            todoByHumanCounts: { acme: 2 },
            awaitingOwnerCounts: 1,
          },
        },
        expected: null,
      },
    ];

    const actual = [];
    for (const testCase of cases) {
      actual.push({
        name: testCase.name,
        actionableCounts: await fetchActionableCountsFor(testCase.payload),
      });
    }

    expect(actual).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        actionableCounts: testCase.expected,
      })),
    );
  });

  it('returns null actionableCounts when the top-level payload is not an object', async () => {
    const payloads: unknown[] = [null, 'projects', 42, []];

    const actual = [];
    for (const payload of payloads) {
      actual.push(await fetchActionableCountsFor(payload));
    }

    expect(actual).toEqual([null, null, null, null]);
  });
});

describe('postConsoleIssueRename', () => {
  it('includes the title seen at press time', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const request = {
      issueUrl: 'https://github.com/example/repository/issues/42',
      newTitle: 'New task title',
      seenTitle: 'Title at press time',
    };

    await postConsoleIssueRename(request);

    expect(fetchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ body: JSON.stringify(request) }),
    );
  });

  it('posts issueUrl and newTitle to the renameissue endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleIssueRename({
      issueUrl: 'https://github.com/o/r/issues/42',
      newTitle: 'New task title',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ISSUE_RENAME_OPERATION_PATH);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      issueUrl: 'https://github.com/o/r/issues/42',
      newTitle: 'New task title',
    });
  });

  it('throws the error reason surfaced by the server', async () => {
    mockFetchFailureOnce(
      400,
      JSON.stringify({ error: 'newTitle is required' }),
    );
    await expect(
      postConsoleIssueRename({
        issueUrl: 'https://github.com/o/r/issues/42',
        newTitle: '',
      }),
    ).rejects.toThrow('newTitle is required');
  });
});

describe('postConsoleIssueBodyUpdate', () => {
  it('includes the body seen at press time', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const request = {
      issueUrl: 'https://github.com/example/repository/issues/42',
      body: '- [x] rewritten body',
      seenBody: 'Body at press time',
    };

    await postConsoleIssueBodyUpdate(request);

    expect(fetchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ body: JSON.stringify(request) }),
    );
  });

  it('posts issueUrl and body to the issuebody endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleIssueBodyUpdate({
      issueUrl: 'https://github.com/o/r/issues/42',
      body: '- [x] rewritten body',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/issuebody');
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      issueUrl: 'https://github.com/o/r/issues/42',
      body: '- [x] rewritten body',
    });
  });

  it('throws the error reason surfaced by the server', async () => {
    mockFetchFailureOnce(400, JSON.stringify({ error: 'body is required' }));
    await expect(
      postConsoleIssueBodyUpdate({
        issueUrl: 'https://github.com/o/r/issues/42',
        body: '',
      }),
    ).rejects.toThrow('body is required');
  });
});

describe('postConsoleIssueCommentBodyUpdate', () => {
  it('includes the comment body seen at press time', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const request = {
      issueUrl: 'https://github.com/example/repository/issues/42',
      commentId: 4242,
      body: '- [x] rewritten comment body',
      seenCommentBody: 'Comment body at press time',
    };

    await postConsoleIssueCommentBodyUpdate(request);

    expect(fetchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ body: JSON.stringify(request) }),
    );
  });

  it('posts issueUrl, commentId and body to the issuecommentbody endpoint', async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    await postConsoleIssueCommentBodyUpdate({
      issueUrl: 'https://github.com/o/r/issues/42',
      commentId: 4242,
      body: '- [x] rewritten comment body',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/issuecommentbody');
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      issueUrl: 'https://github.com/o/r/issues/42',
      commentId: 4242,
      body: '- [x] rewritten comment body',
    });
  });

  it('throws the error reason surfaced by the server', async () => {
    mockFetchFailureOnce(
      400,
      JSON.stringify({ error: 'commentId is required' }),
    );
    await expect(
      postConsoleIssueCommentBodyUpdate({
        issueUrl: 'https://github.com/o/r/issues/42',
        commentId: 4242,
        body: '',
      }),
    ).rejects.toThrow('commentId is required');
  });
});

describe('createConsoleApiClient request failure classification', () => {
  const originalFetch = global.fetch;
  const itemUrl = 'https://github.com/o/r/issues/1';

  beforeEach(() => {
    removeMockCaches();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    removeMockCaches();
  });

  it('rejects with ConsoleNetworkError when the browser fetch fails at network level', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(
        new TypeError('Failed to fetch'),
      ) as unknown as typeof fetch;
    const client = createConsoleApiClient();
    const error = await client.fetchItemBody(itemUrl).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(ConsoleNetworkError);
    expect((error as Error).name).toBe('ConsoleNetworkError');
    expect((error as Error).message).toBe('Failed to fetch');
  });

  it('rejects with a plain Error carrying the status for a non-ok HTTP response', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({}),
      text: async () => 'Bad Gateway',
    }) as unknown as typeof fetch;
    const client = createConsoleApiClient();
    const error = await client.fetchItemBody(itemUrl).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ConsoleNetworkError);
    expect((error as Error).message).toBe('HTTP 502');
  });
});

describe('postConsoleCreateIssue error body', () => {
  const createRequest = {
    pjcode: 'acme',
    title: 'Gateway task',
    storyName: 'TDPM Console port',
    nameWithOwner: 'acme-labs/portal',
    actionId: 'action-gateway-1',
  };

  it('sends acceptsInProgress for createissue actions with an action id', async () => {
    const fetchMock: jest.Mock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        issueUrl: 'https://github.com/o/r/issues/42',
      }),
      text: async () => '',
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await postConsoleCreateIssue(createRequest);

    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse((init as { body: string }).body)).toMatchObject({
      actionId: createRequest.actionId,
      acceptsInProgress: true,
    });
  });

  const singleReadResponse = (
    status: number,
    contentType: string,
    raw: string,
  ) => {
    let bodyUsed = false;
    const consume = async (): Promise<string> => {
      if (bodyUsed) {
        throw new TypeError('Body is unusable: Body has already been read');
      }
      bodyUsed = true;
      return raw;
    };
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? contentType : null,
      },
      json: async () => JSON.parse(await consume()),
      text: consume,
    };
  };

  afterEach(() => {
    global.fetch = undefined as unknown as typeof fetch;
  });

  it('reports a readable reason from a non-JSON text/plain 500 body without reading the body twice', async () => {
    global.fetch = jest.fn(async () =>
      singleReadResponse(500, 'text/plain', 'upstream gateway down'),
    ) as unknown as typeof fetch;

    const result = await postConsoleCreateIssue(createRequest);

    expect(result).toEqual({
      httpStatus: 500,
      body: {
        ok: false,
        error: expect.stringContaining('upstream gateway down'),
      },
    });
  });

  it('preserves the existing create response mapping', async () => {
    global.fetch = jest.fn(async () =>
      singleReadResponse(
        400,
        'application/json',
        '{"error":"invalid request"}',
      ),
    ) as unknown as typeof fetch;

    await expect(postConsoleCreateIssue(createRequest)).resolves.toEqual({
      httpStatus: 400,
      body: { error: 'invalid request' },
    });
  });

  it('waits for the final action result instead of treating in_progress as success', async () => {
    const createRequest = {
      pjcode: 'acme',
      title: 'Accepted task',
      storyName: 'TDPM Console port',
      nameWithOwner: 'acme-labs/portal',
      actionId: 'direct-create-in-progress',
    };
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        singleReadResponse(
          200,
          'application/json',
          JSON.stringify({
            ok: true,
            state: 'in_progress',
            actionId: createRequest.actionId,
          }),
        ),
      )
      .mockResolvedValueOnce(
        singleReadResponse(
          200,
          'application/json',
          JSON.stringify({
            ok: true,
            state: 'completed',
            result: {
              issueUrl: 'https://github.com/acme-labs/portal/issues/42',
            },
          }),
        ),
      ) as unknown as typeof fetch;

    await expect(postConsoleCreateIssue(createRequest)).resolves.toEqual(
      expect.objectContaining({
        httpStatus: 200,
        body: { issueUrl: 'https://github.com/acme-labs/portal/issues/42' },
      }),
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('classifies a non-JSON text/plain 500 create response as unconfirmed', async () => {
    global.fetch = jest.fn(async () =>
      singleReadResponse(500, 'text/plain', 'upstream gateway down'),
    ) as unknown as typeof fetch;
    const send = async (request: ConsoleCreateIssueRequest) => {
      const result = await postConsoleCreateIssue(request);
      if (typeof result === 'string') {
        throw new Error(result);
      }
      return result;
    };
    const wait = jest.fn().mockResolvedValue(undefined);

    const outcome = await createIssueWithRetry(send, createRequest, { wait });

    expect(outcome.kind).toBe('unconfirmed');
  });

  it('preserves the server web push public key in the project response', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        pjcodes: ['acme'],
        webPushVapidPublicKey: 'fake-public-key',
      }),
    })) as unknown as typeof fetch;

    await expect(fetchProjectList()).resolves.toEqual(
      expect.objectContaining({ webPushVapidPublicKey: 'fake-public-key' }),
    );
  });
});
