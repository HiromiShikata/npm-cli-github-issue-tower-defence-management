import {
  GRAPHQL_RETRY_LIMIT,
  postGithubGraphqlJson,
} from './githubGraphqlClient';

const fetchMock = jest.fn<
  Promise<Response>,
  [RequestInfo | URL, RequestInit?]
>();

const QUERY = 'query ConsoleItems { viewer { login } }';
const MUTATION =
  'mutation UpdateItemStatus($input: UpdateInput!) { updateProjectV2ItemFieldValue(input: $input) { clientMutationId } }';
const SUCCESS_BODY = JSON.stringify({ data: { viewer: { login: 'octocat' } } });

const cases: ReadonlyArray<{
  operation: 'query' | 'mutation';
  query: string;
  operationName: string;
  status: number;
}> = [
  {
    operation: 'query',
    query: QUERY,
    operationName: 'ConsoleItems',
    status: 500,
  },
  {
    operation: 'query',
    query: QUERY,
    operationName: 'ConsoleItems',
    status: 502,
  },
  {
    operation: 'query',
    query: QUERY,
    operationName: 'ConsoleItems',
    status: 503,
  },
  {
    operation: 'query',
    query: QUERY,
    operationName: 'ConsoleItems',
    status: 504,
  },
  {
    operation: 'mutation',
    query: MUTATION,
    operationName: 'UpdateItemStatus',
    status: 500,
  },
  {
    operation: 'mutation',
    query: MUTATION,
    operationName: 'UpdateItemStatus',
    status: 502,
  },
  {
    operation: 'mutation',
    query: MUTATION,
    operationName: 'UpdateItemStatus',
    status: 503,
  },
  {
    operation: 'mutation',
    query: MUTATION,
    operationName: 'UpdateItemStatus',
    status: 504,
  },
];

// The attempt number is the 1-based number of the attempt that received the
// retried HTTP status.
const retryLogLinesFor = (
  logLines: ReadonlyArray<string>,
  operationName: string,
  status: number,
): string[] =>
  logLines.filter(
    (line) =>
      line.includes(operationName) &&
      new RegExp(`\\b${status}\\b`).test(line) &&
      /\battempt\D{0,3}\d+\b/i.test(line),
  );

describe('githubGraphqlClient retry diagnostics', () => {
  let logSpy: jest.SpyInstance;
  const originalFetch = global.fetch;

  const loggedLines = (): string[] =>
    logSpy.mock.calls.map((args: unknown[]) => String(args[0]));

  beforeEach(() => {
    global.fetch = fetchMock;
    fetchMock.mockReset();
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
    global.fetch = originalFetch;
  });

  it('writes one retry log line naming the operation, the attempt number and the HTTP status for every retried 5xx response, and the request then succeeds', async () => {
    const results: Array<{
      case: string;
      retryLogLines: number;
      succeeded: boolean;
    }> = [];

    for (const testCase of cases) {
      logSpy.mockClear();
      fetchMock.mockReset();
      fetchMock
        .mockResolvedValueOnce(
          new Response('Upstream failure', { status: testCase.status }),
        )
        .mockResolvedValueOnce(
          new Response(SUCCESS_BODY, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );

      const body = await postGithubGraphqlJson<{
        data: { viewer: { login: string } };
      }>({ ghToken: 'test-token', query: testCase.query });

      results.push({
        case: `${testCase.operation} ${testCase.status}`,
        retryLogLines: retryLogLinesFor(
          loggedLines(),
          testCase.operationName,
          testCase.status,
        ).length,
        succeeded: body.data.viewer.login === 'octocat',
      });
    }

    expect(results).toEqual(
      cases.map((testCase) => ({
        case: `${testCase.operation} ${testCase.status}`,
        retryLogLines: 1,
        succeeded: true,
      })),
    );
  }, 30_000);

  it('logs each retried 503 with its attempt number, then rethrows the error once the retry budget is spent', async () => {
    fetchMock.mockImplementation(
      async () => new Response('Service Unavailable', { status: 503 }),
    );

    await expect(
      postGithubGraphqlJson({ ghToken: 'test-token', query: MUTATION }),
    ).rejects.toThrow(/503/);

    const attemptNumbers = retryLogLinesFor(
      loggedLines(),
      'UpdateItemStatus',
      503,
    ).map((line) => /\battempt\D{0,3}(\d+)/i.exec(line)?.[1]);
    expect({
      fetchCalls: fetchMock.mock.calls.length,
      retriedAttemptNumbers: attemptNumbers,
    }).toEqual({
      fetchCalls: GRAPHQL_RETRY_LIMIT + 1,
      retriedAttemptNumbers: Array.from(
        { length: GRAPHQL_RETRY_LIMIT },
        (_unused, index) => String(index + 1),
      ),
    });
  }, 30_000);
});
