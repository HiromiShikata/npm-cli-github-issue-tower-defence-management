const mockPost = jest.fn();

jest.mock('ky', () => ({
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
  __esModule: true,
}));

import net from 'node:net';
import {
  GITHUB_GRAPHQL_ENDPOINT,
  GITHUB_GRAPHQL_REQUEST_TIMEOUT_MS,
  GRAPHQL_RETRY_LIMIT,
  GRAPHQL_RETRY_STATUS_CODES,
  GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS,
  GRAPHQL_TRANSIENT_ERROR_PATTERN,
  RATE_LIMIT_SELECTION,
  extractGraphqlCallSite,
  extractGraphqlOperationName,
  fetchGithubGraphql,
  injectRateLimitSelection,
  isMutationOperation,
  isTransientGraphqlResponse,
  logGithubGraphqlCost,
  postGithubGraphqlJson,
} from './githubGraphqlClient';
import { observeGithubRequestConnectionLoss } from './githubRequestConnectionLossObserver';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const expectRecord = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new Error(`Expected an object but got: ${String(value)}`);
  }
  return value;
};

const getMockCallArguments = (
  mock: jest.Mock,
  callIndex: number,
): unknown[] => {
  const call: unknown = mock.mock.calls[callIndex];
  if (!Array.isArray(call)) {
    throw new Error('Expected a recorded mock call');
  }
  return call.map((argument: unknown) => argument);
};

describe('githubGraphqlClient', () => {
  let consoleLogSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
  });

  describe('isMutationOperation', () => {
    it('returns true for a mutation operation', () => {
      expect(isMutationOperation('mutation AddItem { x }')).toBe(true);
      expect(isMutationOperation('\n  mutation { x }')).toBe(true);
    });

    it('returns false for query operations', () => {
      expect(isMutationOperation('query GetItem { x }')).toBe(false);
      expect(isMutationOperation('\n  query($a: Int!) { x }')).toBe(false);
    });
  });

  describe('extractGraphqlOperationName', () => {
    it('extracts the operation name from a named query', () => {
      expect(
        extractGraphqlOperationName('query GetProjectItems($id: ID!) { x }'),
      ).toBe('GetProjectItems');
    });

    it('extracts the operation name from a named mutation', () => {
      expect(
        extractGraphqlOperationName('mutation AddIssueToProject { x }'),
      ).toBe('AddIssueToProject');
    });

    it('returns anonymous for an unnamed query', () => {
      expect(extractGraphqlOperationName('query($a: Int!) { x }')).toBe(
        'anonymous',
      );
    });
  });

  describe('injectRateLimitSelection', () => {
    it('injects the rateLimit selection before the closing brace of a query', () => {
      const injected = injectRateLimitSelection(
        'query GetItem($id: ID!) {\n  node(id: $id) { id }\n}',
      );
      expect(injected).toContain(RATE_LIMIT_SELECTION);
      expect(injected.trimEnd().endsWith('}')).toBe(true);
      const rateLimitIndex = injected.indexOf(RATE_LIMIT_SELECTION);
      const lastBraceIndex = injected.lastIndexOf('}');
      expect(rateLimitIndex).toBeLessThan(lastBraceIndex);
    });

    it('does not modify a mutation', () => {
      const mutation = 'mutation AddItem { addItem { id } }';
      expect(injectRateLimitSelection(mutation)).toBe(mutation);
    });

    it('injects into an anonymous query', () => {
      const injected = injectRateLimitSelection(
        '\n  query($a: Int!) {\n    node { id }\n  }\n',
      );
      expect(injected).toContain(RATE_LIMIT_SELECTION);
    });
  });

  describe('extractGraphqlCallSite', () => {
    it('names the nearest modules outside the graphql client', () => {
      const stack = [
        'Error',
        '    at captureGraphqlCallSite (/app/bin/adapter/repositories/githubGraphqlClient.js:80:20)',
        '    at postGithubGraphqlJson (/app/bin/adapter/repositories/githubGraphqlClient.js:120:22)',
        '    at GraphqlProjectItemRepository.fetchProjectItemByUrl (/app/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:1042:11)',
        '    at ApiV3CheerioRestIssueRepository.getIssueByUrl (/app/bin/adapter/repositories/issue/ApiV3CheerioRestIssueRepository.js:813:11)',
        '    at async ChangeStatusByStoryColorUseCase.run (/app/bin/domain/usecases/ChangeStatusByStoryColorUseCase.js:63:31)',
        '    at async HandleScheduledEventUseCase.runSlowSweepUseCases (/app/bin/domain/usecases/HandleScheduledEventUseCase.js:552:5)',
      ].join('\n');

      expect(extractGraphqlCallSite(stack)).toBe(
        'GraphqlProjectItemRepository<-ApiV3CheerioRestIssueRepository<-ChangeStatusByStoryColorUseCase',
      );
    });

    it('collapses the retry and fallback wrappers into their own module so the owning repository and use case are named', () => {
      const stack = [
        'Error',
        '    at postGithubGraphqlJson (/app/bin/adapter/repositories/githubGraphqlClient.js:120:22)',
        '    at callWithRateLimitRetry (/app/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:255:15)',
        '    at callGraphql (/app/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:280:12)',
        '    at callGraphqlWithHalvingFallback (/app/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:310:12)',
        '    at GraphqlProjectItemRepository.fetchProjectItems (/app/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:410:11)',
        '    at async StartPreparationUseCase.run (/app/bin/domain/usecases/StartPreparationUseCase.js:456:11)',
      ].join('\n');

      expect(extractGraphqlCallSite(stack)).toBe(
        'GraphqlProjectItemRepository<-StartPreparationUseCase',
      );
    });

    it('names the same call site whether or not the engine qualifies a nested helper with its class name', () => {
      const frames = (nestedHelperFrameName: string): string =>
        [
          'Error',
          '    at postGithubGraphqlJson (/app/bin/adapter/repositories/githubGraphqlClient.js:120:22)',
          `    at ${nestedHelperFrameName} (/app/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:310:12)`,
          '    at GraphqlProjectItemRepository.fetchProjectItems (/app/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:410:11)',
          '    at async StartPreparationUseCase.run (/app/bin/domain/usecases/StartPreparationUseCase.js:456:11)',
        ].join('\n');

      expect(
        extractGraphqlCallSite(frames('callGraphqlWithHalvingFallback')),
      ).toBe('GraphqlProjectItemRepository<-StartPreparationUseCase');
      expect(
        extractGraphqlCallSite(
          frames('GraphqlProjectItemRepository.callGraphqlWithHalvingFallback'),
        ),
      ).toBe('GraphqlProjectItemRepository<-StartPreparationUseCase');
    });

    it('names the module of a frame that carries a file location instead of a function name', () => {
      const stack = [
        'Error',
        '    at postGithubGraphqlJson (/app/bin/adapter/repositories/githubGraphqlClient.js:120:22)',
        '    at /app/bin/domain/usecases/AnonymousCaller.js:12:9',
        '    at StartPreparationUseCase.run (/app/bin/domain/usecases/StartPreparationUseCase.js:456:11)',
      ].join('\n');

      expect(extractGraphqlCallSite(stack)).toBe(
        'AnonymousCaller<-StartPreparationUseCase',
      );
    });

    it('skips test runner and node internal frames so the caller of a test run is still named', () => {
      const stack = [
        'Error',
        '    at postGithubGraphqlJson (/app/src/adapter/repositories/githubGraphqlClient.ts:139:42)',
        '    at GraphqlProjectItemRepository.fetchProjectItems (/app/src/adapter/repositories/issue/GraphqlProjectItemRepository.ts:566:26)',
        '    at Object.<anonymous> (/app/src/adapter/repositories/issue/GraphqlProjectItemRepository.test.ts:288:26)',
        '    at Promise.finally.completed (/app/node_modules/jest-circus/build/jestAdapterInit.js:1561:28)',
        '    at new Promise (<anonymous>)',
        '    at processTicksAndRejections (node:internal/process/task_queues:104:5)',
      ].join('\n');

      expect(extractGraphqlCallSite(stack)).toBe(
        'GraphqlProjectItemRepository',
      );
    });

    it('names the caller when the package runs from inside node_modules, as the published build does', () => {
      const packageRoot =
        '/home/user/.local/share/tdpm/current/node_modules/github-issue-tower-defence-management';
      const stack = [
        'Error',
        `    at captureGraphqlCallSite (${packageRoot}/bin/adapter/repositories/githubGraphqlClient.js:80:20)`,
        `    at postGithubGraphqlJson (${packageRoot}/bin/adapter/repositories/githubGraphqlClient.js:120:22)`,
        `    at GraphqlProjectItemRepository.fetchProjectItems (${packageRoot}/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:410:11)`,
        `    at async StartPreparationUseCase.run (${packageRoot}/bin/domain/usecases/StartPreparationUseCase.js:456:11)`,
      ].join('\n');

      expect(
        extractGraphqlCallSite(
          stack,
          `${packageRoot}/bin/adapter/repositories/githubGraphqlClient.js`,
        ),
      ).toBe('GraphqlProjectItemRepository<-StartPreparationUseCase');
    });

    it('names the caller when the published package sits under a scoped directory', () => {
      const packageRoot = '/srv/app/node_modules/@hiromishikata/tdpm';
      const stack = [
        'Error',
        `    at postGithubGraphqlJson (${packageRoot}/bin/adapter/repositories/githubGraphqlClient.js:120:22)`,
        `    at GraphqlProjectItemRepository.fetchProjectItems (${packageRoot}/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:410:11)`,
      ].join('\n');

      expect(
        extractGraphqlCallSite(
          stack,
          `${packageRoot}/bin/adapter/repositories/githubGraphqlClient.js`,
        ),
      ).toBe('GraphqlProjectItemRepository');
    });

    it('skips a dependency nested inside the installed package so no third party module is named', () => {
      const packageRoot =
        '/home/user/.local/share/tdpm/current/node_modules/github-issue-tower-defence-management';
      const stack = [
        'Error',
        `    at postGithubGraphqlJson (${packageRoot}/bin/adapter/repositories/githubGraphqlClient.js:120:22)`,
        `    at Object.ky (${packageRoot}/node_modules/ky/distribution/index.js:44:9)`,
        `    at GraphqlProjectItemRepository.fetchProjectItems (${packageRoot}/bin/adapter/repositories/issue/GraphqlProjectItemRepository.js:410:11)`,
      ].join('\n');

      expect(
        extractGraphqlCallSite(
          stack,
          `${packageRoot}/bin/adapter/repositories/githubGraphqlClient.js`,
        ),
      ).toBe('GraphqlProjectItemRepository');
    });

    it('returns unknown when no stack is available', () => {
      expect(extractGraphqlCallSite(undefined)).toBe('unknown');
    });

    it('returns unknown when every frame is inside the graphql client', () => {
      const stack = [
        'Error',
        '    at postGithubGraphqlJson (/app/bin/adapter/repositories/githubGraphqlClient.js:120:22)',
      ].join('\n');

      expect(extractGraphqlCallSite(stack)).toBe('unknown');
    });
  });

  describe('logGithubGraphqlCost', () => {
    it('logs one line with query name, cost and remaining', () => {
      logGithubGraphqlCost({
        query: 'query GetProjectItems { x }',
        responseBody: { data: { rateLimit: { cost: 3, remaining: 4200 } } },
        callSite: 'GraphqlProjectItemRepository<-StartPreparationUseCase',
        now: () => new Date('2026-08-14T09:00:00.000Z'),
      });
      expect(consoleLogSpy).toHaveBeenCalledTimes(1);
      expect(consoleLogSpy).toHaveBeenCalledWith(
        '2026-08-14T09:00:00.000Z githubGraphqlClient: query=GetProjectItems cost=3 remaining=4200 caller=GraphqlProjectItemRepository<-StartPreparationUseCase',
      );
    });

    it('opens the line with the time the cost was charged, so a point maps to a rate-limit window', () => {
      logGithubGraphqlCost({
        query: 'query GetProjectItems { x }',
        responseBody: { data: { rateLimit: { cost: 4, remaining: 4200 } } },
        callSite: 'GraphqlProjectItemRepository<-StartPreparationUseCase',
        now: () => new Date('2026-08-14T23:45:12.345Z'),
      });
      expect(consoleLogSpy).toHaveBeenCalledWith(
        '2026-08-14T23:45:12.345Z githubGraphqlClient: query=GetProjectItems cost=4 remaining=4200 caller=GraphqlProjectItemRepository<-StartPreparationUseCase',
      );
    });

    it('does not log when rateLimit is absent', () => {
      logGithubGraphqlCost({
        query: 'query GetProjectItems { x }',
        responseBody: { data: { node: null } },
      });
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });

    it('does not log when the body is not an object', () => {
      logGithubGraphqlCost({
        query: 'query GetProjectItems { x }',
        responseBody: undefined,
      });
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });

    it('does not propagate an EPIPE error when the output pipe is broken', () => {
      const epipeError = Object.assign(new Error('write EPIPE'), {
        code: 'EPIPE',
      });
      consoleLogSpy.mockImplementation(() => {
        throw epipeError;
      });
      expect(() =>
        logGithubGraphqlCost({
          query: 'query GetProjectItems { x }',
          responseBody: { data: { rateLimit: { cost: 3, remaining: 4200 } } },
        }),
      ).not.toThrow();
    });

    it('re-throws errors that are not EPIPE', () => {
      const otherError = new Error('disk full');
      consoleLogSpy.mockImplementation(() => {
        throw otherError;
      });
      expect(() =>
        logGithubGraphqlCost({
          query: 'query GetProjectItems { x }',
          responseBody: { data: { rateLimit: { cost: 3, remaining: 4200 } } },
        }),
      ).toThrow(otherError);
    });
  });

  describe('isTransientGraphqlResponse', () => {
    it('returns true for the exact GitHub "Something went wrong" message observed in production', () => {
      expect(
        isTransientGraphqlResponse({
          errors: [
            {
              message:
                'Something went wrong while executing your query on 2026-09-08T23:27:21Z. Please include `C23E:3E293E:46B7C4:E24689:6AA099D3` when reporting this issue.',
            },
          ],
        }),
      ).toBe(true);
    });

    it('matches case-insensitively via GRAPHQL_TRANSIENT_ERROR_PATTERN', () => {
      expect(GRAPHQL_TRANSIENT_ERROR_PATTERN.test('something went wrong')).toBe(
        true,
      );
      expect(GRAPHQL_TRANSIENT_ERROR_PATTERN.test('SOMETHING WENT WRONG')).toBe(
        true,
      );
    });

    it('returns false for non-transient GraphQL errors', () => {
      expect(
        isTransientGraphqlResponse({
          errors: [{ message: 'Field does not exist on type' }],
        }),
      ).toBe(false);
    });

    it('returns false when errors is absent', () => {
      expect(isTransientGraphqlResponse({ data: { node: null } })).toBe(false);
    });

    it('returns false for non-object input', () => {
      expect(isTransientGraphqlResponse(null)).toBe(false);
      expect(isTransientGraphqlResponse('error')).toBe(false);
    });
  });

  describe('postGithubGraphqlJson', () => {
    it('passes the connection-loss fetch wrapper to every GraphQL attempt', async () => {
      const attemptFetch = jest.fn().mockResolvedValue(new Response(null));
      mockPost.mockImplementation(
        (_url: string, options: { fetch?: typeof fetch }) => {
          expect(options.fetch).toEqual(expect.any(Function));
          return {
            json: jest.fn().mockResolvedValue({ data: { node: { id: 'x' } } }),
          };
        },
      );
      const originalFetch = global.fetch;
      global.fetch = attemptFetch;
      try {
        await observeGithubRequestConnectionLoss(jest.fn(), async () =>
          postGithubGraphqlJson({
            ghToken: 'token-a',
            query: 'query GetItem { node { id } }',
          }),
        );
      } finally {
        global.fetch = originalFetch;
      }
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('sends the query with the injected rateLimit selection and logs the cost', async () => {
      mockPost.mockReturnValue({
        json: jest.fn().mockResolvedValue({
          data: {
            node: { id: 'x' },
            rateLimit: { cost: 1, remaining: 4999 },
          },
        }),
      });
      const response = await postGithubGraphqlJson<{
        data: { node: { id: string } };
      }>({
        ghToken: 'token-a',
        query: 'query GetItem($id: ID!) { node(id: $id) { id } }',
        variables: { id: 'x' },
      });
      expect(response.data.node.id).toBe('x');
      expect(mockPost).toHaveBeenCalledTimes(1);
      const call = getMockCallArguments(mockPost, 0);
      expect(call[0]).toBe(GITHUB_GRAPHQL_ENDPOINT);
      const options = expectRecord(call[1]);
      const json = expectRecord(options.json);
      const headers = expectRecord(options.headers);
      expect(json.query).toContain(RATE_LIMIT_SELECTION);
      expect(json.variables).toEqual({ id: 'x' });
      expect(headers.Authorization).toBe('Bearer token-a');
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z githubGraphqlClient: query=GetItem cost=1 remaining=4999 caller=\S+$/,
        ),
      );
    });

    it('sends a mutation unchanged (rate limit selection not injected) and logs pre-execution mutation name', async () => {
      mockPost.mockReturnValue({
        json: jest.fn().mockResolvedValue({
          data: { addItem: { id: 'x' } },
        }),
      });
      const mutation = 'mutation AddItem { addItem { id } }';
      await postGithubGraphqlJson({
        ghToken: 'token-a',
        query: mutation,
      });
      const call = getMockCallArguments(mockPost, 0);
      const options = expectRecord(call[1]);
      const json = expectRecord(options.json);
      expect(json.query).toBe(mutation);
      expect(consoleLogSpy).toHaveBeenCalledTimes(1);
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z githubGraphqlClient: mutation=AddItem caller=\S+$/,
        ),
      );
    });

    it('logs mutation name before execution', async () => {
      const executionOrder: string[] = [];
      consoleLogSpy.mockImplementation((msg: string) => {
        executionOrder.push(`log:${msg}`);
      });
      mockPost.mockImplementation(() => {
        executionOrder.push('post');
        return {
          json: jest.fn().mockResolvedValue({
            data: { updateItem: { id: 'y' } },
          }),
        };
      });
      await postGithubGraphqlJson({
        ghToken: 'token-b',
        query: 'mutation UpdateItem($id: ID!) { updateItem(id: $id) { id } }',
        variables: { id: 'y' },
      });
      expect(executionOrder[0]).toMatch(/mutation=UpdateItem/);
      expect(executionOrder[1]).toBe('post');
    });

    it('passes GITHUB_GRAPHQL_REQUEST_TIMEOUT_MS as the ky timeout so slow GitHub responses do not trigger the 10-second ky default', async () => {
      mockPost.mockReturnValue({
        json: jest.fn().mockResolvedValue({
          data: { node: { id: 'x' }, rateLimit: { cost: 1, remaining: 4999 } },
        }),
      });
      await postGithubGraphqlJson({
        ghToken: 'token-a',
        query: 'query GetItem($id: ID!) { node(id: $id) { id } }',
      });
      const call = getMockCallArguments(mockPost, 0);
      const options = expectRecord(call[1]);
      expect(options.timeout).toBe(GITHUB_GRAPHQL_REQUEST_TIMEOUT_MS);
    });

    it('retries when GitHub returns a transient "Something went wrong" error and succeeds on the second attempt', async () => {
      const transientMsg =
        'Something went wrong while executing your query on 2026-09-08T23:27:21Z. Please include `C23E:3E293E:46B7C4:E24689:6AA099D3` when reporting this issue.';
      const successBody = {
        data: { updateProjectV2ItemFieldValue: { clientMutationId: null } },
      };
      mockPost
        .mockReturnValueOnce({
          json: jest
            .fn()
            .mockResolvedValue({ errors: [{ message: transientMsg }] }),
        })
        .mockReturnValue({ json: jest.fn().mockResolvedValue(successBody) });
      const sleepMock = jest.fn().mockResolvedValue(undefined);
      const result = await postGithubGraphqlJson(
        {
          ghToken: 'token-a',
          query:
            'mutation UpdateField { updateProjectV2ItemFieldValue(input: {}) { clientMutationId } }',
        },
        sleepMock,
      );
      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(sleepMock).toHaveBeenCalledTimes(1);
      expect(sleepMock).toHaveBeenCalledWith(
        GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS,
      );
      expect(result).toEqual(successBody);
    });

    it('returns the transient error response after exhausting all retries', async () => {
      const transientMsg = 'Something went wrong while executing your query.';
      const transientBody = { errors: [{ message: transientMsg }] };
      mockPost.mockReturnValue({
        json: jest.fn().mockResolvedValue(transientBody),
      });
      const sleepMock = jest.fn().mockResolvedValue(undefined);
      const result = await postGithubGraphqlJson(
        { ghToken: 'token-a', query: 'mutation Foo { bar { id } }' },
        sleepMock,
      );
      expect(mockPost).toHaveBeenCalledTimes(GRAPHQL_RETRY_LIMIT + 1);
      expect(sleepMock).toHaveBeenCalledTimes(GRAPHQL_RETRY_LIMIT);
      expect(result).toEqual(transientBody);
    });

    it('does not retry on non-transient GraphQL errors', async () => {
      const errorBody = {
        errors: [{ message: 'Field does not exist on type' }],
      };
      mockPost.mockReturnValue({
        json: jest.fn().mockResolvedValue(errorBody),
      });
      const sleepMock = jest.fn().mockResolvedValue(undefined);
      const result = await postGithubGraphqlJson(
        { ghToken: 'token-a', query: 'mutation Foo { bar { id } }' },
        sleepMock,
      );
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(sleepMock).not.toHaveBeenCalled();
      expect(result).toEqual(errorBody);
    });

    it('does not retry queries that contain a transient error because queries use their own halving-fallback retry', async () => {
      const transientBody = {
        errors: [
          { message: 'Something went wrong while executing your query.' },
        ],
      };
      mockPost.mockReturnValue({
        json: jest.fn().mockResolvedValue(transientBody),
      });
      const sleepMock = jest.fn().mockResolvedValue(undefined);
      const result = await postGithubGraphqlJson(
        {
          ghToken: 'token-a',
          query: 'query GetProjectItems($id: ID!) { node(id: $id) { id } }',
        },
        sleepMock,
      );
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(sleepMock).not.toHaveBeenCalled();
      expect(result).toEqual(transientBody);
    });

    it('configures retry for POST requests on transient 5xx errors so a 504 is retried automatically', async () => {
      mockPost.mockReturnValue({
        json: jest.fn().mockResolvedValue({
          data: { node: { id: 'x' }, rateLimit: { cost: 1, remaining: 4999 } },
        }),
      });
      await postGithubGraphqlJson({
        ghToken: 'token-a',
        query: 'query GetItem($id: ID!) { node(id: $id) { id } }',
      });
      const call = getMockCallArguments(mockPost, 0);
      const options = expectRecord(call[1]);
      const retry = expectRecord(options.retry);
      expect(retry.limit).toBe(GRAPHQL_RETRY_LIMIT);
      const methods = retry.methods;
      if (!Array.isArray(methods)) {
        throw new Error('Expected retry.methods to be an array');
      }
      expect(methods).toContain('post');
      const statusCodes = retry.statusCodes;
      if (!Array.isArray(statusCodes)) {
        throw new Error('Expected retry.statusCodes to be an array');
      }
      expect(statusCodes).toContain(504);
      expect(statusCodes).toContain(GRAPHQL_RETRY_STATUS_CODES[0]);
    });

    it('retries a clear-field mutation that keeps failing to parse as JSON, and throws the diagnostic Error once the retry budget is exhausted', async () => {
      const syntaxError = new SyntaxError('Unexpected end of JSON input');
      mockPost.mockReturnValue({
        json: jest.fn().mockRejectedValue(syntaxError),
      });
      const sleepMock = jest.fn().mockResolvedValue(undefined);
      const thrown = await postGithubGraphqlJson(
        {
          ghToken: 'token-a',
          query:
            'mutation ClearField { clearProjectV2ItemFieldValue(input: {}) { clientMutationId } }',
        },
        sleepMock,
      ).catch((e: unknown) => e);
      expect(thrown).toBeInstanceOf(Error);
      if (!(thrown instanceof Error))
        throw new Error('Expected Error instance');
      expect(thrown.message).toBe(
        'GitHub GraphQL API returned a non-JSON response: Unexpected end of JSON input',
      );
      expect(thrown.cause).toBe(syntaxError);
      expect(mockPost).toHaveBeenCalledTimes(GRAPHQL_RETRY_LIMIT + 1);
      expect(sleepMock).toHaveBeenCalledTimes(GRAPHQL_RETRY_LIMIT);
    });

    it('rethrows non-SyntaxError rejections from ky without wrapping', async () => {
      const networkError = new TypeError('Failed to fetch');
      mockPost.mockReturnValue({
        json: jest.fn().mockRejectedValue(networkError),
      });
      await expect(
        postGithubGraphqlJson({
          ghToken: 'token-a',
          query:
            'mutation ClearField { clearProjectV2ItemFieldValue(input: {}) { clientMutationId } }',
        }),
      ).rejects.toBe(networkError);
    });

    describe('retrying a response that fails to parse as JSON, based on whether the operation is safe to repeat', () => {
      const PARSE_FAILURE_MESSAGE = 'Unexpected end of JSON input';
      const EXPECTED_PARSE_FAILURE_ERROR_MESSAGE = `GitHub GraphQL API returned a non-JSON response: ${PARSE_FAILURE_MESSAGE}`;
      const NETWORK_ERROR = new TypeError('socket hang up');

      const READ_ONLY_QUERY = 'query GetProject { node(id: "x") { id } }';
      const SET_FIELD_MUTATION =
        'mutation UpdateProjectV2ItemFieldValue { updateProjectV2ItemFieldValue(input: {}) { clientMutationId } }';
      const CLEAR_FIELD_MUTATION =
        'mutation ClearProjectV2ItemFieldValue { clearProjectV2ItemFieldValue(input: {}) { clientMutationId } }';
      const REPLACE_OPTIONS_MUTATION =
        'mutation UpdateProjectV2Field { updateProjectV2Field(input: {}) { clientMutationId } }';
      const ADD_ITEM_MUTATION =
        'mutation AddIssueToProject { addProjectV2ItemById(input: {}) { item { id } } }';
      const CREATE_FIELD_MUTATION =
        'mutation CreateProjectV2Field { createProjectV2Field(input: {}) { projectV2Field { id } } }';
      const DELETE_ITEM_MUTATION =
        'mutation RemoveProjectV2Item { deleteProjectV2Item(input: {}) { deletedItemId } }';

      const OPTIONS_ALL_WITH_ID = [
        { id: 'OPT_A', name: 'a', color: 'RED', description: '' },
        { id: 'OPT_B', name: 'b', color: 'BLUE', description: '' },
      ];
      const OPTIONS_ONE_MISSING_ID = [
        { id: 'OPT_A', name: 'a', color: 'RED', description: '' },
        { name: 'new', color: 'GREEN', description: '' },
      ];

      const TRANSIENT_ERROR_BODY = {
        errors: [
          { message: 'Something went wrong while executing your query.' },
        ],
      };

      type ResponseSpec =
        | { kind: 'parseFailure' }
        | { kind: 'networkError' }
        | { kind: 'json'; body: unknown };

      const buildKyPostReturn = (spec: ResponseSpec): { json: jest.Mock } => {
        if (spec.kind === 'parseFailure') {
          return {
            json: jest
              .fn()
              .mockRejectedValue(new SyntaxError(PARSE_FAILURE_MESSAGE)),
          };
        }
        if (spec.kind === 'networkError') {
          return { json: jest.fn().mockRejectedValue(NETWORK_ERROR) };
        }
        return { json: jest.fn().mockResolvedValue(spec.body) };
      };

      type RetryCase = {
        name: string;
        query: string;
        variables?: Record<string, unknown>;
        responses: ResponseSpec[];
        expectedCallCount: number;
        expectedSleepCount: number;
        outcome:
          | { type: 'returns'; expectedResult: unknown }
          | { type: 'throwsParseFailure' }
          | { type: 'throwsSameError' };
      };

      const cases: RetryCase[] = [
        {
          name: 'case 1: a read-only query retries once and returns the 2nd attempt result',
          query: READ_ONLY_QUERY,
          responses: [
            { kind: 'parseFailure' },
            { kind: 'json', body: { data: { node: { id: 'retried' } } } },
          ],
          expectedCallCount: 2,
          expectedSleepCount: 1,
          outcome: {
            type: 'returns',
            expectedResult: { data: { node: { id: 'retried' } } },
          },
        },
        {
          name: 'case 2: a set-field-value mutation retries once and returns the 2nd attempt result',
          query: SET_FIELD_MUTATION,
          responses: [
            { kind: 'parseFailure' },
            {
              kind: 'json',
              body: {
                data: {
                  updateProjectV2ItemFieldValue: { clientMutationId: null },
                },
              },
            },
          ],
          expectedCallCount: 2,
          expectedSleepCount: 1,
          outcome: {
            type: 'returns',
            expectedResult: {
              data: {
                updateProjectV2ItemFieldValue: { clientMutationId: null },
              },
            },
          },
        },
        {
          name: 'case 3: a clear-field mutation retries once and returns the 2nd attempt result',
          query: CLEAR_FIELD_MUTATION,
          responses: [
            { kind: 'parseFailure' },
            {
              kind: 'json',
              body: {
                data: {
                  clearProjectV2ItemFieldValue: { clientMutationId: null },
                },
              },
            },
          ],
          expectedCallCount: 2,
          expectedSleepCount: 1,
          outcome: {
            type: 'returns',
            expectedResult: {
              data: {
                clearProjectV2ItemFieldValue: { clientMutationId: null },
              },
            },
          },
        },
        {
          name: 'case 4: a replace-full-option-set mutation retries when every option already has an id',
          query: REPLACE_OPTIONS_MUTATION,
          variables: { options: OPTIONS_ALL_WITH_ID },
          responses: [
            { kind: 'parseFailure' },
            {
              kind: 'json',
              body: {
                data: { updateProjectV2Field: { clientMutationId: null } },
              },
            },
          ],
          expectedCallCount: 2,
          expectedSleepCount: 1,
          outcome: {
            type: 'returns',
            expectedResult: {
              data: { updateProjectV2Field: { clientMutationId: null } },
            },
          },
        },
        {
          name: 'case 5: a replace-full-option-set mutation with one option missing an id throws immediately without retry',
          query: REPLACE_OPTIONS_MUTATION,
          variables: { options: OPTIONS_ONE_MISSING_ID },
          responses: [{ kind: 'parseFailure' }],
          expectedCallCount: 1,
          expectedSleepCount: 0,
          outcome: { type: 'throwsParseFailure' },
        },
        {
          name: 'case 6: an add-item-to-project mutation throws immediately without retry',
          query: ADD_ITEM_MUTATION,
          responses: [{ kind: 'parseFailure' }],
          expectedCallCount: 1,
          expectedSleepCount: 0,
          outcome: { type: 'throwsParseFailure' },
        },
        {
          name: 'case 7: a create-field mutation throws immediately without retry',
          query: CREATE_FIELD_MUTATION,
          responses: [{ kind: 'parseFailure' }],
          expectedCallCount: 1,
          expectedSleepCount: 0,
          outcome: { type: 'throwsParseFailure' },
        },
        {
          name: 'case 8: a delete-item mutation throws immediately without retry',
          query: DELETE_ITEM_MUTATION,
          responses: [{ kind: 'parseFailure' }],
          expectedCallCount: 1,
          expectedSleepCount: 0,
          outcome: { type: 'throwsParseFailure' },
        },
        {
          name: 'case 9: throws once the retry budget is exhausted while every attempt fails to parse',
          query: READ_ONLY_QUERY,
          responses: [
            { kind: 'parseFailure' },
            { kind: 'parseFailure' },
            { kind: 'parseFailure' },
          ],
          expectedCallCount: GRAPHQL_RETRY_LIMIT + 1,
          expectedSleepCount: GRAPHQL_RETRY_LIMIT,
          outcome: { type: 'throwsParseFailure' },
        },
        {
          name: 'case 10: a non-parse error on a retry-eligible mutation is rethrown immediately without retrying',
          query: SET_FIELD_MUTATION,
          responses: [{ kind: 'networkError' }],
          expectedCallCount: 1,
          expectedSleepCount: 0,
          outcome: { type: 'throwsSameError' },
        },
        {
          name: 'case 11: a mutation with a transient "something went wrong" message still retries and returns the 2nd attempt result (unchanged)',
          query: SET_FIELD_MUTATION,
          responses: [
            { kind: 'json', body: TRANSIENT_ERROR_BODY },
            {
              kind: 'json',
              body: {
                data: {
                  updateProjectV2ItemFieldValue: { clientMutationId: null },
                },
              },
            },
          ],
          expectedCallCount: 2,
          expectedSleepCount: 1,
          outcome: {
            type: 'returns',
            expectedResult: {
              data: {
                updateProjectV2ItemFieldValue: { clientMutationId: null },
              },
            },
          },
        },
        {
          name: 'case 12: a read-only query with a transient "something went wrong" message is returned as-is without retrying (unchanged)',
          query: READ_ONLY_QUERY,
          responses: [{ kind: 'json', body: TRANSIENT_ERROR_BODY }],
          expectedCallCount: 1,
          expectedSleepCount: 0,
          outcome: { type: 'returns', expectedResult: TRANSIENT_ERROR_BODY },
        },
      ];

      it.each(cases)('$name', async (testCase) => {
        mockPost.mockReset();
        testCase.responses.forEach((spec) => {
          mockPost.mockReturnValueOnce(buildKyPostReturn(spec));
        });
        const sleepMock = jest.fn().mockResolvedValue(undefined);

        if (testCase.outcome.type === 'returns') {
          const result = await postGithubGraphqlJson(
            {
              ghToken: 'token-a',
              query: testCase.query,
              variables: testCase.variables,
            },
            sleepMock,
          );
          expect(result).toEqual(testCase.outcome.expectedResult);
        } else if (testCase.outcome.type === 'throwsParseFailure') {
          const thrown = await postGithubGraphqlJson(
            {
              ghToken: 'token-a',
              query: testCase.query,
              variables: testCase.variables,
            },
            sleepMock,
          ).catch((e: unknown) => e);
          expect(thrown).toBeInstanceOf(Error);
          if (!(thrown instanceof Error))
            throw new Error('Expected Error instance');
          expect(thrown.message).toBe(EXPECTED_PARSE_FAILURE_ERROR_MESSAGE);
          const cause = thrown.cause;
          expect(cause).toBeInstanceOf(SyntaxError);
          if (!(cause instanceof SyntaxError))
            throw new Error('Expected SyntaxError cause');
          expect(cause.message).toBe(PARSE_FAILURE_MESSAGE);
        } else {
          const thrown = await postGithubGraphqlJson(
            {
              ghToken: 'token-a',
              query: testCase.query,
              variables: testCase.variables,
            },
            sleepMock,
          ).catch((e: unknown) => e);
          expect(thrown).toBe(NETWORK_ERROR);
        }

        expect(mockPost).toHaveBeenCalledTimes(testCase.expectedCallCount);
        expect(sleepMock).toHaveBeenCalledTimes(testCase.expectedSleepCount);
        for (let i = 0; i < testCase.expectedSleepCount; i++) {
          expect(sleepMock).toHaveBeenNthCalledWith(
            i + 1,
            GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS,
          );
        }
      });
    });
  });

  describe('fetchGithubGraphql', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('sends the query with the injected rateLimit selection and logs the cost', async () => {
      const responseBody = {
        data: {
          repository: { issue: null },
          rateLimit: { cost: 2, remaining: 4321 },
        },
      };
      const fetchMock = jest
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify(responseBody), { status: 200 }),
        );
      global.fetch = fetchMock;
      const response = await fetchGithubGraphql({
        ghToken: 'token-b',
        query: 'query PullRequestStatus($a: Int!) { x }',
        variables: { a: 1 },
      });
      expect(response.ok).toBe(true);
      await expect(response.json()).resolves.toEqual(responseBody);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = getMockCallArguments(fetchMock, 0);
      expect(call[0]).toBe(GITHUB_GRAPHQL_ENDPOINT);
      const init = expectRecord(call[1]);
      const headers = expectRecord(init.headers);
      expect(init.method).toBe('POST');
      expect(headers.Authorization).toBe('Bearer token-b');
      if (typeof init.body !== 'string') {
        throw new Error('Expected the request body to be a string');
      }
      const sentBody = expectRecord(JSON.parse(init.body));
      expect(sentBody.query).toContain(RATE_LIMIT_SELECTION);
      expect(sentBody.variables).toEqual({ a: 1 });
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z githubGraphqlClient: query=PullRequestStatus cost=2 remaining=4321 caller=\S+$/,
        ),
      );
    });

    it('returns the response without logging when the request failed', async () => {
      const fetchMock = jest
        .fn()
        .mockResolvedValue(new Response('rate limited', { status: 403 }));
      global.fetch = fetchMock;
      const response = await fetchGithubGraphql({
        ghToken: 'token-b',
        query: 'query PullRequestStatus($a: Int!) { x }',
      });
      expect(response.status).toBe(403);
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });

    it('has a default request timeout bound of 120 seconds', () => {
      expect(GITHUB_GRAPHQL_REQUEST_TIMEOUT_MS).toBe(120_000);
    });

    it('passes an abort signal to fetch by default', async () => {
      const fetchMock = jest
        .fn()
        .mockResolvedValue(new Response('{}', { status: 200 }));
      global.fetch = fetchMock;
      await fetchGithubGraphql({
        ghToken: 'token-b',
        query: 'query PullRequestStatus($a: Int!) { x }',
      });
      const call = getMockCallArguments(fetchMock, 0);
      const init = expectRecord(call[1]);
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it('rejects with a TimeoutError within the bound when the server never responds', async () => {
      const realFetch = originalFetch;
      const openSockets = new Set<net.Socket>();
      const server = net.createServer((socket) => {
        openSockets.add(socket);
        socket.on('close', () => openSockets.delete(socket));
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Expected the server to listen on a TCP port');
      }
      const localEndpoint = `http://127.0.0.1:${address.port}/`;
      global.fetch = (_input: RequestInfo | URL, init?: RequestInit) =>
        realFetch(localEndpoint, init);
      try {
        const startedAt = Date.now();
        await expect(
          fetchGithubGraphql({
            ghToken: 'token-b',
            query: 'query PullRequestStatus($a: Int!) { x }',
            timeoutMs: 300,
          }),
        ).rejects.toMatchObject({ name: 'TimeoutError' });
        expect(Date.now() - startedAt).toBeLessThan(4000);
      } finally {
        for (const socket of openSockets) {
          socket.destroy();
        }
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
