const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('ky', () => ({
  HTTPError: jest.requireActual<typeof import('ky')>('ky').HTTPError,
  default: {
    post: mockPost,
    get: mockGet,
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
    extend: jest.fn(),
    create: jest.fn(),
    stop: jest.fn(),
  },
  __esModule: true,
}));

import { HTTPError } from 'ky';
import { runWithoutRateLimitWait } from './issue/githubRateLimitWaitPolicy';
import { GraphqlProjectRepository } from './GraphqlProjectRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { Project } from '../../domain/entities/Project';
import { GitHubRateLimitError } from './issue/githubRateLimitRetry';

const mockJsonResponse = <T>(data: T) => ({
  json: jest.fn().mockResolvedValue(data),
});

const makeFieldsForbiddenError = (
  headers: Record<string, string> = {},
): HTTPError => {
  const normalizedOptions: ConstructorParameters<typeof HTTPError>[2] = {
    method: 'get',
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
    context: {},
  };
  return new HTTPError(
    new Response(null, { status: 403, headers }),
    new Request('https://api.github.com/orgs/example/projectsV2/7/fields'),
    normalizedOptions,
  );
};

const minimalProject: Project = {
  id: 'test-project-id',
  url: 'https://github.com/orgs/X-Mile/projects/7',
  databaseId: 7,
  name: 'X-Mile',
  status: { name: 'Status', fieldId: 'PVTSSF_status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

describe('GraphqlProjectRepository error handling', () => {
  let repository: GraphqlProjectRepository;

  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    repository = new GraphqlProjectRepository(
      new LocalStorageRepository(),
      'dummy-token',
    );
  });

  describe('fetchProjectId', () => {
    it('should throw a descriptive error when response has no data field', async () => {
      mockPost.mockReturnValueOnce(mockJsonResponse({}));

      await expect(repository.fetchProjectId('someOrg', 1)).rejects.toThrow(
        'GitHub GraphQL API returned no data for fetchProjectId: no data field in response',
      );
    });

    it('should throw with error messages when response contains only errors', async () => {
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          errors: [
            { message: 'was submitted too quickly' },
            { message: 'secondary rate limit' },
          ],
        }),
      );

      await expect(repository.fetchProjectId('someOrg', 1)).rejects.toThrow(
        'GitHub GraphQL API returned no data for fetchProjectId: was submitted too quickly; secondary rate limit',
      );
    });

    it('should return project ID when data is present for organization', async () => {
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            organization: {
              projectV2: { id: 'org-project-id', databaseId: 1 },
            },
            user: { projectV2: null },
          },
        }),
      );

      const result = await repository.fetchProjectId('someOrg', 1);
      expect(result).toBe('org-project-id');
    });

    it('should return project ID when data is present for user', async () => {
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          data: {
            organization: { projectV2: null },
            user: { projectV2: { id: 'user-project-id', databaseId: 2 } },
          },
        }),
      );

      const result = await repository.fetchProjectId('someUser', 2);
      expect(result).toBe('user-project-id');
    });
  });

  describe('getProject', () => {
    it('should throw a descriptive error when response has no data field', async () => {
      mockPost.mockReturnValueOnce(mockJsonResponse({}));

      await expect(repository.getProject('project-id')).rejects.toThrow(
        'GitHub GraphQL API returned no data for getProject: no data field in response',
      );
    });

    it('should throw with error messages when response contains only errors', async () => {
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          errors: [{ message: 'abuse detection triggered' }],
        }),
      );

      await expect(repository.getProject('project-id')).rejects.toThrow(
        'GitHub GraphQL API returned no data for getProject: abuse detection triggered',
      );
    });
  });

  describe('listFieldNames', () => {
    const fieldsRestResponse = [
      { id: 1, node_id: 'PVTF_1', name: 'Status' },
      { id: 2, node_id: 'PVTF_2', name: 'Story' },
    ];
    let consoleWarnSpy: jest.SpyInstance;

    beforeEach(() => {
      consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleWarnSpy.mockRestore();
      jest.useRealTimers();
    });

    it('should retry once after a delay when the REST fields endpoint returns 403 and return field names on the retry', async () => {
      jest.useFakeTimers();
      const forbiddenError = Object.assign(new Error('Forbidden'), {
        response: { status: 403 },
      });
      mockGet
        .mockImplementationOnce(() => {
          throw forbiddenError;
        })
        .mockReturnValueOnce({
          json: jest.fn().mockResolvedValue(fieldsRestResponse),
        });

      const promise = repository.listFieldNames(minimalProject);
      await jest.advanceTimersByTimeAsync(3000);
      const names = await promise;

      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(names).toEqual(['Status', 'Story']);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('403'),
      );
    });

    it('retries a transient non-rate-limit 403 after three seconds in a pressed operation', async () => {
      jest.useFakeTimers();
      const forbidden = makeFieldsForbiddenError();
      mockGet
        .mockReturnValueOnce({ json: jest.fn().mockRejectedValue(forbidden) })
        .mockReturnValueOnce(mockJsonResponse(fieldsRestResponse));

      const result = runWithoutRateLimitWait(() =>
        repository.listFieldNames(minimalProject),
      );
      const names = expect(result).resolves.toEqual(['Status', 'Story']);
      await Promise.all([
        names,
        (async () => {
          await jest.advanceTimersByTimeAsync(2999);
          expect(mockGet).toHaveBeenCalledTimes(1);
          await jest.advanceTimersByTimeAsync(1);
          expect(mockGet).toHaveBeenCalledTimes(2);
        })(),
      ]);
    });

    it('rethrows a rate-limit 403 without waiting or retrying in a pressed operation', async () => {
      jest.useFakeTimers();
      const rateLimited = makeFieldsForbiddenError({
        'x-ratelimit-remaining': '0',
      });
      mockGet.mockReturnValue({
        json: jest.fn().mockRejectedValue(rateLimited),
      });

      const result = runWithoutRateLimitWait(() =>
        repository.listFieldNames(minimalProject),
      );
      const rejection = expect(result).rejects.toBe(rateLimited);
      await jest.advanceTimersByTimeAsync(0);
      expect(jest.getTimerCount()).toBe(0);
      await rejection;
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('should rethrow when both the initial call and the retry receive a 403', async () => {
      jest.useFakeTimers();
      const forbiddenError = Object.assign(new Error('Forbidden'), {
        response: { status: 403 },
      });
      mockGet.mockImplementation(() => {
        throw forbiddenError;
      });

      const promise = repository.listFieldNames(minimalProject);
      await Promise.allSettled([jest.advanceTimersByTimeAsync(3000), promise]);

      await expect(promise).rejects.toThrow('Forbidden');
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('403'),
      );
    });
  });

  describe('GraphQL rate-limit classification', () => {
    const rateLimitResponse = (message: string) =>
      mockJsonResponse({ errors: [{ type: 'RATE_LIMIT', message }] });

    const projectWithFields: Project = {
      ...minimalProject,
      story: {
        name: 'Story',
        fieldId: 'story-field',
        databaseId: 1,
        stories: [],
        workflowManagementStory: {
          id: 'workflow',
          name: 'Workflow Management',
        },
      },
      agent: { name: 'Agent', fieldId: 'agent-field', options: [] },
      nextActionHour: { name: 'Hour', fieldId: 'hour-field', options: [] },
    };

    it('classifies every public GraphQL project operation rate-limit response as GitHubRateLimitError', async () => {
      const cases = [
        {
          name: 'fetchProjectId',
          invoke: () => repository.fetchProjectId('someOrg', 1),
        },
        {
          name: 'getProject',
          invoke: () => repository.getProject('project-id'),
        },
        {
          name: 'createField',
          invoke: () =>
            repository.createField(projectWithFields, {
              name: 'Field',
              dataType: 'TEXT',
              options: [],
            }),
        },
        {
          name: 'updateStoryList',
          invoke: () => repository.updateStoryList(projectWithFields, []),
        },
        {
          name: 'updateAgentList',
          invoke: () => repository.updateAgentList(projectWithFields, []),
        },
        {
          name: 'updateNextActionHourList',
          invoke: () =>
            repository.updateNextActionHourList(projectWithFields, []),
        },
        {
          name: 'updateStatusList',
          invoke: () => repository.updateStatusList(projectWithFields, []),
        },
      ];

      for (const testCase of cases) {
        mockPost.mockReturnValueOnce(
          rateLimitResponse(`${testCase.name} limited`),
        );
        await expect(testCase.invoke()).rejects.toBeInstanceOf(
          GitHubRateLimitError,
        );
        expect(mockPost).toHaveBeenCalledTimes(1);
        mockPost.mockClear();
      }
    });

    it('keeps a non-rate-limit project GraphQL error as a plain Error', async () => {
      mockPost.mockReturnValueOnce(
        mockJsonResponse({
          errors: [{ type: 'FORBIDDEN', message: 'denied' }],
        }),
      );

      const error = await repository
        .fetchProjectId('someOrg', 1)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(GitHubRateLimitError);
    });
  });
});
