import { ConsoleV2InvalidProjectCodeError } from '../repository/consoleV2ProjectStorePath';
import { GitHubRateLimitError } from '../../../../../../repositories/issue/githubRateLimitRetry';
import type { ConsoleProjectItemDetail } from '../../domain/consoleProjectItemDetail';
import type {
  ConsoleV2HttpRequest,
  ConsoleV2HttpResponse,
} from './consoleV2HttpRequest';
import { createConsoleV2HttpHandler } from './consoleV2HttpHandler';

const requestOf = (
  url: string,
  headers: Record<string, string | undefined> = {},
  method = 'GET',
): ConsoleV2HttpRequest => ({ method, url: new URL(url), headers });
const jsonResponse = (
  statusCode: number,
  body: unknown,
): ConsoleV2HttpResponse => ({ kind: 'json', statusCode, body });
const project = {
  pjcode: 'example-project',
  name: 'Project',
  githubProjectUrl: 'https://github.com/users/owner/projects/1',
};
const stories = [
  {
    storyOptionId: 'story-1',
    name: 'Story',
    color: 'RED',
    description: 'Description',
    order: 0,
  },
];
const item = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Example item',
  status: 'Todo',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: '2026-12-24T00:00:00.000Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};
const handlerOf = (
  overrides: Partial<Parameters<typeof createConsoleV2HttpHandler>[0]> = {},
) => {
  const logError = jest.fn();
  const readChangesAfter = jest
    .fn()
    .mockResolvedValue({ kind: 'upToDate', latestRevision: 3 });
  const readFullSnapshot = jest.fn().mockResolvedValue({
    kind: 'snapshot',
    latestRevision: 3,
    project,
    stories,
    projectItems: [item],
  });
  const handler = createConsoleV2HttpHandler({
    accessToken: 'secret-token',
    readChangesAfter,
    readFullSnapshot,
    streamPollIntervalMilliseconds: 10,
    waitMilliseconds: jest.fn().mockResolvedValue(undefined),
    logError,
    ...overrides,
  });
  return { handler, readChangesAfter, readFullSnapshot, logError };
};

const operationRequestOf = (
  url: string,
  body: string,
  headers: Record<string, string | undefined> = {},
  method = 'POST',
): ConsoleV2HttpRequest => ({
  method,
  url: new URL(url),
  headers,
  body,
});

const validOperationBody = JSON.stringify({
  operationId: 'operation-1',
  kind: 'Status',
  projectItemId: 'item-1',
  value: { kind: 'Status', statusName: 'Done', commentBody: null },
});

describe('createConsoleV2HttpHandler authentication and routing', () => {
  it('serves project preparation limits on the projects route', async () => {
    const readProjectPreparationLimits = jest
      .fn()
      .mockResolvedValue([
        { pjcode: 'project-a', maximumPreparingIssuesCount: 7 },
      ]);
    const { handler } = handlerOf({ readProjectPreparationLimits });

    await expect(
      handler(
        requestOf('http://example.test/v2/api/projects', {
          'x-pv-token': 'secret-token',
        }),
      ),
    ).resolves.toEqual(
      jsonResponse(200, {
        projects: [{ pjcode: 'project-a', maximumPreparingIssuesCount: 7 }],
      }),
    );
    expect(readProjectPreparationLimits).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'rejects unauthenticated requests',
      request: requestOf('http://example.test/v2/api/projects'),
      expected: jsonResponse(401, 'Unauthorized'),
    },
    {
      name: 'rejects non-GET requests',
      request: requestOf(
        'http://example.test/v2/api/projects',
        { 'x-pv-token': 'secret-token' },
        'POST',
      ),
      expected: jsonResponse(405, { error: 'methodNotAllowed' }),
    },
  ])('$name', async ({ request, expected }) => {
    const { handler } = handlerOf({
      readProjectPreparationLimits: jest.fn(),
    });

    await expect(handler(request)).resolves.toEqual(expected);
  });

  it('returns not found when the projects dependency is absent', async () => {
    const { handler } = handlerOf();

    await expect(
      handler(
        requestOf('http://example.test/v2/api/projects', {
          'x-pv-token': 'secret-token',
        }),
      ),
    ).resolves.toEqual(jsonResponse(404, { error: 'notFound' }));
  });

  it('logs a projects dependency error and returns an internal error', async () => {
    const dependencyError = new Error('projects read failed');
    const readProjectPreparationLimits = jest
      .fn()
      .mockRejectedValue(dependencyError);
    const { handler, logError } = handlerOf({ readProjectPreparationLimits });

    await expect(
      handler(
        requestOf('http://example.test/v2/api/projects', {
          'x-pv-token': 'secret-token',
        }),
      ),
    ).resolves.toEqual(jsonResponse(500, { error: 'internal' }));
    expect(logError).toHaveBeenCalledWith(dependencyError);
  });

  it('applies authentication before route matching and maps route methods', async () => {
    const cases = [
      {
        request: requestOf('http://example.test/v2/api/unknown', {}),
        expected: jsonResponse(401, 'Unauthorized'),
      },
      {
        request: requestOf('http://example.test/v2/api/unknown', {
          'x-pv-token': 'wrong',
        }),
        expected: jsonResponse(401, 'Unauthorized'),
      },
      {
        request: requestOf('http://example.test/v2/api/unknown', {
          'x-pv-token': 'secret-token',
        }),
        expected: jsonResponse(404, { error: 'notFound' }),
      },
      {
        request: requestOf(
          'http://example.test/v2/api/projects/example-project/snapshot',
          { 'x-pv-token': 'secret-token' },
          'POST',
        ),
        expected: jsonResponse(405, { error: 'methodNotAllowed' }),
      },
      {
        request: requestOf(
          'http://example.test/v2/api/projects/example-project/unknown?x=1',
          { 'x-pv-token': 'secret-token' },
        ),
        expected: jsonResponse(404, { error: 'notFound' }),
      },
    ];
    const { handler } = handlerOf();

    for (const testCase of cases) {
      await expect(handler(testCase.request)).resolves.toEqual(
        testCase.expected,
      );
    }
  });

  it('refuses every protected request when the configured token is empty', async () => {
    const { handler } = handlerOf({ accessToken: '' });
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/snapshot',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(jsonResponse(401, 'Unauthorized'));
  });

  it('rejects operation requests without authentication and rejects GET operations', async () => {
    const { handler } = handlerOf();
    await expect(
      handler(
        operationRequestOf(
          'http://example.test/v2/api/projects/example-project/operations',
          validOperationBody,
        ),
      ),
    ).resolves.toEqual(jsonResponse(401, 'Unauthorized'));
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/operations',
          {
            authorization: 'Bearer secret-token',
            'x-pv-token': 'secret-token',
          },
        ),
      ),
    ).resolves.toEqual(jsonResponse(405, { error: 'methodNotAllowed' }));
  });

  it.each([false, undefined])(
    'rejects issue write operations before apply when the write flag is %s',
    async (issueOperationsEnabled) => {
      const operationApply = jest.fn().mockResolvedValue({ kind: 'applied' });
      const configuredHandler = createConsoleV2HttpHandler({
        accessToken: 'secret-token',
        issueOperationsEnabled,
        readChangesAfter: jest.fn(),
        readFullSnapshot: jest.fn(),
        streamPollIntervalMilliseconds: 10,
        waitMilliseconds: jest.fn(),
        logError: jest.fn(),
        operationApply,
      });
      const operations = [
        {
          kind: 'IssueRename',
          value: {
            kind: 'IssueRename',
            newTitle: 'Renamed issue',
            previousTitle: 'Previous title',
          },
        },
        {
          kind: 'IssueBodyUpdate',
          value: {
            kind: 'IssueBodyUpdate',
            body: 'Updated body',
            previousBody: 'Previous body',
          },
        },
        {
          kind: 'IssueCommentBodyUpdate',
          previousBody: 'Previous body',
          value: {
            kind: 'IssueCommentBodyUpdate',
            previousBody: 'Previous body',
            commentId: 'comment-1',
            body: 'Updated comment',
          },
        },
      ] as const;

      for (const operation of operations) {
        await expect(
          configuredHandler(
            operationRequestOf(
              'http://example.test/v2/api/projects/example-project/operations',
              JSON.stringify({
                operationId: `operation-${operation.kind}`,
                projectItemId: 'item-1',
                ...operation,
              }),
              { 'x-pv-token': 'secret-token' },
            ),
          ),
        ).resolves.toEqual(
          jsonResponse(501, {
            kind: 'unsupportedKind',
            operationKind: operation.kind,
          }),
        );
      }

      expect(operationApply).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      kind: 'IssueRename',
      value: {
        kind: 'IssueRename',
        newTitle: 'Renamed issue',
        previousTitle: 'Previous title',
      },
    },
    {
      kind: 'IssueBodyUpdate',
      value: {
        kind: 'IssueBodyUpdate',
        body: 'Updated body',
        previousBody: 'Previous body',
      },
    },
    {
      kind: 'IssueCommentBodyUpdate',
      previousBody: 'Previous body',
      value: {
        kind: 'IssueCommentBodyUpdate',
        previousBody: 'Previous body',
        commentId: 'comment-1',
        body: 'Updated comment',
      },
    },
  ] as const)(
    'applies $kind when the write flag is enabled',
    async (operation) => {
      const operationApply = jest.fn().mockResolvedValue({ kind: 'applied' });
      const configuredHandler = createConsoleV2HttpHandler({
        accessToken: 'secret-token',
        issueOperationsEnabled: true,
        readChangesAfter: jest.fn(),
        readFullSnapshot: jest.fn(),
        streamPollIntervalMilliseconds: 10,
        waitMilliseconds: jest.fn(),
        logError: jest.fn(),
        operationApply,
      });

      await expect(
        configuredHandler(
          operationRequestOf(
            'http://example.test/v2/api/projects/example-project/operations',
            JSON.stringify({
              operationId: `operation-${operation.kind}`,
              projectItemId: 'item-1',
              ...operation,
            }),
            { 'x-pv-token': 'secret-token' },
          ),
        ),
      ).resolves.toEqual(jsonResponse(200, { kind: 'applied' }));
      expect(operationApply).toHaveBeenCalledTimes(1);
    },
  );

  it('maps operation outcomes and malformed requests for both operation routes', async () => {
    const operationApply = jest.fn().mockResolvedValue({ kind: 'applied' });
    const configuredHandler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter: jest.fn(),
      readFullSnapshot: jest.fn(),
      streamPollIntervalMilliseconds: 10,
      waitMilliseconds: jest.fn(),
      logError: jest.fn(),
      operationApply,
    });
    const headers = {
      authorization: 'Bearer secret-token',
      'x-pv-token': 'secret-token',
    };
    for (const url of [
      'http://example.test/v2/api/projects/example-project/operations',
      'http://example.test/v2/api/example-project/operations',
    ]) {
      await expect(
        configuredHandler(operationRequestOf(url, validOperationBody, headers)),
      ).resolves.toEqual(jsonResponse(200, { kind: 'applied' }));
    }
    expect(operationApply).toHaveBeenCalledTimes(2);

    const outcomeCases = [
      {
        outcome: { kind: 'rejected', reason: 'projectItemClosedElsewhere' },
        expected: jsonResponse(200, {
          kind: 'rejected',
          reason: 'projectItemClosedElsewhere',
        }),
      },
      {
        outcome: { kind: 'retryable', reason: 'githubRequestFailed' },
        expected: jsonResponse(503, {
          kind: 'retryable',
          reason: 'githubRequestFailed',
        }),
      },
      {
        outcome: { kind: 'operationIdConflict' },
        expected: jsonResponse(409, { kind: 'operationIdConflict' }),
      },
      {
        outcome: { kind: 'unknownProject' },
        expected: jsonResponse(404, { kind: 'unknownProject' }),
      },
      {
        outcome: { kind: 'unsupportedKind', operationKind: 'Status' },
        expected: jsonResponse(501, {
          kind: 'unsupportedKind',
          operationKind: 'Status',
        }),
      },
    ];
    for (const testCase of outcomeCases) {
      operationApply.mockResolvedValueOnce(testCase.outcome);
      await expect(
        configuredHandler(
          operationRequestOf(
            'http://example.test/v2/api/projects/example-project/operations',
            validOperationBody,
            headers,
          ),
        ),
      ).resolves.toEqual(testCase.expected);
    }

    await expect(
      configuredHandler(
        operationRequestOf(
          'http://example.test/v2/api/projects/example-project/operations',
          '{bad json',
          headers,
        ),
      ),
    ).resolves.toMatchObject({ kind: 'json', statusCode: 400 });
  });

  it('keeps the operations route at 405 when no operation handler is configured', async () => {
    const { handler } = handlerOf();
    await expect(
      handler(
        operationRequestOf(
          'http://example.test/v2/api/projects/example-project/operations',
          validOperationBody,
          {
            authorization: 'Bearer secret-token',
            'x-pv-token': 'secret-token',
          },
        ),
      ),
    ).resolves.toEqual(jsonResponse(405, { error: 'methodNotAllowed' }));
  });
});

describe('createConsoleV2HttpHandler changes route', () => {
  it('maps cursor validation, use case results, project code errors, and unexpected errors', async () => {
    const cases = [
      {
        result: { kind: 'upToDate', latestRevision: 3 },
        expected: jsonResponse(200, { kind: 'upToDate', latestRevision: 3 }),
      },
      {
        result: { kind: 'changes', latestRevision: 3, entries: [] },
        expected: jsonResponse(200, {
          kind: 'changes',
          latestRevision: 3,
          entries: [],
        }),
      },
      {
        result: {
          kind: 'fullResyncRequired',
          latestRevision: 3,
          reason: 'cursorAheadOfLatestRevision',
        },
        expected: jsonResponse(200, {
          kind: 'fullResyncRequired',
          latestRevision: 3,
          reason: 'cursorAheadOfLatestRevision',
        }),
      },
      {
        result: { kind: 'invalidCursorRevision' },
        expected: jsonResponse(400, { error: 'invalidCursor' }),
      },
      {
        result: { kind: 'unknownProject' },
        expected: jsonResponse(404, { error: 'unknownProject' }),
      },
    ];
    const { handler, readChangesAfter } = handlerOf();

    for (const testCase of cases) {
      readChangesAfter.mockResolvedValueOnce(testCase.result);
      await expect(
        handler(
          requestOf(
            'http://example.test/v2/api/projects/example-project/changes?cursor=2',
            { 'x-pv-token': 'secret-token' },
          ),
        ),
      ).resolves.toEqual(testCase.expected);
    }
    expect(readChangesAfter).toHaveBeenCalledWith('example-project', 2);

    const invalidCodeError = new ConsoleV2InvalidProjectCodeError('../example');
    readChangesAfter.mockRejectedValueOnce(invalidCodeError);
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/../example/changes?cursor=2',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(jsonResponse(400, { error: 'invalidProjectCode' }));

    const unexpectedError = new Error('example failure');
    readChangesAfter.mockRejectedValueOnce(unexpectedError);
    const { logError } = handlerOf();
    const failingHandler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter: jest.fn().mockRejectedValue(unexpectedError),
      readFullSnapshot: jest.fn(),
      streamPollIntervalMilliseconds: 10,
      waitMilliseconds: jest.fn(),
      logError,
    });
    await expect(
      failingHandler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/changes?cursor=2',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(jsonResponse(500, { error: 'internal' }));
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith(unexpectedError);
  });

  it('rejects missing and invalid cursors before reading changes', async () => {
    const { handler, readChangesAfter } = handlerOf();
    const cases = ['', '01', '-1', '1.0', 'bad'];
    for (const cursor of cases) {
      await expect(
        handler(
          requestOf(
            `http://example.test/v2/api/projects/example-project/changes?cursor=${cursor}`,
            { 'x-pv-token': 'secret-token' },
          ),
        ),
      ).resolves.toEqual(jsonResponse(400, { error: 'invalidCursor' }));
    }
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/changes',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(jsonResponse(400, { error: 'invalidCursor' }));
    expect(readChangesAfter).not.toHaveBeenCalled();
  });
});

describe('createConsoleV2HttpHandler snapshot route', () => {
  it('maps snapshot results and errors', async () => {
    const { handler, readFullSnapshot, logError } = handlerOf();
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/snapshot',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(
      jsonResponse(200, {
        latestRevision: 3,
        project,
        stories,
        projectItems: [item],
      }),
    );
    expect(readFullSnapshot).toHaveBeenCalledWith('example-project');

    const cases = [
      {
        result: { kind: 'unknownProject' },
        expected: jsonResponse(404, { error: 'unknownProject' }),
      },
      {
        result: { kind: 'invalidRetainedEntryLimit' },
        expected: jsonResponse(500, { error: 'internal' }),
      },
      {
        result: { kind: 'recordedStateMissing' },
        expected: jsonResponse(500, { error: 'internal' }),
      },
    ];
    for (const testCase of cases) {
      readFullSnapshot.mockResolvedValueOnce(testCase.result);
      await expect(
        handler(
          requestOf(
            'http://example.test/v2/api/projects/example-project/snapshot',
            { 'x-pv-token': 'secret-token' },
          ),
        ),
      ).resolves.toEqual(testCase.expected);
    }
    expect(logError).toHaveBeenCalledTimes(2);
  });
});

describe('createConsoleV2HttpHandler stream route', () => {
  it('returns an internal error when the initial change read fails unexpectedly', async () => {
    const streamOpenError = new Error('stream open failure');
    const { handler, logError } = handlerOf({
      readChangesAfter: jest.fn().mockRejectedValue(streamOpenError),
    });
    const response = await handler(
      requestOf(
        'http://example.test/v2/api/projects/example-project/stream?cursor=0',
        { 'x-pv-token': 'secret-token' },
      ),
    );
    expect(response).toEqual(jsonResponse(500, { error: 'internal' }));
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith(streamOpenError);
  });

  it('selects Last-Event-ID over the query cursor and starts an event stream', async () => {
    const { handler, readChangesAfter } = handlerOf();
    const response = await handler(
      requestOf(
        'http://example.test/v2/api/projects/example-project/stream?cursor=1',
        { 'x-pv-token': 'secret-token', 'last-event-id': '2' },
      ),
    );
    expect(response).toMatchObject({ kind: 'eventStream', statusCode: 200 });
    if (response.kind !== 'eventStream')
      throw new Error('expected event stream');
    const controller = new AbortController();
    controller.abort();
    await response.start(jest.fn(), controller.signal);
    expect(readChangesAfter).toHaveBeenCalledWith('example-project', 2);
  });

  it('rejects invalid stream cursors and unknown projects before starting', async () => {
    const { handler, readChangesAfter } = handlerOf();
    const cases = [
      {
        headers: { 'x-pv-token': 'secret-token', 'last-event-id': '01' },
        url: 'http://example.test/v2/api/projects/example-project/stream?cursor=0',
        expected: jsonResponse(400, { error: 'invalidCursor' }),
      },
      {
        headers: { 'x-pv-token': 'secret-token' },
        url: 'http://example.test/v2/api/projects/example-project/stream',
        expected: jsonResponse(400, { error: 'invalidCursor' }),
      },
    ];
    for (const testCase of cases) {
      await expect(
        handler(requestOf(testCase.url, testCase.headers)),
      ).resolves.toEqual(testCase.expected);
    }
    readChangesAfter.mockResolvedValueOnce({ kind: 'unknownProject' });
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/stream?cursor=0',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(jsonResponse(404, { error: 'unknownProject' }));
  });

  it('writes patches, resyncs, polls, waits, aborts, and logs loop errors', async () => {
    const entry = {
      revision: 2,
      change: { kind: 'upsertStory', story: stories[0] },
    };
    const controller = new AbortController();
    const writes: string[] = [];
    const waitMilliseconds = jest
      .fn()
      .mockImplementation(
        async (_milliseconds: number, signal: AbortSignal) => {
          controller.abort();
          expect(signal.aborted).toBe(true);
        },
      );
    const readChangesAfter = jest.fn().mockResolvedValue({
      kind: 'changes',
      latestRevision: 2,
      entries: [entry],
    });
    const handler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter,
      readFullSnapshot: jest.fn(),
      streamPollIntervalMilliseconds: 25,
      waitMilliseconds,
      logError: jest.fn(),
    });
    const response = await handler(
      requestOf(
        'http://example.test/v2/api/projects/example-project/stream?cursor=1',
        { 'x-pv-token': 'secret-token' },
      ),
    );
    if (response.kind !== 'eventStream')
      throw new Error('expected event stream');
    await response.start(
      (chunk: string) => writes.push(chunk),
      controller.signal,
    );
    expect(writes).toEqual([
      'id: 2\nevent: patch\ndata: {"revision":2,"change":{"kind":"upsertStory","story":{"storyOptionId":"story-1","name":"Story","color":"RED","description":"Description","order":0}}}\n\n',
    ]);
    expect(waitMilliseconds).toHaveBeenCalledWith(25, controller.signal);

    const resyncWrites: string[] = [];
    const resyncHandler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter: jest.fn().mockResolvedValue({
        kind: 'fullResyncRequired',
        latestRevision: 8,
        reason: 'cursorOlderThanRetainedRange',
      }),
      readFullSnapshot: jest.fn(),
      streamPollIntervalMilliseconds: 25,
      waitMilliseconds: jest.fn(),
      logError: jest.fn(),
    });
    const resyncResponse = await resyncHandler(
      requestOf(
        'http://example.test/v2/api/projects/example-project/stream?cursor=0',
        { 'x-pv-token': 'secret-token' },
      ),
    );
    if (resyncResponse.kind !== 'eventStream')
      throw new Error('expected event stream');
    await resyncResponse.start(
      (chunk: string) => resyncWrites.push(chunk),
      new AbortController().signal,
    );
    expect(resyncWrites).toEqual([
      'event: resync\ndata: {"latestRevision":8,"reason":"cursorOlderThanRetainedRange"}\n\n',
    ]);

    const loggedError = new Error('stream failure');
    const loopLogError = jest.fn();
    const loopHandler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter: jest
        .fn()
        .mockResolvedValueOnce({ kind: 'upToDate', latestRevision: 0 })
        .mockRejectedValueOnce(loggedError),
      readFullSnapshot: jest.fn(),
      streamPollIntervalMilliseconds: 25,
      waitMilliseconds: jest.fn(),
      logError: loopLogError,
    });
    const loopResponse = await loopHandler(
      requestOf(
        'http://example.test/v2/api/projects/example-project/stream?cursor=0',
        { 'x-pv-token': 'secret-token' },
      ),
    );
    if (loopResponse.kind !== 'eventStream')
      throw new Error('expected event stream');
    await expect(
      loopResponse.start(jest.fn(), new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(loopLogError).toHaveBeenCalledWith(loggedError);
  });

  it('writes the source generated time of each stream read as a generated frame', async () => {
    const generatedAt = '2026-12-25T10:00:00Z';
    const controller = new AbortController();
    const writes: string[] = [];
    const readChangesAfter = jest
      .fn()
      .mockResolvedValueOnce({
        kind: 'upToDate',
        latestRevision: 0,
        generatedAt,
      })
      .mockResolvedValueOnce({
        kind: 'upToDate',
        latestRevision: 0,
        generatedAt,
      });
    const waitMilliseconds = jest
      .fn()
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(async () => {
        controller.abort();
      });
    const handler = createConsoleV2HttpHandler({
      accessToken: 'secret-token',
      readChangesAfter,
      readFullSnapshot: jest.fn(),
      streamPollIntervalMilliseconds: 25,
      waitMilliseconds,
      logError: jest.fn(),
    });
    const response = await handler(
      requestOf(
        'http://example.test/v2/api/projects/example-project/stream?cursor=0',
        { 'x-pv-token': 'secret-token' },
      ),
    );
    if (response.kind !== 'eventStream')
      throw new Error('expected event stream');
    await response.start(
      (chunk: string) => writes.push(chunk),
      controller.signal,
    );
    const generatedFrame = `event: generated\ndata: ${JSON.stringify({ generatedAt })}\n\n`;
    expect(writes).toEqual([generatedFrame, generatedFrame]);
  });

  it('ends the stream and logs change log results that stop polling', async () => {
    const cases = [
      {
        kind: 'unknownProject',
        result: { kind: 'unknownProject' },
      },
      {
        kind: 'invalidCursorRevision',
        result: { kind: 'invalidCursorRevision' },
      },
      {
        kind: 'invalidRetainedEntryLimit' as const,
        result: { kind: 'invalidRetainedEntryLimit' as const },
      },
      {
        kind: 'recordedStateMissing' as const,
        result: { kind: 'recordedStateMissing' as const },
      },
    ];

    for (const testCase of cases) {
      const readChangesAfter = jest
        .fn()
        .mockResolvedValueOnce({ kind: 'upToDate', latestRevision: 0 })
        .mockResolvedValueOnce(testCase.result);
      const waitMilliseconds = jest.fn().mockResolvedValue(undefined);
      const logError = jest.fn();
      const handler = createConsoleV2HttpHandler({
        accessToken: 'secret-token',
        readChangesAfter,
        readFullSnapshot: jest.fn(),
        streamPollIntervalMilliseconds: 25,
        waitMilliseconds,
        logError,
      });
      const response = await handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/stream?cursor=0',
          { 'x-pv-token': 'secret-token' },
        ),
      );
      if (response.kind !== 'eventStream')
        throw new Error('expected event stream');
      const controller = new AbortController();
      const write = jest.fn();

      await expect(
        response.start(write, controller.signal),
      ).resolves.toBeUndefined();
      expect(write).not.toHaveBeenCalled();
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledWith(expect.any(Error));
      const loggedErrors: unknown[] = logError.mock.calls.map(
        (call: unknown[]) => call[0],
      );
      const [error] = loggedErrors;
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw new Error('expected logged error');
      expect(error.message).toBe(
        `console V2 change stream stopped: ${testCase.kind}`,
      );
    }
  });
});

describe('createConsoleV2HttpHandler item detail route', () => {
  const detail: ConsoleProjectItemDetail = {
    projectItemId: 'item/7',
    url: 'https://github.com/example/repository/issues/7',
    title: 'Issue title',
    body: 'Body',
    labels: ['bug'],
    state: 'open',
    stateReason: null,
    comments: [],
    crossReferences: [],
    pullRequest: null,
    relatedPullRequests: [],
    updatedAt: new Date('2026-12-24T01:02:03.000Z'),
  };

  it('decodes the item id and maps a found detail to JSON', async () => {
    const readProjectItemDetail = jest.fn().mockResolvedValue({
      kind: 'found',
      detail,
    });
    const { handler } = handlerOf({ readProjectItemDetail });

    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/items/item%2F7/detail',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(
      jsonResponse(200, {
        ...detail,
        updatedAt: '2026-12-24T01:02:03.000Z',
        issueOperationsEnabled: false,
      }),
    );
    expect(readProjectItemDetail).toHaveBeenCalledWith(
      'example-project',
      'item/7',
    );
  });

  it.each([
    { name: 'enabled', issueOperationsEnabled: true, expected: true },
    { name: 'disabled', issueOperationsEnabled: false, expected: false },
    { name: 'missing dependency value', expected: false },
  ])(
    'includes issue operation availability when the flag is $name',
    async ({ issueOperationsEnabled, expected }) => {
      const readProjectItemDetail = jest.fn().mockResolvedValue({
        kind: 'found' as const,
        detail,
      });
      const { handler } = handlerOf({
        readProjectItemDetail,
        ...(issueOperationsEnabled === undefined
          ? {}
          : { issueOperationsEnabled }),
      });

      const response = await handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/items/item-7/detail',
          { 'x-pv-token': 'secret-token' },
        ),
      );

      expect(response).toEqual(
        jsonResponse(200, {
          ...detail,
          issueOperationsEnabled: expected,
          updatedAt: '2026-12-24T01:02:03.000Z',
        }),
      );
    },
  );

  it('maps unknown results, rate limits, and unexpected errors', async () => {
    const readProjectItemDetail = jest.fn();
    const { handler, logError } = handlerOf({ readProjectItemDetail });
    const cases = [
      {
        result: { kind: 'unknownProject' },
        expected: jsonResponse(404, { error: 'unknownProject' }),
      },
      {
        result: { kind: 'unknownItem' },
        expected: jsonResponse(404, { error: 'unknownItem' }),
      },
    ];
    for (const testCase of cases) {
      readProjectItemDetail.mockResolvedValueOnce(testCase.result);
      await expect(
        handler(
          requestOf(
            'http://example.test/v2/api/projects/example-project/items/item-7/detail',
            { 'x-pv-token': 'secret-token' },
          ),
        ),
      ).resolves.toEqual(testCase.expected);
    }

    const rateLimitError = new GitHubRateLimitError('rate limited');
    readProjectItemDetail.mockRejectedValueOnce(rateLimitError);
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/items/item-7/detail',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(jsonResponse(429, { error: 'rateLimit' }));

    const unexpectedError = new Error('detail failure');
    readProjectItemDetail.mockRejectedValueOnce(unexpectedError);
    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/items/item-7/detail',
          { 'x-pv-token': 'secret-token' },
        ),
      ),
    ).resolves.toEqual(jsonResponse(502, { error: 'badGateway' }));
    expect(logError).toHaveBeenCalledWith(unexpectedError);
  });

  it('rejects non-GET detail requests after authentication', async () => {
    const readProjectItemDetail = jest.fn();
    const { handler } = handlerOf({ readProjectItemDetail });

    await expect(
      handler(
        requestOf(
          'http://example.test/v2/api/projects/example-project/items/item-7/detail',
          { 'x-pv-token': 'secret-token' },
          'POST',
        ),
      ),
    ).resolves.toEqual(jsonResponse(405, { error: 'methodNotAllowed' }));
    expect(readProjectItemDetail).not.toHaveBeenCalled();
  });
});
