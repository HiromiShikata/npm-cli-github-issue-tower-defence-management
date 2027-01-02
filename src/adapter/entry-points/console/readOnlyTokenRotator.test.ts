import { HTTPError } from 'ky';
import { mock } from 'jest-mock-extended';
import type { MockProxy } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { IssueSummary } from '../../../domain/entities/IssueSummary';
import type { IssueUpdate } from '../../../domain/entities/IssueUpdate';
import type { Project } from '../../../domain/entities/Project';
import type { StoryObjectMap } from '../../../domain/entities/StoryObjectMap';
import type {
  IssueComment,
  IssueRepository,
  OpenPullRequestCiStatus,
  RelatedPullRequest,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubConfirmedNotFoundError } from '../../../domain/usecases/ClearDependedIssueURLUseCase';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { GraphqlRateLimitError } from '../../repositories/issue/throwIfGraphqlRateLimitError';
import {
  buildReadIssueRepositoryResolver,
  createReadOnlyTokenRotatingIssueRepository,
} from './readOnlyTokenRotator';
import type { ReprovisionableReadRepositories } from './readOnlyTokenRotator';

const buildKyHttpError = (status: number): HTTPError => {
  const response = new Response(null, { status });
  const request = new Request('https://api.github.com/repos/o/r/issues/1');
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
    onDownloadProgress: undefined,
    onUploadProgress: undefined,
    context: {},
  };
  return new HTTPError(response, request, normalizedOptions);
};

type SettledRead<T> =
  { status: 'resolved'; value: T } | { status: 'rejected'; reason: unknown };

const settleRead = async <T>(read: Promise<T>): Promise<SettledRead<T>> => {
  try {
    return { status: 'resolved', value: await read };
  } catch (reason) {
    return { status: 'rejected', reason };
  }
};

type ObservedOwnTokenRead = {
  name: string;
  status: SettledRead<unknown>['status'];
  returnsOwnTokenResult: boolean;
  ownTokenCalls: unknown[][];
};

const forbiddenGraphqlErrors = [
  {
    type: 'FORBIDDEN',
    path: ['node'],
    locations: [{ line: 1, column: 3 }],
    message: 'Resource not accessible by integration',
  },
];

const notFoundGraphqlErrors = [
  {
    type: 'NOT_FOUND',
    path: ['user', 'projectV2'],
    locations: [{ line: 1, column: 10 }],
    message: 'Could not resolve to a ProjectV2 with the number 48.',
  },
];

const buildGraphqlErrorsError = (graphqlErrors: unknown[]): Error =>
  new Error('GitHub GraphQL errors: ' + JSON.stringify(graphqlErrors));

type RoutedReadMock = {
  mockRejectedValue: (reason: Error) => unknown;
  mock: { calls: unknown[][] };
};

type RoutedReadCase = {
  name: string;
  readMock: (repository: MockProxy<IssueRepository>) => RoutedReadMock;
  arrangeOwnTokenResult: (
    ownTokenRepository: MockProxy<IssueRepository>,
  ) => unknown;
  read: (repository: IssueRepository) => Promise<unknown>;
  expectedCalls: unknown[][];
};

type ObservedRoutedRead = ObservedOwnTokenRead & {
  appTokenCalls: unknown[][];
};

type AppTokenShape = {
  name: string;
  arrangeAppToken: (appTokenRepository: MockProxy<IssueRepository>) => void;
};

type WritePreReadIssueRepository = IssueRepository & {
  getIssueByUrlForWritePreRead: (url: string) => Promise<Issue | null>;
};

const isWritePreReadIssueRepository = (
  repository: IssueRepository,
): repository is WritePreReadIssueRepository =>
  'getIssueByUrlForWritePreRead' in repository &&
  typeof repository.getIssueByUrlForWritePreRead === 'function';

type ProjectsV2ReadCase = RoutedReadCase & {
  resolvedAppTokenShapes: AppTokenShape[];
};

type ProjectsV2AppTokenShapeCase = {
  name: string;
  projectsV2ReadCase: ProjectsV2ReadCase;
  arrangeAppToken: (appTokenRepository: MockProxy<IssueRepository>) => void;
};

const projectsV2AppTokenRejections: {
  name: string;
  buildError: () => Error;
}[] = [
  {
    name: 'a GraphQL FORBIDDEN error',
    buildError: () => buildGraphqlErrorsError(forbiddenGraphqlErrors),
  },
  {
    name: 'a Project not found error',
    buildError: () =>
      new Error('Project not found. projectId: PVT_kwHOAGJHa84AFWnr'),
  },
];

const buildFieldlessProjectIssue = (issueUrl: string): Issue => {
  const [, org = '', repo = '', issueNumber = '0'] =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)$/.exec(issueUrl) ??
    [];
  const fieldlessProjectIssue: Issue = {
    nameWithOwner: `${org}/${repo}`,
    number: Number(issueNumber),
    title: 'Restore the depended issue URL after the blocker closes',
    state: 'OPEN',
    status: null,
    story: null,
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    url: issueUrl,
    assignees: ['HiromiShikata'],
    labels: ['bug'],
    org,
    repo,
    body: 'The depended issue URL stays cleared after the blocker closes.',
    itemId: '',
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-18T06:00:00.000Z'),
    author: 'HiromiShikata',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    isRepoArchived: false,
    stateReason: null,
  };
  Reflect.deleteProperty(fieldlessProjectIssue, 'itemId');
  return fieldlessProjectIssue;
};

const projectsV2Project: Project = {
  id: 'projects-v2-project',
  url: 'https://github.com/users/o/projects/48',
  databaseId: 48,
  name: 'projects-v2-project',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const buildProjectsV2ReadCases = (issueUrl: string): ProjectsV2ReadCase[] => [
  {
    name: 'getAllIssues',
    readMock: (repository) => repository.getAllIssues,
    arrangeOwnTokenResult: (ownTokenRepository) => {
      const ownTokenAllIssues = {
        issues: [mock<Issue>()],
        project: projectsV2Project,
        cacheUsed: false,
      };
      ownTokenRepository.getAllIssues.mockResolvedValue(ownTokenAllIssues);
      return ownTokenAllIssues;
    },
    read: (repository) => repository.getAllIssues(projectsV2Project.id),
    expectedCalls: [[projectsV2Project.id]],
    resolvedAppTokenShapes: [],
  },
  {
    name: 'getAllOpened',
    readMock: (repository) => repository.getAllOpened,
    arrangeOwnTokenResult: (ownTokenRepository) => {
      const ownTokenOpenedIssues = [mock<Issue>()];
      ownTokenRepository.getAllOpened.mockResolvedValue(ownTokenOpenedIssues);
      return ownTokenOpenedIssues;
    },
    read: (repository) => repository.getAllOpened(projectsV2Project),
    expectedCalls: [[projectsV2Project]],
    resolvedAppTokenShapes: [],
  },
  {
    name: 'getStoryObjectMap',
    readMock: (repository) => repository.getStoryObjectMap,
    arrangeOwnTokenResult: (ownTokenRepository) => {
      const ownTokenStoryObjectMap: StoryObjectMap = new Map();
      ownTokenRepository.getStoryObjectMap.mockResolvedValue(
        ownTokenStoryObjectMap,
      );
      return ownTokenStoryObjectMap;
    },
    read: (repository) => repository.getStoryObjectMap(projectsV2Project),
    expectedCalls: [[projectsV2Project]],
    resolvedAppTokenShapes: [],
  },
  {
    name: 'getIssueByUrl',
    readMock: (repository) => repository.getIssueByUrl,
    arrangeOwnTokenResult: (ownTokenRepository) => {
      const ownTokenIssue = mock<Issue>();
      ownTokenRepository.getIssueByUrl.mockResolvedValue(ownTokenIssue);
      return ownTokenIssue;
    },
    read: (repository) =>
      repository.getIssueByUrl(issueUrl, { bypassCache: true }),
    expectedCalls: [[issueUrl, { bypassCache: true }]],
    resolvedAppTokenShapes: [
      {
        name: 'a field-less issue with status, story and agent null and no itemId',
        arrangeAppToken: (appTokenRepository) => {
          appTokenRepository.getIssueByUrl.mockResolvedValue(
            buildFieldlessProjectIssue(issueUrl),
          );
        },
      },
    ],
  },
  {
    name: 'get',
    readMock: (repository) => repository.get,
    arrangeOwnTokenResult: (ownTokenRepository) => {
      const ownTokenIssue = mock<Issue>();
      ownTokenRepository.get.mockResolvedValue(ownTokenIssue);
      return ownTokenIssue;
    },
    read: (repository) => repository.get(issueUrl, projectsV2Project),
    expectedCalls: [[issueUrl, projectsV2Project]],
    resolvedAppTokenShapes: [
      {
        name: 'a field-less issue with status, story and agent null and no itemId',
        arrangeAppToken: (appTokenRepository) => {
          appTokenRepository.get.mockResolvedValue(
            buildFieldlessProjectIssue(issueUrl),
          );
        },
      },
      {
        name: 'a null result',
        arrangeAppToken: (appTokenRepository) => {
          appTokenRepository.get.mockResolvedValue(null);
        },
      },
    ],
  },
];

const buildProjectsV2AppTokenShapeCases = (
  issueUrl: string,
): ProjectsV2AppTokenShapeCase[] =>
  buildProjectsV2ReadCases(issueUrl).flatMap(
    (projectsV2ReadCase): ProjectsV2AppTokenShapeCase[] => [
      ...projectsV2AppTokenRejections.map(
        (rejection): ProjectsV2AppTokenShapeCase => ({
          name: `${projectsV2ReadCase.name} with ${rejection.name}`,
          projectsV2ReadCase,
          arrangeAppToken: (appTokenRepository) => {
            projectsV2ReadCase
              .readMock(appTokenRepository)
              .mockRejectedValue(rejection.buildError());
          },
        }),
      ),
      ...projectsV2ReadCase.resolvedAppTokenShapes.map(
        (resolvedAppTokenShape): ProjectsV2AppTokenShapeCase => ({
          name: `${projectsV2ReadCase.name} with ${resolvedAppTokenShape.name}`,
          projectsV2ReadCase,
          arrangeAppToken: resolvedAppTokenShape.arrangeAppToken,
        }),
      ),
    ],
  );

describe('createReadOnlyTokenRotatingIssueRepository', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.mocked(console.error).mockRestore();
  });

  describe('getIssueByUrlForWritePreRead', () => {
    it.each([
      {
        name: 'uses the first App read token',
        readRepositories: 1,
        expectedReadCalls: 1,
      },
      {
        name: 'rotates to the next App read token',
        readRepositories: 2,
        expectedReadCalls: 2,
      },
    ])(
      '$name before using the owner write repository',
      async ({ readRepositories, expectedReadCalls }) => {
        const repositories = Array.from({ length: readRepositories }, () =>
          mock<IssueRepository>(),
        );
        const writeRepository = mock<IssueRepository>();
        const expectedIssue = mock<Issue>();
        repositories[0].getIssueByUrl.mockResolvedValue(expectedIssue);
        if (readRepositories === 2) {
          repositories[0].getIssueByUrl.mockRejectedValue(
            new GitHubRateLimitError('first App token is rate limited'),
          );
          repositories[1].getIssueByUrl.mockResolvedValue(expectedIssue);
        }
        const rotatingRepository = createReadOnlyTokenRotatingIssueRepository(
          repositories,
          writeRepository,
        );
        if (!isWritePreReadIssueRepository(rotatingRepository)) {
          throw new Error('Expected a write pre-read issue repository');
        }

        await expect(
          rotatingRepository.getIssueByUrlForWritePreRead(
            'https://github.com/o/r/issues/1',
          ),
        ).resolves.toBe(expectedIssue);

        expect(
          repositories.reduce(
            (calls, repository) =>
              calls + repository.getIssueByUrl.mock.calls.length,
            0,
          ),
        ).toBe(expectedReadCalls);
        expect(writeRepository.getIssueByUrl).not.toHaveBeenCalled();
      },
    );

    it('uses the owner repository as the final pre-read fallback when every App token is rate limited', async () => {
      const readRepository = mock<IssueRepository>();
      const writeRepository = mock<IssueRepository>();
      const expectedIssue = mock<Issue>();
      readRepository.getIssueByUrl.mockRejectedValue(
        new GitHubRateLimitError('App token is rate limited'),
      );
      writeRepository.getIssueByUrl.mockResolvedValue(expectedIssue);
      const rotatingRepository = createReadOnlyTokenRotatingIssueRepository(
        [readRepository],
        writeRepository,
      );
      if (!isWritePreReadIssueRepository(rotatingRepository)) {
        throw new Error('Expected a write pre-read issue repository');
      }

      await expect(
        rotatingRepository.getIssueByUrlForWritePreRead(
          'https://github.com/o/r/issues/1',
        ),
      ).resolves.toBe(expectedIssue);
      expect(readRepository.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
      expect(writeRepository.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });
  });

  describe('single repository', () => {
    it('returns the project item from the only repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const projectItem =
        mock<
          NonNullable<
            Awaited<ReturnType<IssueRepository['getProjectItemById']>>
          >
        >();
      repo.getProjectItemById.mockResolvedValue(projectItem);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      const result = await rotating.getProjectItemById('project-item-id');

      expect(result).toBe(projectItem);
      expect(repo.getProjectItemById).toHaveBeenCalledWith('project-item-id');
    });

    it('returns the result from the only repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo.getIssueOrPullRequestBody.mockResolvedValue('body text');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      const result = await rotating.getIssueOrPullRequestBody(
        'https://github.com/o/r/issues/1',
      );

      expect(result).toBe('body text');
      expect(repo.getIssueOrPullRequestBody).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });

    it('forwards the bypassCache option of getIssueByUrl to the write repository holding the project own token, not to the read repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const issue = mock<Issue>();
      writeRepo.getIssueByUrl.mockResolvedValue(issue);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      await rotating.getIssueByUrl('https://github.com/o/r/issues/1', {
        bypassCache: true,
      });

      expect(writeRepo.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        { bypassCache: true },
      );
      expect(repo.getIssueByUrl).not.toHaveBeenCalled();
    });

    it('forwards the bypassCache option to findRelatedOpenPRs on the underlying repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo.findRelatedOpenPRs.mockResolvedValue([]);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      await rotating.findRelatedOpenPRs('https://github.com/o/r/issues/1', {
        bypassCache: true,
      });

      expect(repo.findRelatedOpenPRs).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        { bypassCache: true },
      );
    });

    it('forwards a findRelatedOpenPRs call with only an issueUrl to the underlying repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo.findRelatedOpenPRs.mockResolvedValue([]);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      const result = await rotating.findRelatedOpenPRs(
        'https://github.com/o/r/issues/1',
      );

      expect(result).toEqual([]);
      expect(repo.findRelatedOpenPRs).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });

    it('forwards the issueUpdatedAt option of getIssueOrPullRequestComments to the underlying repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo.getIssueOrPullRequestComments.mockResolvedValue([]);
      const issueUpdatedAt = new Date('2026-07-06T00:00:00.000Z');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      await rotating.getIssueOrPullRequestComments(
        'https://github.com/o/r/issues/1',
        { issueUpdatedAt },
      );

      expect(repo.getIssueOrPullRequestComments.mock.calls).toStrictEqual([
        ['https://github.com/o/r/issues/1', { issueUpdatedAt }],
      ]);
    });

    it('forwards a getIssueOrPullRequestComments call with only a URL to the underlying repository with that URL as the only argument', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo.getIssueOrPullRequestComments.mockResolvedValue([]);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      await rotating.getIssueOrPullRequestComments(
        'https://github.com/o/r/issues/1',
      );

      expect(repo.getIssueOrPullRequestComments.mock.calls).toStrictEqual([
        ['https://github.com/o/r/issues/1'],
      ]);
    });

    it('looks up the authenticated user login with the write repository and never asks a read repository whose App installation token cannot read the user', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      readRepo.getAuthenticatedUserLogin.mockRejectedValue(
        new Error(
          'Failed to fetch authenticated user: 403 Resource not accessible by integration',
        ),
      );
      writeRepo.getAuthenticatedUserLogin.mockResolvedValue('primary-login');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [readRepo],
        writeRepo,
      );

      await expect(rotating.getAuthenticatedUserLogin()).resolves.toBe(
        'primary-login',
      );
      expect(readRepo.getAuthenticatedUserLogin).not.toHaveBeenCalled();
    });

    it('reads with the write repository when the only read repository is rate-limited', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError('rate limited'),
      );
      writeRepo.getIssueOrPullRequestBody.mockResolvedValue(
        'body via own token',
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      await expect(
        rotating.getIssueOrPullRequestBody('https://github.com/o/r/issues/1'),
      ).resolves.toBe('body via own token');
    });

    it('re-throws a non-rate-limit error from the single repository without asking the write repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const error = new Error('Connection refused');
      repo.getIssueOrPullRequestBody.mockRejectedValue(error);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      await expect(
        rotating.getIssueOrPullRequestBody('https://github.com/o/r/issues/1'),
      ).rejects.toBe(error);
      expect(writeRepo.getIssueOrPullRequestBody).not.toHaveBeenCalled();
    });
  });

  describe('multiple repositories — rate-limit rotation', () => {
    it('rotates getProjectItemById when the first repository throws GitHubRateLimitError', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const projectItem =
        mock<
          NonNullable<
            Awaited<ReturnType<IssueRepository['getProjectItemById']>>
          >
        >();
      repo1.getProjectItemById.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getProjectItemById.mockResolvedValue(projectItem);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result = await rotating.getProjectItemById('project-item-id');

      expect(result).toBe(projectItem);
      expect(repo1.getProjectItemById).toHaveBeenCalledWith('project-item-id');
      expect(repo2.getProjectItemById).toHaveBeenCalledWith('project-item-id');
    });

    it('tries the second repository when the first throws GitHubRateLimitError', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueOrPullRequestBody.mockResolvedValue('body from token-2');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result = await rotating.getIssueOrPullRequestBody(
        'https://github.com/o/r/issues/1',
      );

      expect(result).toBe('body from token-2');
      expect(repo1.getIssueOrPullRequestBody).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
      expect(repo2.getIssueOrPullRequestBody).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });

    it('reads with the write repository when all repositories are rate-limited', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      writeRepo.getIssueOrPullRequestBody.mockResolvedValue(
        'body via own token',
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      await expect(
        rotating.getIssueOrPullRequestBody('https://github.com/o/r/issues/1'),
      ).resolves.toBe('body via own token');
      expect(writeRepo.getIssueOrPullRequestBody).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });

    it('does not rotate when the error is not a GitHubRateLimitError', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const networkError = new Error('Connection refused');
      repo1.getIssueOrPullRequestBody.mockRejectedValue(networkError);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      await expect(
        rotating.getIssueOrPullRequestBody('https://github.com/o/r/issues/1'),
      ).rejects.toBe(networkError);
      expect(repo2.getIssueOrPullRequestBody).not.toHaveBeenCalled();
    });

    it('rotates through three repositories until one succeeds', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const repo3 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      repo3.getIssueOrPullRequestBody.mockResolvedValue('body from token-3');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2, repo3],
        writeRepo,
      );
      const result = await rotating.getIssueOrPullRequestBody(
        'https://github.com/o/r/issues/1',
      );

      expect(result).toBe('body from token-3');
    });

    it('rotates on findRelatedOpenPrUrls as well', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const expected = new Map([
        ['https://github.com/o/r/issues/1', ['https://github.com/o/r/pull/2']],
      ]);
      repo1.findRelatedOpenPrUrls.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.findRelatedOpenPrUrls.mockResolvedValue(expected);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result = await rotating.findRelatedOpenPrUrls([
        'https://github.com/o/r/issues/1',
      ]);

      expect(result).toEqual(expected);
      expect(repo1.findRelatedOpenPrUrls).toHaveBeenCalledWith([
        'https://github.com/o/r/issues/1',
      ]);
      expect(repo2.findRelatedOpenPrUrls).toHaveBeenCalledWith([
        'https://github.com/o/r/issues/1',
      ]);
    });

    it('rotates on findRelatedOpenPRs when the first repository throws GitHubRateLimitError', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.findRelatedOpenPRs.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.findRelatedOpenPRs.mockResolvedValue([]);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result = await rotating.findRelatedOpenPRs(
        'https://github.com/o/r/issues/1',
      );

      expect(result).toEqual([]);
      expect(repo1.findRelatedOpenPRs).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
      expect(repo2.findRelatedOpenPRs).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });

    it('rotates on getIssueOrPullRequestComments as well', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueOrPullRequestComments.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueOrPullRequestComments.mockResolvedValue([]);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result = await rotating.getIssueOrPullRequestComments(
        'https://github.com/o/r/issues/1',
      );

      expect(result).toEqual([]);
      expect(repo1.getIssueOrPullRequestComments).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
      expect(repo2.getIssueOrPullRequestComments).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });

    it('rotates on getLatestReopenedEventAt as well', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const issue = mock<Issue>();
      const expected = new Date('2024-01-01T00:00:00Z');
      repo1.getLatestReopenedEventAt.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getLatestReopenedEventAt.mockResolvedValue(expected);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result = await rotating.getLatestReopenedEventAt(issue);

      expect(result).toEqual(expected);
      expect(repo1.getLatestReopenedEventAt).toHaveBeenCalledWith(issue);
      expect(repo2.getLatestReopenedEventAt).toHaveBeenCalledWith(issue);
    });

    it('forwards all write arguments to the write repository', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      writeRepo.approvePullRequest.mockResolvedValue(undefined);
      writeRepo.mergePullRequest.mockResolvedValue(undefined);
      writeRepo.deleteAllCommentsByUrl.mockResolvedValue(undefined);
      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [readRepo],
        writeRepo,
      );
      const prUrl = 'https://github.com/o/r/pull/42';
      const ids = [1, '2'];

      await rotating.approvePullRequest(prUrl, 'head', 'review body');
      await rotating.mergePullRequest(prUrl, 'head');
      await rotating.deleteAllCommentsByUrl(prUrl, ids);

      expect(writeRepo.approvePullRequest).toHaveBeenCalledWith(
        prUrl,
        'head',
        'review body',
      );
      expect(writeRepo.mergePullRequest).toHaveBeenCalledWith(prUrl, 'head');
      expect(writeRepo.deleteAllCommentsByUrl).toHaveBeenCalledWith(prUrl, ids);
      expect(readRepo.approvePullRequest).not.toHaveBeenCalled();
      expect(readRepo.mergePullRequest).not.toHaveBeenCalled();
      expect(readRepo.deleteAllCommentsByUrl).not.toHaveBeenCalled();
    });

    it('delegates write methods to the dedicated write repository, not any read repository', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      writeRepo.deleteAllCommentsByUrl.mockResolvedValue(undefined);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      await rotating.deleteAllCommentsByUrl('https://github.com/o/r/issues/1');

      expect(writeRepo.deleteAllCommentsByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
      expect(repo1.deleteAllCommentsByUrl).not.toHaveBeenCalled();
      expect(repo2.deleteAllCommentsByUrl).not.toHaveBeenCalled();
    });

    it('delegates appendIssueToProjectCache to the write repository, not read repositories', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      writeRepo.appendIssueToProjectCache.mockResolvedValue(undefined);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const issue = mock<Issue>();
      await rotating.appendIssueToProjectCache('proj-1', issue);

      expect(writeRepo.appendIssueToProjectCache).toHaveBeenCalledWith(
        'proj-1',
        issue,
      );
      expect(repo1.appendIssueToProjectCache).not.toHaveBeenCalled();
      expect(repo2.appendIssueToProjectCache).not.toHaveBeenCalled();
    });

    it('delegates removeIssueFromProjectCache to the write repository, not read repositories', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      writeRepo.removeIssueFromProjectCache.mockResolvedValue(undefined);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const issue = mock<Issue>();
      await rotating.removeIssueFromProjectCache('proj-1', issue);

      expect(writeRepo.removeIssueFromProjectCache).toHaveBeenCalledWith(
        'proj-1',
        issue,
      );
      expect(repo1.removeIssueFromProjectCache).not.toHaveBeenCalled();
      expect(repo2.removeIssueFromProjectCache).not.toHaveBeenCalled();
    });
  });

  describe('every app read token rate-limited — owner token fallback', () => {
    const issueUrl = 'https://github.com/o/r/issues/1';

    it('logs each rate-limited App read token with the target read before the owner token read', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      writeRepo.getIssueBodyByUrl.mockResolvedValue('issue body via own token');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(rotating.getIssueBodyByUrl(issueUrl)).resolves.toBe(
        'issue body via own token',
      );
      expect(jest.mocked(console.error).mock.calls).toStrictEqual([
        [
          `console read rate-limited on a GitHub App read token: target=${issueUrl} githubStatus=unknown error=rate limited token-1`,
        ],
        [
          `console read rate-limited on a GitHub App read token: target=${issueUrl} githubStatus=unknown error=rate limited token-2`,
        ],
      ]);
    });

    it('reads with the write repository holding the owner token when every read repository is rate-limited and that read succeeds', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      writeRepo.getIssueBodyByUrl.mockResolvedValue('issue body via own token');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(rotating.getIssueBodyByUrl(issueUrl)).resolves.toBe(
        'issue body via own token',
      );
      expect(writeRepo.getIssueBodyByUrl.mock.calls).toStrictEqual([
        [issueUrl],
      ]);
    });

    it('rejects with the write repository error when every read repository is rate-limited and the owner token read also fails', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      const ownTokenError = new Error('owner token read failed');
      writeRepo.getIssueBodyByUrl.mockRejectedValue(ownTokenError);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(rotating.getIssueBodyByUrl(issueUrl)).rejects.toBe(
        ownTokenError,
      );
    });

    it('reads with the owner token for a reprovisionable pool whose every app token is rate-limited, without re-minting', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      writeRepo.getIssueBodyByUrl.mockResolvedValue('issue body via own token');
      const remintAfterUnauthorized = jest.fn();
      const reprovisionable: ReprovisionableReadRepositories = {
        getCurrentReadRepositories: () =>
          Promise.resolve({
            readRepositories: [repo1, repo2],
            mintedAtEpochMilliseconds: 0,
          }),
        remintAfterUnauthorized,
      };

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        reprovisionable,
        writeRepo,
      );

      await expect(rotating.getIssueBodyByUrl(issueUrl)).resolves.toBe(
        'issue body via own token',
      );
      expect(remintAfterUnauthorized).not.toHaveBeenCalled();
    });

    it('rejects with the write repository error for a reprovisionable pool whose every app token is rate-limited and the owner token read also fails', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      const ownTokenError = new Error('owner token read failed');
      writeRepo.getIssueBodyByUrl.mockRejectedValue(ownTokenError);
      const reprovisionable: ReprovisionableReadRepositories = {
        getCurrentReadRepositories: () =>
          Promise.resolve({
            readRepositories: [repo1, repo2],
            mintedAtEpochMilliseconds: 0,
          }),
        remintAfterUnauthorized: jest.fn(),
      };

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        reprovisionable,
        writeRepo,
      );

      await expect(rotating.getIssueBodyByUrl(issueUrl)).rejects.toBe(
        ownTokenError,
      );
    });
  });

  describe('getIssueSummariesByLabelAndState', () => {
    const listParams: Parameters<
      IssueRepository['getIssueSummariesByLabelAndState']
    >[0] = {
      owner: 'HiromiShikata',
      repositoryName: 'test-repository',
      label: 'story',
      state: 'open',
    };
    const issueSummariesFromFirstRepository: IssueSummary[] = [
      {
        url: 'https://github.com/HiromiShikata/test-repository/issues/3',
        title: 'story three from token-1',
      },
    ];
    const issueSummariesFromSecondRepository: IssueSummary[] = [
      {
        url: 'https://github.com/HiromiShikata/test-repository/issues/9',
        title: 'story nine from token-2',
      },
      {
        url: 'https://github.com/HiromiShikata/test-repository/issues/4',
        title: 'story four from token-2',
      },
    ];

    it('forwards the call to the only read repository with the identical params object and returns its result unchanged without asking the write repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromFirstRepository,
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      const result =
        await rotating.getIssueSummariesByLabelAndState(listParams);

      expect(result).toBe(issueSummariesFromFirstRepository);
      expect(repo.getIssueSummariesByLabelAndState.mock.calls).toHaveLength(1);
      expect(repo.getIssueSummariesByLabelAndState.mock.calls[0][0]).toBe(
        listParams,
      );
      expect(writeRepo.getIssueSummariesByLabelAndState).not.toHaveBeenCalled();
    });

    it('returns an empty list from the read repository as is without asking the write repository', async () => {
      const repo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const emptyIssueSummaries: IssueSummary[] = [];
      repo.getIssueSummariesByLabelAndState.mockResolvedValue(
        emptyIssueSummaries,
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo],
        writeRepo,
      );
      const result =
        await rotating.getIssueSummariesByLabelAndState(listParams);

      expect(result).toBe(emptyIssueSummaries);
      expect(writeRepo.getIssueSummariesByLabelAndState).not.toHaveBeenCalled();
    });

    it('tries the second read repository with the identical params object and returns its result when the first throws GitHubRateLimitError', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueSummariesByLabelAndState.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromSecondRepository,
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result =
        await rotating.getIssueSummariesByLabelAndState(listParams);

      expect(result).toBe(issueSummariesFromSecondRepository);
      expect(repo1.getIssueSummariesByLabelAndState.mock.calls).toHaveLength(1);
      expect(repo1.getIssueSummariesByLabelAndState.mock.calls[0][0]).toBe(
        listParams,
      );
      expect(repo2.getIssueSummariesByLabelAndState.mock.calls).toHaveLength(1);
      expect(repo2.getIssueSummariesByLabelAndState.mock.calls[0][0]).toBe(
        listParams,
      );
      expect(writeRepo.getIssueSummariesByLabelAndState).not.toHaveBeenCalled();
    });

    it('does not ask the second read repository when the first one succeeds', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromFirstRepository,
      );
      repo2.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromSecondRepository,
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result =
        await rotating.getIssueSummariesByLabelAndState(listParams);

      expect(result).toBe(issueSummariesFromFirstRepository);
      expect(repo2.getIssueSummariesByLabelAndState).not.toHaveBeenCalled();
    });

    it('reads with the write repository holding the owner token when every read repository is rate-limited', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueSummariesByLabelAndState.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueSummariesByLabelAndState.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      writeRepo.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromSecondRepository,
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(
        rotating.getIssueSummariesByLabelAndState(listParams),
      ).resolves.toBe(issueSummariesFromSecondRepository);
      expect(writeRepo.getIssueSummariesByLabelAndState).toHaveBeenCalledWith(
        listParams,
      );
    });

    it('does not rotate when the first read repository fails with an error that is not a GitHubRateLimitError', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const networkError = new Error('Connection refused');
      repo1.getIssueSummariesByLabelAndState.mockRejectedValue(networkError);
      repo2.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromSecondRepository,
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(
        rotating.getIssueSummariesByLabelAndState(listParams),
      ).rejects.toBe(networkError);
      expect(repo2.getIssueSummariesByLabelAndState).not.toHaveBeenCalled();
      expect(writeRepo.getIssueSummariesByLabelAndState).not.toHaveBeenCalled();
    });

    it('repeats the call on the write repository with the identical params object when the read repository is refused with HTTP 403', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueSummariesByLabelAndState.mockRejectedValue(
        buildKyHttpError(403),
      );
      repo2.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromSecondRepository,
      );
      writeRepo.getIssueSummariesByLabelAndState.mockResolvedValue(
        issueSummariesFromFirstRepository,
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );
      const result =
        await rotating.getIssueSummariesByLabelAndState(listParams);

      expect(result).toBe(issueSummariesFromFirstRepository);
      expect(repo2.getIssueSummariesByLabelAndState).not.toHaveBeenCalled();
      expect(
        writeRepo.getIssueSummariesByLabelAndState.mock.calls,
      ).toHaveLength(1);
      expect(writeRepo.getIssueSummariesByLabelAndState.mock.calls[0][0]).toBe(
        listParams,
      );
    });
  });

  describe('Projects V2 reads served only by the write repository holding the project own token', () => {
    const issueUrl = 'https://github.com/o/r/issues/1';

    it('returns the write repository result for each Projects V2 read without asking a read repository whose App installation token gets a GraphQL FORBIDDEN error, a Project not found error, a field-less issue or a null result', async () => {
      const appTokenShapeCases = buildProjectsV2AppTokenShapeCases(issueUrl);

      const observed: ObservedRoutedRead[] = [];
      for (const appTokenShapeCase of appTokenShapeCases) {
        const { projectsV2ReadCase } = appTokenShapeCase;
        const appTokenRepository = mock<IssueRepository>();
        const ownTokenRepository = mock<IssueRepository>();
        appTokenShapeCase.arrangeAppToken(appTokenRepository);
        const ownTokenResult =
          projectsV2ReadCase.arrangeOwnTokenResult(ownTokenRepository);
        const rotating = createReadOnlyTokenRotatingIssueRepository(
          [appTokenRepository],
          ownTokenRepository,
        );

        const settled = await settleRead(projectsV2ReadCase.read(rotating));
        observed.push({
          name: appTokenShapeCase.name,
          status: settled.status,
          returnsOwnTokenResult:
            settled.status === 'resolved' && settled.value === ownTokenResult,
          appTokenCalls:
            projectsV2ReadCase.readMock(appTokenRepository).mock.calls,
          ownTokenCalls:
            projectsV2ReadCase.readMock(ownTokenRepository).mock.calls,
        });
      }

      expect(observed).toEqual(
        appTokenShapeCases.map((appTokenShapeCase) => ({
          name: appTokenShapeCase.name,
          status: 'resolved',
          returnsOwnTokenResult: true,
          appTokenCalls: [],
          ownTokenCalls: appTokenShapeCase.projectsV2ReadCase.expectedCalls,
        })),
      );
    });

    it('rejects with the write repository error for each Projects V2 read refused with the project own token, without asking a read repository', async () => {
      const projectsV2ReadCases = buildProjectsV2ReadCases(issueUrl);

      const observed: {
        name: string;
        rejectsWithTheOwnTokenError: boolean;
        appTokenCalls: unknown[][];
        ownTokenCalls: unknown[][];
      }[] = [];
      for (const projectsV2ReadCase of projectsV2ReadCases) {
        const appTokenRepository = mock<IssueRepository>();
        const ownTokenRepository = mock<IssueRepository>();
        const ownTokenError = new Error(
          `Project not found. projectId: ${projectsV2Project.id}`,
        );
        projectsV2ReadCase
          .readMock(appTokenRepository)
          .mockRejectedValue(buildGraphqlErrorsError(forbiddenGraphqlErrors));
        projectsV2ReadCase
          .readMock(ownTokenRepository)
          .mockRejectedValue(ownTokenError);
        const rotating = createReadOnlyTokenRotatingIssueRepository(
          [appTokenRepository],
          ownTokenRepository,
        );

        const settled = await settleRead(projectsV2ReadCase.read(rotating));
        observed.push({
          name: projectsV2ReadCase.name,
          rejectsWithTheOwnTokenError:
            settled.status === 'rejected' && settled.reason === ownTokenError,
          appTokenCalls:
            projectsV2ReadCase.readMock(appTokenRepository).mock.calls,
          ownTokenCalls:
            projectsV2ReadCase.readMock(ownTokenRepository).mock.calls,
        });
      }

      expect(observed).toEqual(
        projectsV2ReadCases.map((projectsV2ReadCase) => ({
          name: projectsV2ReadCase.name,
          rejectsWithTheOwnTokenError: true,
          appTokenCalls: [],
          ownTokenCalls: projectsV2ReadCase.expectedCalls,
        })),
      );
    });
  });

  describe('fallback to the write repository holding the project own token', () => {
    const issueUrl = 'https://github.com/o/r/issues/1';
    const prUrl = 'https://github.com/o/r/pull/2';
    const project: Project = {
      id: 'project-1',
      url: 'https://github.com/users/o/projects/1',
      databaseId: 1,
      name: 'project',
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    const ownTokenOpenPullRequest: RelatedPullRequest = {
      url: prUrl,
      branchName: 'feature',
      createdAt: new Date('2026-10-18T00:00:00.000Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const ownTokenCiStatus: OpenPullRequestCiStatus = {
      url: prUrl,
      branchName: 'feature',
      createdAt: '2026-10-18T00:00:00.000Z',
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    };

    it('repeats a read refused with HTTP 403 or HTTP 404 on the write repository with the same arguments and returns its result', async () => {
      const refusedReadCases: { name: string; error: Error }[] = [
        { name: 'ky HTTPError with status 403', error: buildKyHttpError(403) },
        { name: 'ky HTTPError with status 404', error: buildKyHttpError(404) },
        {
          name: 'GitHubConfirmedNotFoundError',
          error: new GitHubConfirmedNotFoundError(issueUrl),
        },
        {
          name: 'plain Error whose message carries HTTP 403',
          error: new Error(
            'Failed to fetch issue o/r#1: HTTP 403 permission denied, the token cannot perform this operation Resource not accessible by integration',
          ),
        },
        {
          name: 'plain Error whose message carries HTTP 404',
          error: new Error('Failed to fetch issue o/r#1: HTTP 404 Not Found'),
        },
      ];

      const observed: ObservedOwnTokenRead[] = [];
      for (const refusedReadCase of refusedReadCases) {
        const readRepo = mock<IssueRepository>();
        const writeRepo = mock<IssueRepository>();
        const ownTokenIssue = mock<Issue>();
        readRepo.getIssueByUrl.mockRejectedValue(refusedReadCase.error);
        writeRepo.getIssueByUrl.mockResolvedValue(ownTokenIssue);
        const rotating = createReadOnlyTokenRotatingIssueRepository(
          [readRepo],
          writeRepo,
        );

        const settled = await settleRead(
          rotating.getIssueByUrl(issueUrl, { bypassCache: true }),
        );
        observed.push({
          name: refusedReadCase.name,
          status: settled.status,
          returnsOwnTokenResult:
            settled.status === 'resolved' && settled.value === ownTokenIssue,
          ownTokenCalls: writeRepo.getIssueByUrl.mock.calls,
        });
      }

      expect(observed).toEqual(
        refusedReadCases.map((refusedReadCase) => ({
          name: refusedReadCase.name,
          status: 'resolved',
          returnsOwnTokenResult: true,
          ownTokenCalls: [[issueUrl, { bypassCache: true }]],
        })),
      );
    });

    it('repeats a read that resolves to no result on the write repository with the same arguments and returns its result', async () => {
      const noResultReadCases: {
        name: string;
        arrange: (
          readRepo: MockProxy<IssueRepository>,
          writeRepo: MockProxy<IssueRepository>,
        ) => unknown;
        read: (repository: IssueRepository) => Promise<unknown>;
        ownTokenCalls: (writeRepo: MockProxy<IssueRepository>) => unknown[][];
        expectedOwnTokenCalls: unknown[][];
      }[] = [
        {
          name: 'getIssueByUrl',
          arrange: (readRepo, writeRepo) => {
            const ownTokenIssue = mock<Issue>();
            readRepo.getIssueByUrl.mockResolvedValue(null);
            writeRepo.getIssueByUrl.mockResolvedValue(ownTokenIssue);
            return ownTokenIssue;
          },
          read: (repository) =>
            repository.getIssueByUrl(issueUrl, { bypassCache: true }),
          ownTokenCalls: (writeRepo) => writeRepo.getIssueByUrl.mock.calls,
          expectedOwnTokenCalls: [[issueUrl, { bypassCache: true }]],
        },
        {
          name: 'getIssueBodyByUrl',
          arrange: (readRepo, writeRepo) => {
            readRepo.getIssueBodyByUrl.mockResolvedValue(null);
            writeRepo.getIssueBodyByUrl.mockResolvedValue(
              'issue body via own token',
            );
            return 'issue body via own token';
          },
          read: (repository) => repository.getIssueBodyByUrl(issueUrl),
          ownTokenCalls: (writeRepo) => writeRepo.getIssueBodyByUrl.mock.calls,
          expectedOwnTokenCalls: [[issueUrl]],
        },
        {
          name: 'get',
          arrange: (readRepo, writeRepo) => {
            const ownTokenIssue = mock<Issue>();
            readRepo.get.mockResolvedValue(null);
            writeRepo.get.mockResolvedValue(ownTokenIssue);
            return ownTokenIssue;
          },
          read: (repository) => repository.get(issueUrl, project),
          ownTokenCalls: (writeRepo) => writeRepo.get.mock.calls,
          expectedOwnTokenCalls: [[issueUrl, project]],
        },
        {
          name: 'getOpenPullRequest',
          arrange: (readRepo, writeRepo) => {
            readRepo.getOpenPullRequest.mockResolvedValue(null);
            writeRepo.getOpenPullRequest.mockResolvedValue(
              ownTokenOpenPullRequest,
            );
            return ownTokenOpenPullRequest;
          },
          read: (repository) => repository.getOpenPullRequest(prUrl),
          ownTokenCalls: (writeRepo) => writeRepo.getOpenPullRequest.mock.calls,
          expectedOwnTokenCalls: [[prUrl]],
        },
        {
          name: 'getOpenPullRequestCiStatus',
          arrange: (readRepo, writeRepo) => {
            readRepo.getOpenPullRequestCiStatus.mockResolvedValue(null);
            writeRepo.getOpenPullRequestCiStatus.mockResolvedValue(
              ownTokenCiStatus,
            );
            return ownTokenCiStatus;
          },
          read: (repository) => repository.getOpenPullRequestCiStatus(prUrl),
          ownTokenCalls: (writeRepo) =>
            writeRepo.getOpenPullRequestCiStatus.mock.calls,
          expectedOwnTokenCalls: [[prUrl]],
        },
      ];

      const observed: ObservedOwnTokenRead[] = [];
      for (const noResultReadCase of noResultReadCases) {
        const readRepo = mock<IssueRepository>();
        const writeRepo = mock<IssueRepository>();
        const ownTokenResult = noResultReadCase.arrange(readRepo, writeRepo);
        const rotating = createReadOnlyTokenRotatingIssueRepository(
          [readRepo],
          writeRepo,
        );

        const settled = await settleRead(noResultReadCase.read(rotating));
        observed.push({
          name: noResultReadCase.name,
          status: settled.status,
          returnsOwnTokenResult:
            settled.status === 'resolved' && settled.value === ownTokenResult,
          ownTokenCalls: noResultReadCase.ownTokenCalls(writeRepo),
        });
      }

      expect(observed).toEqual(
        noResultReadCases.map((noResultReadCase) => ({
          name: noResultReadCase.name,
          status: 'resolved',
          returnsOwnTokenResult: true,
          ownTokenCalls: noResultReadCase.expectedOwnTokenCalls,
        })),
      );
    });

    it('moves past a rate-limited read repository and then repeats the read refused with HTTP 404 on the write repository', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueBodyByUrl.mockRejectedValue(buildKyHttpError(404));
      writeRepo.getIssueBodyByUrl.mockResolvedValue('issue body via own token');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(rotating.getIssueBodyByUrl(issueUrl)).resolves.toBe(
        'issue body via own token',
      );
      expect(repo1.getIssueBodyByUrl.mock.calls).toStrictEqual([[issueUrl]]);
      expect(repo2.getIssueBodyByUrl.mock.calls).toStrictEqual([[issueUrl]]);
      expect(writeRepo.getIssueBodyByUrl.mock.calls).toStrictEqual([
        [issueUrl],
      ]);
    });

    it('returns the write repository result for a read refused with HTTP 403 without asking the remaining read repositories', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueOrPullRequestBody.mockRejectedValue(buildKyHttpError(403));
      repo2.getIssueOrPullRequestBody.mockResolvedValue('body via token-2');
      writeRepo.getIssueOrPullRequestBody.mockResolvedValue(
        'body via own token',
      );

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(rotating.getIssueOrPullRequestBody(issueUrl)).resolves.toBe(
        'body via own token',
      );
      expect(repo2.getIssueOrPullRequestBody).not.toHaveBeenCalled();
      expect(writeRepo.getIssueOrPullRequestBody.mock.calls).toStrictEqual([
        [issueUrl],
      ]);
    });

    it('rejects with the write repository error when the repeated read with the project own token fails', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const ownTokenError = new Error(
        'Failed to fetch issue o/r#1: HTTP 404 Not Found',
      );
      readRepo.getIssueOrPullRequestBody.mockRejectedValue(
        buildKyHttpError(404),
      );
      writeRepo.getIssueOrPullRequestBody.mockRejectedValue(ownTokenError);

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [readRepo],
        writeRepo,
      );

      await expect(rotating.getIssueOrPullRequestBody(issueUrl)).rejects.toBe(
        ownTokenError,
      );
      expect(writeRepo.getIssueOrPullRequestBody.mock.calls).toStrictEqual([
        [issueUrl],
      ]);
    });

    it('returns a read result that is not null as is, an empty array or an empty string included, without asking the write repository', async () => {
      const presentResultCases: {
        name: string;
        arrange: (readRepo: MockProxy<IssueRepository>) => unknown;
        read: (repository: IssueRepository) => Promise<unknown>;
        ownTokenCalls: (writeRepo: MockProxy<IssueRepository>) => unknown[][];
      }[] = [
        {
          name: 'getIssueOrPullRequestComments resolving an empty array',
          arrange: (readRepo) => {
            const emptyComments: Awaited<
              ReturnType<IssueRepository['getIssueOrPullRequestComments']>
            > = [];
            readRepo.getIssueOrPullRequestComments.mockResolvedValue(
              emptyComments,
            );
            return emptyComments;
          },
          read: (repository) =>
            repository.getIssueOrPullRequestComments(issueUrl),
          ownTokenCalls: (writeRepo) =>
            writeRepo.getIssueOrPullRequestComments.mock.calls,
        },
        {
          name: 'findRelatedOpenPRs resolving an empty array',
          arrange: (readRepo) => {
            const emptyPullRequests: RelatedPullRequest[] = [];
            readRepo.findRelatedOpenPRs.mockResolvedValue(emptyPullRequests);
            return emptyPullRequests;
          },
          read: (repository) => repository.findRelatedOpenPRs(issueUrl),
          ownTokenCalls: (writeRepo) => writeRepo.findRelatedOpenPRs.mock.calls,
        },
        {
          name: 'getIssueOrPullRequestBody resolving an empty string',
          arrange: (readRepo) => {
            readRepo.getIssueOrPullRequestBody.mockResolvedValue('');
            return '';
          },
          read: (repository) => repository.getIssueOrPullRequestBody(issueUrl),
          ownTokenCalls: (writeRepo) =>
            writeRepo.getIssueOrPullRequestBody.mock.calls,
        },
        {
          name: 'getIssueBodyByUrl resolving a body',
          arrange: (readRepo) => {
            readRepo.getIssueBodyByUrl.mockResolvedValue(
              'issue body via App token',
            );
            return 'issue body via App token';
          },
          read: (repository) => repository.getIssueBodyByUrl(issueUrl),
          ownTokenCalls: (writeRepo) => writeRepo.getIssueBodyByUrl.mock.calls,
        },
      ];

      const observed: {
        name: string;
        status: SettledRead<unknown>['status'];
        returnsTheReadResult: boolean;
        ownTokenCalls: unknown[][];
      }[] = [];
      for (const presentResultCase of presentResultCases) {
        const readRepo = mock<IssueRepository>();
        const writeRepo = mock<IssueRepository>();
        const readResult = presentResultCase.arrange(readRepo);
        const rotating = createReadOnlyTokenRotatingIssueRepository(
          [readRepo],
          writeRepo,
        );

        const settled = await settleRead(presentResultCase.read(rotating));
        observed.push({
          name: presentResultCase.name,
          status: settled.status,
          returnsTheReadResult:
            settled.status === 'resolved' && settled.value === readResult,
          ownTokenCalls: presentResultCase.ownTokenCalls(writeRepo),
        });
      }

      expect(observed).toEqual(
        presentResultCases.map((presentResultCase) => ({
          name: presentResultCase.name,
          status: 'resolved',
          returnsTheReadResult: true,
          ownTokenCalls: [],
        })),
      );
    });

    it('serves listRecentlyUpdatedIssues from a read repository, not the write repository', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const updates: IssueUpdate[] = [
        {
          url: 'https://github.com/acme/widgets/issues/1',
          updatedAt: new Date('2026-12-28T00:00:00Z'),
          commentCount: 3,
        },
      ];
      readRepo.listRecentlyUpdatedIssues.mockResolvedValue(updates);
      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [readRepo],
        writeRepo,
      );

      await expect(
        rotating.listRecentlyUpdatedIssues('acme/widgets', null),
      ).resolves.toBe(updates);
      expect(readRepo.listRecentlyUpdatedIssues).toHaveBeenCalledWith(
        'acme/widgets',
        null,
      );
      expect(writeRepo.listRecentlyUpdatedIssues).not.toHaveBeenCalled();
    });

    it('falls back to the write repository when the read listing is refused', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      const updates: IssueUpdate[] = [];
      readRepo.listRecentlyUpdatedIssues.mockRejectedValue(
        new Error('HTTP 403'),
      );
      writeRepo.listRecentlyUpdatedIssues.mockResolvedValue(updates);
      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [readRepo],
        writeRepo,
      );

      await expect(
        rotating.listRecentlyUpdatedIssues(
          'acme/widgets',
          new Date('2026-12-27T00:00:00Z'),
        ),
      ).resolves.toBe(updates);
      expect(writeRepo.listRecentlyUpdatedIssues).toHaveBeenCalledWith(
        'acme/widgets',
        new Date('2026-12-27T00:00:00Z'),
      );
    });

    it('reads with the write repository holding the owner token when every read repository is rate-limited', async () => {
      const repo1 = mock<IssueRepository>();
      const repo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      repo1.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      repo2.getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-2'),
      );
      writeRepo.getIssueBodyByUrl.mockResolvedValue('issue body via own token');

      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [repo1, repo2],
        writeRepo,
      );

      await expect(rotating.getIssueBodyByUrl(issueUrl)).resolves.toBe(
        'issue body via own token',
      );
      expect(writeRepo.getIssueBodyByUrl.mock.calls).toStrictEqual([
        [issueUrl],
      ]);
    });

    it('re-throws an error that is neither a rate limit nor HTTP 403 or HTTP 404 without asking the write repository', async () => {
      const rethrownErrorCases: { name: string; error: Error }[] = [
        { name: 'plain Error HTTP 500', error: new Error('HTTP 500') },
        {
          name: 'plain Error whose message carries HTTP 401',
          error: new Error(
            'Failed to fetch issue o/r#1: HTTP 401 Bad credentials',
          ),
        },
        { name: 'ky HTTPError with status 500', error: buildKyHttpError(500) },
        { name: 'ky HTTPError with status 401', error: buildKyHttpError(401) },
        { name: 'network Error', error: new Error('Connection refused') },
      ];

      const observed: {
        name: string;
        rejectsWithTheReadError: boolean;
        ownTokenCalls: unknown[][];
      }[] = [];
      for (const rethrownErrorCase of rethrownErrorCases) {
        const readRepo = mock<IssueRepository>();
        const writeRepo = mock<IssueRepository>();
        readRepo.getIssueBodyByUrl.mockRejectedValue(rethrownErrorCase.error);
        writeRepo.getIssueBodyByUrl.mockResolvedValue(
          'issue body via own token',
        );
        const rotating = createReadOnlyTokenRotatingIssueRepository(
          [readRepo],
          writeRepo,
        );

        const settled = await settleRead(rotating.getIssueBodyByUrl(issueUrl));
        observed.push({
          name: rethrownErrorCase.name,
          rejectsWithTheReadError:
            settled.status === 'rejected' &&
            settled.reason === rethrownErrorCase.error,
          ownTokenCalls: writeRepo.getIssueBodyByUrl.mock.calls,
        });
      }

      expect(observed).toEqual(
        rethrownErrorCases.map((rethrownErrorCase) => ({
          name: rethrownErrorCase.name,
          rejectsWithTheReadError: true,
          ownTokenCalls: [],
        })),
      );
    });

    const issueUpdatedAt = new Date('2026-10-18T07:00:00.000Z');
    const findRelatedOpenPRsReadCase: RoutedReadCase = {
      name: 'findRelatedOpenPRs',
      readMock: (repository) => repository.findRelatedOpenPRs,
      arrangeOwnTokenResult: (ownTokenRepository) => {
        const ownTokenPullRequests = [ownTokenOpenPullRequest];
        ownTokenRepository.findRelatedOpenPRs.mockResolvedValue(
          ownTokenPullRequests,
        );
        return ownTokenPullRequests;
      },
      read: (repository) =>
        repository.findRelatedOpenPRs(issueUrl, { bypassCache: true }),
      expectedCalls: [[issueUrl, { bypassCache: true }]],
    };
    const getOpenPullRequestReadCase: RoutedReadCase = {
      name: 'getOpenPullRequest',
      readMock: (repository) => repository.getOpenPullRequest,
      arrangeOwnTokenResult: (ownTokenRepository) => {
        ownTokenRepository.getOpenPullRequest.mockResolvedValue(
          ownTokenOpenPullRequest,
        );
        return ownTokenOpenPullRequest;
      },
      read: (repository) => repository.getOpenPullRequest(prUrl),
      expectedCalls: [[prUrl]],
    };
    const getIssueOrPullRequestCommentsReadCase: RoutedReadCase = {
      name: 'getIssueOrPullRequestComments',
      readMock: (repository) => repository.getIssueOrPullRequestComments,
      arrangeOwnTokenResult: (ownTokenRepository) => {
        const ownTokenComments: IssueComment[] = [
          {
            id: 1,
            author: 'own-token-reader',
            body: 'comment read with the project own token',
            createdAt: new Date('2026-10-18T06:00:00.000Z'),
          },
        ];
        ownTokenRepository.getIssueOrPullRequestComments.mockResolvedValue(
          ownTokenComments,
        );
        return ownTokenComments;
      },
      read: (repository) =>
        repository.getIssueOrPullRequestComments(issueUrl, { issueUpdatedAt }),
      expectedCalls: [[issueUrl, { issueUpdatedAt }]],
    };
    const rotatedReadCases: RoutedReadCase[] = [
      findRelatedOpenPRsReadCase,
      getOpenPullRequestReadCase,
      getIssueOrPullRequestCommentsReadCase,
    ];

    const observeRotatedRead = async (
      name: string,
      rotatedReadCase: RoutedReadCase,
      appTokenError: Error,
    ): Promise<ObservedRoutedRead> => {
      const appTokenRepository = mock<IssueRepository>();
      const ownTokenRepository = mock<IssueRepository>();
      rotatedReadCase
        .readMock(appTokenRepository)
        .mockRejectedValue(appTokenError);
      const ownTokenResult =
        rotatedReadCase.arrangeOwnTokenResult(ownTokenRepository);
      const rotating = createReadOnlyTokenRotatingIssueRepository(
        [appTokenRepository],
        ownTokenRepository,
      );

      const settled = await settleRead(rotatedReadCase.read(rotating));
      return {
        name,
        status: settled.status,
        returnsOwnTokenResult:
          settled.status === 'resolved' && settled.value === ownTokenResult,
        appTokenCalls: rotatedReadCase.readMock(appTokenRepository).mock.calls,
        ownTokenCalls: rotatedReadCase.readMock(ownTokenRepository).mock.calls,
      };
    };

    it('repeats a read that stays rotated, refused by GitHub GraphQL with FORBIDDEN, NOT_FOUND or Resource not accessible by integration, once on the write repository with the same arguments and returns its result', async () => {
      const graphqlRefusedReadCases: {
        name: string;
        rotatedReadCase: RoutedReadCase;
        appTokenError: Error;
      }[] = [
        ...rotatedReadCases.map((rotatedReadCase) => ({
          name: `${rotatedReadCase.name} refused with a GraphQL FORBIDDEN error`,
          rotatedReadCase,
          appTokenError: buildGraphqlErrorsError(forbiddenGraphqlErrors),
        })),
        {
          name: 'getOpenPullRequest refused with a GraphQL NOT_FOUND error',
          rotatedReadCase: getOpenPullRequestReadCase,
          appTokenError: buildGraphqlErrorsError(notFoundGraphqlErrors),
        },
        {
          name: 'getIssueOrPullRequestComments refused with a plain Error carrying Resource not accessible by integration',
          rotatedReadCase: getIssueOrPullRequestCommentsReadCase,
          appTokenError: new Error('Resource not accessible by integration'),
        },
      ];

      const observed: ObservedRoutedRead[] = [];
      for (const graphqlRefusedReadCase of graphqlRefusedReadCases) {
        observed.push(
          await observeRotatedRead(
            graphqlRefusedReadCase.name,
            graphqlRefusedReadCase.rotatedReadCase,
            graphqlRefusedReadCase.appTokenError,
          ),
        );
      }

      expect(observed).toEqual(
        graphqlRefusedReadCases.map((graphqlRefusedReadCase) => ({
          name: graphqlRefusedReadCase.name,
          status: 'resolved',
          returnsOwnTokenResult: true,
          appTokenCalls: graphqlRefusedReadCase.rotatedReadCase.expectedCalls,
          ownTokenCalls: graphqlRefusedReadCase.rotatedReadCase.expectedCalls,
        })),
      );
    });

    it('repeats a read that stays rotated, refused with HTTP 403 or HTTP 404, once on the write repository with the same arguments and returns its result', async () => {
      const refusedErrorCases: { name: string; error: Error }[] = [
        { name: 'ky HTTPError with status 403', error: buildKyHttpError(403) },
        { name: 'ky HTTPError with status 404', error: buildKyHttpError(404) },
        {
          name: 'GitHubConfirmedNotFoundError',
          error: new GitHubConfirmedNotFoundError(issueUrl),
        },
        {
          name: 'plain Error whose message carries HTTP 403',
          error: new Error(
            'Failed to fetch related pull requests of o/r#1: HTTP 403 Forbidden',
          ),
        },
        {
          name: 'plain Error whose message carries HTTP 404',
          error: new Error(
            'Failed to fetch related pull requests of o/r#1: HTTP 404 Not Found',
          ),
        },
      ];

      const observed: ObservedRoutedRead[] = [];
      for (const refusedErrorCase of refusedErrorCases) {
        observed.push(
          await observeRotatedRead(
            refusedErrorCase.name,
            findRelatedOpenPRsReadCase,
            refusedErrorCase.error,
          ),
        );
      }

      expect(observed).toEqual(
        refusedErrorCases.map((refusedErrorCase) => ({
          name: refusedErrorCase.name,
          status: 'resolved',
          returnsOwnTokenResult: true,
          appTokenCalls: findRelatedOpenPRsReadCase.expectedCalls,
          ownTokenCalls: findRelatedOpenPRsReadCase.expectedCalls,
        })),
      );
    });

    it('re-throws an error of a read that stays rotated without asking the write repository when it is neither HTTP 403, HTTP 404 nor a GraphQL FORBIDDEN or NOT_FOUND refusal', async () => {
      const rethrownErrorCases: { name: string; buildError: () => Error }[] = [
        { name: 'plain Error boom', buildError: () => new Error('boom') },
        {
          name: 'GraphQL error of a type other than FORBIDDEN or NOT_FOUND',
          buildError: () =>
            buildGraphqlErrorsError([
              {
                type: 'INTERNAL',
                path: ['node'],
                locations: [{ line: 1, column: 3 }],
                message: 'Something went wrong while executing your query.',
              },
            ]),
        },
      ];
      const rethrownReadCases = rotatedReadCases.flatMap((rotatedReadCase) =>
        rethrownErrorCases.map((rethrownErrorCase) => ({
          name: `${rotatedReadCase.name} rejecting with ${rethrownErrorCase.name}`,
          rotatedReadCase,
          appTokenError: rethrownErrorCase.buildError(),
        })),
      );

      const observed: {
        name: string;
        rejectsWithTheReadError: boolean;
        ownTokenCalls: unknown[][];
      }[] = [];
      for (const rethrownReadCase of rethrownReadCases) {
        const appTokenRepository = mock<IssueRepository>();
        const ownTokenRepository = mock<IssueRepository>();
        rethrownReadCase.rotatedReadCase
          .readMock(appTokenRepository)
          .mockRejectedValue(rethrownReadCase.appTokenError);
        rethrownReadCase.rotatedReadCase.arrangeOwnTokenResult(
          ownTokenRepository,
        );
        const rotating = createReadOnlyTokenRotatingIssueRepository(
          [appTokenRepository],
          ownTokenRepository,
        );

        const settled = await settleRead(
          rethrownReadCase.rotatedReadCase.read(rotating),
        );
        observed.push({
          name: rethrownReadCase.name,
          rejectsWithTheReadError:
            settled.status === 'rejected' &&
            settled.reason === rethrownReadCase.appTokenError,
          ownTokenCalls:
            rethrownReadCase.rotatedReadCase.readMock(ownTokenRepository).mock
              .calls,
        });
      }

      expect(observed).toEqual(
        rethrownReadCases.map((rethrownReadCase) => ({
          name: rethrownReadCase.name,
          rejectsWithTheReadError: true,
          ownTokenCalls: [],
        })),
      );
    });
  });
});

describe('buildReadIssueRepositoryResolver', () => {
  describe('consoleGithubAppPrivateKeyPaths absent, empty or minting no token — falls back to standard owner-based resolver', () => {
    it('returns a resolver that calls the token resolver with the repository owner', async () => {
      const primaryRepo = mock<IssueRepository>();
      const buildIssueRepositoryForToken = jest
        .fn()
        .mockReturnValue(primaryRepo);
      const resolveGithubToken = jest
        .fn()
        .mockReturnValue('resolved-write-token');
      const mintTokens = jest.fn().mockResolvedValue([]);
      const resolveProjectName = jest.fn().mockReturnValue('umino');

      const resolver = await buildReadIssueRepositoryResolver(
        undefined,
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      );
      const repo = resolver('https://github.com/owner/repo/issues/1');

      expect(repo).toBe(primaryRepo);
      expect(resolveGithubToken).toHaveBeenCalledWith('owner');
      expect(buildIssueRepositoryForToken).toHaveBeenCalledWith(
        'resolved-write-token',
      );
      expect(mintTokens).not.toHaveBeenCalled();
    });

    it('returns a resolver when consoleGithubAppPrivateKeyPaths is an empty map', async () => {
      const primaryRepo = mock<IssueRepository>();
      const buildIssueRepositoryForToken = jest
        .fn()
        .mockReturnValue(primaryRepo);
      const resolveGithubToken = jest
        .fn()
        .mockReturnValue('resolved-write-token');
      const mintTokens = jest.fn().mockResolvedValue([]);
      const resolveProjectName = jest.fn().mockReturnValue('umino');

      const resolver = await buildReadIssueRepositoryResolver(
        {},
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      );
      const repo = resolver('https://github.com/owner/repo/issues/1');

      expect(repo).toBe(primaryRepo);
      expect(resolveGithubToken).toHaveBeenCalledWith('owner');
      expect(mintTokens).not.toHaveBeenCalled();
    });

    it('falls back to owner-based resolver when mintTokens returns empty array', async () => {
      const primaryRepo = mock<IssueRepository>();
      const buildIssueRepositoryForToken = jest
        .fn()
        .mockReturnValue(primaryRepo);
      const resolveGithubToken = jest
        .fn()
        .mockReturnValue('resolved-write-token');
      const mintTokens = jest.fn().mockResolvedValue([]);
      const resolveProjectName = jest.fn().mockReturnValue('umino');

      const resolver = await buildReadIssueRepositoryResolver(
        {
          umino: ['/path/key1-private-key.pem', '/path/key2-private-key.pem'],
        },
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      );
      const repo = resolver('https://github.com/owner/repo/issues/1');

      expect(repo).toBe(primaryRepo);
      expect(mintTokens).toHaveBeenCalledWith([
        '/path/key1-private-key.pem',
        '/path/key2-private-key.pem',
      ]);
    });
  });

  describe('consoleGithubAppPrivateKeyPaths holding the umino project key paths — mints tokens and uses rotating resolver', () => {
    it('mints tokens and routes reads through the rotating pool', async () => {
      const readRepo1 = mock<IssueRepository>();
      const readRepo2 = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      readRepo1.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError('rate limited token-1'),
      );
      readRepo2.getIssueOrPullRequestBody.mockResolvedValue(
        'body from token-2',
      );

      const buildIssueRepositoryForToken = jest
        .fn()
        .mockImplementationOnce(() => readRepo1)
        .mockImplementationOnce(() => readRepo2)
        .mockImplementation(() => writeRepo);
      const resolveGithubToken = jest.fn().mockReturnValue('write-token');
      const mintTokens = jest.fn().mockResolvedValue(['token-1', 'token-2']);
      const resolveProjectName = jest.fn().mockReturnValue('umino');

      const resolver = await buildReadIssueRepositoryResolver(
        {
          umino: ['/path/key1-private-key.pem', '/path/key2-private-key.pem'],
        },
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      );

      expect(mintTokens).toHaveBeenCalledWith([
        '/path/key1-private-key.pem',
        '/path/key2-private-key.pem',
      ]);
      expect(buildIssueRepositoryForToken).toHaveBeenCalledWith('token-1');
      expect(buildIssueRepositoryForToken).toHaveBeenCalledWith('token-2');
      expect(resolveGithubToken).not.toHaveBeenCalled();

      const repo = resolver('https://github.com/owner/repo/issues/1');
      const result = await repo.getIssueOrPullRequestBody(
        'https://github.com/owner/repo/issues/1',
      );
      expect(result).toBe('body from token-2');
    });

    it('skips the first key path when it yields no token and uses the second', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      readRepo.getIssueOrPullRequestBody.mockResolvedValue(
        'body from second key',
      );

      const buildIssueRepositoryForToken = jest
        .fn()
        .mockImplementationOnce(() => readRepo)
        .mockImplementation(() => writeRepo);
      const resolveGithubToken = jest.fn().mockReturnValue('write-token');
      const mintTokens = jest.fn().mockResolvedValue(['token-from-second-key']);
      const resolveProjectName = jest.fn().mockReturnValue('umino');

      const resolver = await buildReadIssueRepositoryResolver(
        {
          umino: ['/path/key1-private-key.pem', '/path/key2-private-key.pem'],
        },
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      );

      expect(buildIssueRepositoryForToken).toHaveBeenCalledTimes(1);
      expect(buildIssueRepositoryForToken).toHaveBeenCalledWith(
        'token-from-second-key',
      );

      const repo = resolver('https://github.com/owner/repo/issues/1');
      const result = await repo.getIssueOrPullRequestBody(
        'https://github.com/owner/repo/issues/1',
      );
      expect(result).toBe('body from second key');
    });

    it('routes write operations to the URL-specific write repository, not a read-only token', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      writeRepo.deleteAllCommentsByUrl.mockResolvedValue(undefined);

      const buildIssueRepositoryForToken = jest
        .fn()
        .mockImplementationOnce(() => readRepo)
        .mockImplementation(() => writeRepo);
      const resolveGithubToken = jest.fn().mockReturnValue('write-token');
      const mintTokens = jest.fn().mockResolvedValue(['token-1']);
      const resolveProjectName = jest.fn().mockReturnValue('umino');

      const resolver = await buildReadIssueRepositoryResolver(
        { umino: ['/path/key1-private-key.pem'] },
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      );

      const repo = resolver('https://github.com/owner-a/repo/issues/1');
      await repo.deleteAllCommentsByUrl('https://github.com/o/r/issues/1');

      expect(writeRepo.deleteAllCommentsByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
      expect(readRepo.deleteAllCommentsByUrl).not.toHaveBeenCalled();
      expect(resolveGithubToken).toHaveBeenCalledWith('owner-a');
    });

    it('looks up the authenticated user login with the primary-token write repository when the read pool holds only an App installation token', async () => {
      const readRepo = mock<IssueRepository>();
      const writeRepo = mock<IssueRepository>();
      readRepo.getAuthenticatedUserLogin.mockRejectedValue(
        new Error(
          'Failed to fetch authenticated user: 403 Resource not accessible by integration',
        ),
      );
      writeRepo.getAuthenticatedUserLogin.mockResolvedValue('primary-login');

      const buildIssueRepositoryForToken = jest
        .fn()
        .mockImplementationOnce(() => readRepo)
        .mockImplementation(() => writeRepo);
      const resolveGithubToken = jest.fn().mockReturnValue('write-token');
      const mintTokens = jest.fn().mockResolvedValue(['token-1']);
      const resolveProjectName = jest.fn().mockReturnValue('umino');

      const resolver = await buildReadIssueRepositoryResolver(
        { umino: ['/path/key1-private-key.pem'] },
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      );

      const repo = resolver('https://github.com/owner-a/repo/issues/1');

      await expect(repo.getAuthenticatedUserLogin()).resolves.toBe(
        'primary-login',
      );
      expect(readRepo.getAuthenticatedUserLogin).not.toHaveBeenCalled();
      expect(resolveGithubToken).toHaveBeenCalledWith('owner-a');
      expect(buildIssueRepositoryForToken).toHaveBeenCalledWith('write-token');
    });
  });

  describe('consoleGithubAppPrivateKeyPaths keyed by console project name — each project reads with its own App tokens and every other repository with its own token', () => {
    const uminoIssueUrl =
      'https://github.com/umino-owner/umino-repository/issues/1';
    const otherIssueUrl =
      'https://github.com/other-owner/other-repository/issues/2';
    const strangerIssueUrl =
      'https://github.com/stranger-owner/stranger-repository/issues/3';

    const buildResolverFixture = (
      mintedTokensByJoinedKeyPaths: Map<string, string[]>,
    ) => {
      const repositoriesByToken = new Map<string, MockProxy<IssueRepository>>();
      const repositoryForToken = (
        token: string,
      ): MockProxy<IssueRepository> => {
        const existingRepository = repositoriesByToken.get(token);
        if (existingRepository !== undefined) {
          return existingRepository;
        }
        const createdRepository = mock<IssueRepository>();
        repositoriesByToken.set(token, createdRepository);
        return createdRepository;
      };
      const mintTokens = jest.fn((keyPaths: string[]): Promise<string[]> =>
        Promise.resolve(
          mintedTokensByJoinedKeyPaths.get(keyPaths.join(',')) ?? [],
        ),
      );
      const buildIssueRepositoryForToken = jest.fn(
        (token: string): IssueRepository => repositoryForToken(token),
      );
      const resolveGithubToken = jest.fn(
        (repositoryOwner: string): string => `own-token-of-${repositoryOwner}`,
      );
      const projectNameByRepositoryOwner = new Map<string, string>([
        ['umino-owner', 'umino'],
        ['other-owner', 'other'],
      ]);
      const resolveProjectName = jest.fn(
        (repositoryOwner: string): string | null =>
          projectNameByRepositoryOwner.get(repositoryOwner) ?? null,
      );
      return {
        repositoryForToken,
        mintTokens,
        buildIssueRepositoryForToken,
        resolveGithubToken,
        resolveProjectName,
      };
    };

    it('reads an issue of the umino project through the umino App installation token, not the own token, after asking the project name of the repository owner', async () => {
      const fixture = buildResolverFixture(
        new Map([['/umino.pem', ['umino-app-token']]]),
      );
      fixture
        .repositoryForToken('umino-app-token')
        .getIssueBodyByUrl.mockResolvedValue('body read with umino-app-token');
      const uminoOwnRepository = fixture.repositoryForToken(
        'own-token-of-umino-owner',
      );
      uminoOwnRepository.getIssueBodyByUrl.mockResolvedValue(
        'body read with own-token-of-umino-owner',
      );

      const resolver = await buildReadIssueRepositoryResolver(
        { umino: ['/umino.pem'] },
        fixture.mintTokens,
        fixture.buildIssueRepositoryForToken,
        fixture.resolveGithubToken,
        fixture.resolveProjectName,
      );
      const body =
        await resolver(uminoIssueUrl).getIssueBodyByUrl(uminoIssueUrl);

      expect({
        body,
        projectNameLookups: fixture.resolveProjectName.mock.calls,
        ownTokenReads: uminoOwnRepository.getIssueBodyByUrl.mock.calls,
      }).toEqual({
        body: 'body read with umino-app-token',
        projectNameLookups: [['umino-owner']],
        ownTokenReads: [],
      });
    });

    it('returns the own-token repository unchanged for a repository whose console project has no App key paths or that belongs to no console project, while the umino project still reads through its App token', async () => {
      const ownTokenCases: { name: string; url: string; ownToken: string }[] = [
        {
          name: 'console project without an App key path entry',
          url: otherIssueUrl,
          ownToken: 'own-token-of-other-owner',
        },
        {
          name: 'repository owner of no console project',
          url: strangerIssueUrl,
          ownToken: 'own-token-of-stranger-owner',
        },
      ];

      const observed: {
        name: string;
        returnsTheOwnTokenRepository: boolean;
        ownTokenBody: string | null;
        uminoBody: string | null;
        uminoAppReads: unknown[][];
      }[] = [];
      for (const ownTokenCase of ownTokenCases) {
        const fixture = buildResolverFixture(
          new Map([['/umino.pem', ['umino-app-token']]]),
        );
        const uminoAppRepository =
          fixture.repositoryForToken('umino-app-token');
        uminoAppRepository.getIssueBodyByUrl.mockResolvedValue(
          'body read with umino-app-token',
        );
        const ownTokenRepository = fixture.repositoryForToken(
          ownTokenCase.ownToken,
        );
        ownTokenRepository.getIssueBodyByUrl.mockResolvedValue(
          `body read with ${ownTokenCase.ownToken}`,
        );

        const resolver = await buildReadIssueRepositoryResolver(
          { umino: ['/umino.pem'] },
          fixture.mintTokens,
          fixture.buildIssueRepositoryForToken,
          fixture.resolveGithubToken,
          fixture.resolveProjectName,
        );
        const resolvedRepository = resolver(ownTokenCase.url);
        const ownTokenBody = await resolvedRepository.getIssueBodyByUrl(
          ownTokenCase.url,
        );
        const uminoBody =
          await resolver(uminoIssueUrl).getIssueBodyByUrl(uminoIssueUrl);

        observed.push({
          name: ownTokenCase.name,
          returnsTheOwnTokenRepository:
            resolvedRepository === ownTokenRepository,
          ownTokenBody,
          uminoBody,
          uminoAppReads: uminoAppRepository.getIssueBodyByUrl.mock.calls,
        });
      }

      expect(observed).toEqual(
        ownTokenCases.map((ownTokenCase) => ({
          name: ownTokenCase.name,
          returnsTheOwnTokenRepository: true,
          ownTokenBody: `body read with ${ownTokenCase.ownToken}`,
          uminoBody: 'body read with umino-app-token',
          uminoAppReads: [[uminoIssueUrl]],
        })),
      );
    });

    it('mints the App installation tokens once per console project holding at least one key path, when the resolver is built and never again while resolving', async () => {
      const fixture = buildResolverFixture(
        new Map([
          ['/umino.pem', ['umino-app-token']],
          [
            '/other-1.pem,/other-2.pem',
            ['other-app-token-1', 'other-app-token-2'],
          ],
        ]),
      );

      const resolver = await buildReadIssueRepositoryResolver(
        {
          umino: ['/umino.pem'],
          other: ['/other-1.pem', '/other-2.pem'],
          empty: [],
        },
        fixture.mintTokens,
        fixture.buildIssueRepositoryForToken,
        fixture.resolveGithubToken,
        fixture.resolveProjectName,
      );
      const mintedKeyPathsAtBuild = fixture.mintTokens.mock.calls
        .map(([keyPaths]) => keyPaths.join(','))
        .sort();
      resolver(uminoIssueUrl);
      resolver(otherIssueUrl);
      resolver(uminoIssueUrl);

      expect({
        mintedKeyPathsAtBuild,
        mintCallCountAfterResolving: fixture.mintTokens.mock.calls.length,
      }).toEqual({
        mintedKeyPathsAtBuild: ['/other-1.pem,/other-2.pem', '/umino.pem'],
        mintCallCountAfterResolving: 2,
      });
    });

    it('reads each console project through the App installation tokens minted from that project key paths only', async () => {
      const fixture = buildResolverFixture(
        new Map([
          ['/umino.pem', ['umino-app-token']],
          ['/other.pem', ['other-app-token']],
        ]),
      );
      const tokens = [
        'umino-app-token',
        'other-app-token',
        'own-token-of-umino-owner',
        'own-token-of-other-owner',
      ];
      for (const token of tokens) {
        fixture
          .repositoryForToken(token)
          .getIssueBodyByUrl.mockResolvedValue(`body read with ${token}`);
      }

      const resolver = await buildReadIssueRepositoryResolver(
        { umino: ['/umino.pem'], other: ['/other.pem'] },
        fixture.mintTokens,
        fixture.buildIssueRepositoryForToken,
        fixture.resolveGithubToken,
        fixture.resolveProjectName,
      );
      const projectReadCases: {
        name: string;
        url: string;
        expectedBody: string;
      }[] = [
        {
          name: 'umino project',
          url: uminoIssueUrl,
          expectedBody: 'body read with umino-app-token',
        },
        {
          name: 'other project',
          url: otherIssueUrl,
          expectedBody: 'body read with other-app-token',
        },
      ];

      const observed: { name: string; body: string | null }[] = [];
      for (const projectReadCase of projectReadCases) {
        observed.push({
          name: projectReadCase.name,
          body: await resolver(projectReadCase.url).getIssueBodyByUrl(
            projectReadCase.url,
          ),
        });
      }

      expect({
        observed,
        uminoAppReads:
          fixture.repositoryForToken('umino-app-token').getIssueBodyByUrl.mock
            .calls,
        otherAppReads:
          fixture.repositoryForToken('other-app-token').getIssueBodyByUrl.mock
            .calls,
      }).toEqual({
        observed: projectReadCases.map((projectReadCase) => ({
          name: projectReadCase.name,
          body: projectReadCase.expectedBody,
        })),
        uminoAppReads: [[uminoIssueUrl]],
        otherAppReads: [[otherIssueUrl]],
      });
    });

    it('returns the own-token repository unchanged for a console project whose key paths mint no App installation token, while the umino project still reads through its App token', async () => {
      const fixture = buildResolverFixture(
        new Map([['/umino.pem', ['umino-app-token']]]),
      );
      fixture
        .repositoryForToken('umino-app-token')
        .getIssueBodyByUrl.mockResolvedValue('body read with umino-app-token');

      const resolver = await buildReadIssueRepositoryResolver(
        { umino: ['/umino.pem'], other: ['/other.pem'] },
        fixture.mintTokens,
        fixture.buildIssueRepositoryForToken,
        fixture.resolveGithubToken,
        fixture.resolveProjectName,
      );
      const otherRepository = resolver(otherIssueUrl);
      const uminoBody =
        await resolver(uminoIssueUrl).getIssueBodyByUrl(uminoIssueUrl);

      expect({
        returnsTheOwnTokenRepository:
          otherRepository ===
          fixture.repositoryForToken('own-token-of-other-owner'),
        uminoBody,
      }).toEqual({
        returnsTheOwnTokenRepository: true,
        uminoBody: 'body read with umino-app-token',
      });
    });

    it('throws for an operated url whose repository owner cannot be read, without asking the project name', async () => {
      const fixture = buildResolverFixture(
        new Map([['/umino.pem', ['umino-app-token']]]),
      );

      const resolver = await buildReadIssueRepositoryResolver(
        { umino: ['/umino.pem'] },
        fixture.mintTokens,
        fixture.buildIssueRepositoryForToken,
        fixture.resolveGithubToken,
        fixture.resolveProjectName,
      );

      expect(() =>
        resolver('https://github.com/umino-owner/umino-repository'),
      ).toThrow(
        'The repository owner cannot be read from the operated url: https://github.com/umino-owner/umino-repository',
      );
      expect(fixture.resolveProjectName).not.toHaveBeenCalled();
    });

    it('repeats a umino read refused with HTTP 404 or resolving to no result on the umino own-token repository with the same arguments', async () => {
      const fixture = buildResolverFixture(
        new Map([['/umino.pem', ['umino-app-token']]]),
      );
      const uminoAppRepository = fixture.repositoryForToken('umino-app-token');
      const uminoOwnRepository = fixture.repositoryForToken(
        'own-token-of-umino-owner',
      );
      const ownTokenPullRequests = [mock<RelatedPullRequest>()];
      uminoAppRepository.findRelatedOpenPRs.mockRejectedValue(
        buildKyHttpError(404),
      );
      uminoOwnRepository.findRelatedOpenPRs.mockResolvedValue(
        ownTokenPullRequests,
      );
      uminoAppRepository.getIssueBodyByUrl.mockResolvedValue(null);
      uminoOwnRepository.getIssueBodyByUrl.mockResolvedValue(
        'body read with own-token-of-umino-owner',
      );

      const resolver = await buildReadIssueRepositoryResolver(
        { umino: ['/umino.pem'] },
        fixture.mintTokens,
        fixture.buildIssueRepositoryForToken,
        fixture.resolveGithubToken,
        fixture.resolveProjectName,
      );
      const uminoRepository = resolver(uminoIssueUrl);
      const pullRequests = await uminoRepository.findRelatedOpenPRs(
        uminoIssueUrl,
        { bypassCache: true },
      );
      const body = await uminoRepository.getIssueBodyByUrl(uminoIssueUrl);

      expect({
        returnsTheOwnTokenPullRequests: pullRequests === ownTokenPullRequests,
        body,
        appPullRequestReads: uminoAppRepository.findRelatedOpenPRs.mock.calls,
        ownTokenPullRequestReads:
          uminoOwnRepository.findRelatedOpenPRs.mock.calls,
        appBodyReads: uminoAppRepository.getIssueBodyByUrl.mock.calls,
        ownTokenBodyReads: uminoOwnRepository.getIssueBodyByUrl.mock.calls,
      }).toEqual({
        returnsTheOwnTokenPullRequests: true,
        body: 'body read with own-token-of-umino-owner',
        appPullRequestReads: [[uminoIssueUrl, { bypassCache: true }]],
        ownTokenPullRequestReads: [[uminoIssueUrl, { bypassCache: true }]],
        appBodyReads: [[uminoIssueUrl]],
        ownTokenBodyReads: [[uminoIssueUrl]],
      });
    });

    it('serves each Projects V2 read of the umino project with the umino own-token repository, never with the umino App installation token that gets a GraphQL FORBIDDEN error, a Project not found error, a field-less issue or a null result', async () => {
      const appTokenShapeCases =
        buildProjectsV2AppTokenShapeCases(uminoIssueUrl);

      const observed: ObservedRoutedRead[] = [];
      for (const appTokenShapeCase of appTokenShapeCases) {
        const { projectsV2ReadCase } = appTokenShapeCase;
        const fixture = buildResolverFixture(
          new Map([['/umino.pem', ['umino-app-token']]]),
        );
        const uminoAppRepository =
          fixture.repositoryForToken('umino-app-token');
        const uminoOwnRepository = fixture.repositoryForToken(
          'own-token-of-umino-owner',
        );
        appTokenShapeCase.arrangeAppToken(uminoAppRepository);
        const ownTokenResult =
          projectsV2ReadCase.arrangeOwnTokenResult(uminoOwnRepository);

        const resolver = await buildReadIssueRepositoryResolver(
          { umino: ['/umino.pem'] },
          fixture.mintTokens,
          fixture.buildIssueRepositoryForToken,
          fixture.resolveGithubToken,
          fixture.resolveProjectName,
        );
        const settled = await settleRead(
          projectsV2ReadCase.read(resolver(uminoIssueUrl)),
        );
        observed.push({
          name: appTokenShapeCase.name,
          status: settled.status,
          returnsOwnTokenResult:
            settled.status === 'resolved' && settled.value === ownTokenResult,
          appTokenCalls:
            projectsV2ReadCase.readMock(uminoAppRepository).mock.calls,
          ownTokenCalls:
            projectsV2ReadCase.readMock(uminoOwnRepository).mock.calls,
        });
      }

      expect(observed).toEqual(
        appTokenShapeCases.map((appTokenShapeCase) => ({
          name: appTokenShapeCase.name,
          status: 'resolved',
          returnsOwnTokenResult: true,
          appTokenCalls: [],
          ownTokenCalls: appTokenShapeCase.projectsV2ReadCase.expectedCalls,
        })),
      );
    });
  });

  describe('GitHub App installation read token lifetime — minted again from the same key paths when 50 minutes old and once on HTTP 401, after which the call is retried once', () => {
    const issueUrl = 'https://github.com/umino-owner/umino-repository/issues/1';
    const uminoKeyPath = '/umino-private-key.pem';
    const ownTokenOfUminoOwner = 'own-token-of-umino-owner';
    const remintFailureLogLine =
      '[readOnlyTokenRotator] failed to re-mint the GitHub App read token for project umino';
    const fiftyMinutesInMilliseconds = 50 * 60 * 1000;

    const buildTokenLifetimeFixture = (tokensMintedInOrder: string[][]) => {
      const readRepositoryByToken = new Map<
        string,
        MockProxy<IssueRepository>
      >();
      const clock = { epochMilliseconds: Date.UTC(2026, 9, 18, 0, 0, 0) };
      const repositoryForToken = (
        token: string,
      ): MockProxy<IssueRepository> => {
        const existingRepository = readRepositoryByToken.get(token);
        if (existingRepository !== undefined) {
          return existingRepository;
        }
        const createdRepository = mock<IssueRepository>();
        readRepositoryByToken.set(token, createdRepository);
        return createdRepository;
      };
      const remainingMintResults = [...tokensMintedInOrder];
      const mintTokens = jest.fn((_keyPaths: string[]): Promise<string[]> =>
        Promise.resolve(remainingMintResults.shift() ?? []),
      );
      const buildResolver = () =>
        buildReadIssueRepositoryResolver(
          { umino: [uminoKeyPath] },
          mintTokens,
          (token: string): IssueRepository => repositoryForToken(token),
          (repositoryOwner: string): string =>
            `own-token-of-${repositoryOwner}`,
          (repositoryOwner: string): string | null =>
            repositoryOwner === 'umino-owner' ? 'umino' : null,
          () => clock.epochMilliseconds,
        );
      return {
        clock,
        repositoryForToken,
        mintTokens,
        buildResolver,
        ownTokenRepository: repositoryForToken(ownTokenOfUminoOwner),
        mintedKeyPaths: (): string[][] =>
          mintTokens.mock.calls.map(([keyPaths]) => keyPaths),
      };
    };

    it('reads with the held token up to 49 minutes 59.999 seconds and with a newly minted token from exactly 50 minutes on, minting once more from the same key path only', async () => {
      const fixture = buildTokenLifetimeFixture([
        ['token-minted-first'],
        ['token-minted-after-50-minutes'],
      ]);
      fixture
        .repositoryForToken('token-minted-first')
        .getIssueBodyByUrl.mockResolvedValue('body read with first token');
      fixture
        .repositoryForToken('token-minted-after-50-minutes')
        .getIssueBodyByUrl.mockResolvedValue('body read with second token');
      const resolver = await fixture.buildResolver();

      fixture.clock.epochMilliseconds += fiftyMinutesInMilliseconds - 1;
      const bodyJustBeforeFiftyMinutes =
        await resolver(issueUrl).getIssueBodyByUrl(issueUrl);
      const mintCallCountJustBeforeFiftyMinutes =
        fixture.mintTokens.mock.calls.length;
      fixture.clock.epochMilliseconds += 1;
      const bodyAtFiftyMinutes =
        await resolver(issueUrl).getIssueBodyByUrl(issueUrl);
      fixture.clock.epochMilliseconds += 1000;
      const bodyOneSecondAfterRemint =
        await resolver(issueUrl).getIssueBodyByUrl(issueUrl);

      expect({
        bodies: [
          bodyJustBeforeFiftyMinutes,
          bodyAtFiftyMinutes,
          bodyOneSecondAfterRemint,
        ],
        mintCallCountJustBeforeFiftyMinutes,
        mintedKeyPaths: fixture.mintedKeyPaths(),
        firstTokenReads:
          fixture.repositoryForToken('token-minted-first').getIssueBodyByUrl
            .mock.calls,
        secondTokenReads: fixture.repositoryForToken(
          'token-minted-after-50-minutes',
        ).getIssueBodyByUrl.mock.calls,
        ownTokenReads: fixture.ownTokenRepository.getIssueBodyByUrl.mock.calls,
      }).toEqual({
        bodies: [
          'body read with first token',
          'body read with second token',
          'body read with second token',
        ],
        mintCallCountJustBeforeFiftyMinutes: 1,
        mintedKeyPaths: [[uminoKeyPath], [uminoKeyPath]],
        firstTokenReads: [[issueUrl]],
        secondTokenReads: [[issueUrl], [issueUrl]],
        ownTokenReads: [],
      });
    });

    it('mints once for reads that start together while the held token is 50 minutes old', async () => {
      const fixture = buildTokenLifetimeFixture([
        ['token-minted-first'],
        ['token-minted-after-50-minutes'],
      ]);
      fixture
        .repositoryForToken('token-minted-after-50-minutes')
        .getIssueBodyByUrl.mockResolvedValue('body read with second token');
      const resolver = await fixture.buildResolver();

      fixture.clock.epochMilliseconds += fiftyMinutesInMilliseconds;
      const bodies = await Promise.all([
        resolver(issueUrl).getIssueBodyByUrl(issueUrl),
        resolver(issueUrl).getIssueBodyByUrl(issueUrl),
      ]);

      expect({
        bodies,
        mintedKeyPaths: fixture.mintedKeyPaths(),
        firstTokenReads:
          fixture.repositoryForToken('token-minted-first').getIssueBodyByUrl
            .mock.calls,
        secondTokenReads: fixture.repositoryForToken(
          'token-minted-after-50-minutes',
        ).getIssueBodyByUrl.mock.calls,
      }).toEqual({
        bodies: ['body read with second token', 'body read with second token'],
        mintedKeyPaths: [[uminoKeyPath], [uminoKeyPath]],
        firstTokenReads: [],
        secondTokenReads: [[issueUrl], [issueUrl]],
      });
    });

    it('mints again on HTTP 401 and retries the read once with the new token, never asking the own-token repository', async () => {
      const unauthorizedErrorCases: { name: string; error: Error }[] = [
        { name: 'ky HTTPError with status 401', error: buildKyHttpError(401) },
        {
          name: 'plain Error whose message carries HTTP 401',
          error: new Error(
            'Failed to fetch issue o/r#1: HTTP 401 Bad credentials',
          ),
        },
        {
          name: 'plain Error whose message carries Bad credentials',
          error: new Error('Bad credentials'),
        },
      ];

      const observed: {
        name: string;
        body: string | null;
        mintedKeyPaths: string[][];
        expiredTokenReads: unknown[][];
        newTokenReads: unknown[][];
        ownTokenReads: unknown[][];
      }[] = [];
      for (const unauthorizedErrorCase of unauthorizedErrorCases) {
        const fixture = buildTokenLifetimeFixture([
          ['expired-token'],
          ['re-minted-token'],
        ]);
        fixture
          .repositoryForToken('expired-token')
          .getIssueBodyByUrl.mockRejectedValue(unauthorizedErrorCase.error);
        fixture
          .repositoryForToken('re-minted-token')
          .getIssueBodyByUrl.mockResolvedValue(
            'body read with re-minted token',
          );
        const resolver = await fixture.buildResolver();

        const body = await resolver(issueUrl).getIssueBodyByUrl(issueUrl);
        observed.push({
          name: unauthorizedErrorCase.name,
          body,
          mintedKeyPaths: fixture.mintedKeyPaths(),
          expiredTokenReads:
            fixture.repositoryForToken('expired-token').getIssueBodyByUrl.mock
              .calls,
          newTokenReads:
            fixture.repositoryForToken('re-minted-token').getIssueBodyByUrl.mock
              .calls,
          ownTokenReads:
            fixture.ownTokenRepository.getIssueBodyByUrl.mock.calls,
        });
      }

      expect(observed).toEqual(
        unauthorizedErrorCases.map((unauthorizedErrorCase) => ({
          name: unauthorizedErrorCase.name,
          body: 'body read with re-minted token',
          mintedKeyPaths: [[uminoKeyPath], [uminoKeyPath]],
          expiredTokenReads: [[issueUrl]],
          newTokenReads: [[issueUrl]],
          ownTokenReads: [],
        })),
      );
    });

    it('mints once for reads that are both refused with HTTP 401 and retries each of them with the new token', async () => {
      const fixture = buildTokenLifetimeFixture([
        ['expired-token'],
        ['re-minted-token'],
      ]);
      fixture
        .repositoryForToken('expired-token')
        .getIssueBodyByUrl.mockRejectedValue(buildKyHttpError(401));
      fixture
        .repositoryForToken('re-minted-token')
        .getIssueBodyByUrl.mockResolvedValue('body read with re-minted token');
      const resolver = await fixture.buildResolver();

      const bodies = await Promise.all([
        resolver(issueUrl).getIssueBodyByUrl(issueUrl),
        resolver(issueUrl).getIssueBodyByUrl(issueUrl),
      ]);

      expect({
        bodies,
        mintedKeyPaths: fixture.mintedKeyPaths(),
        expiredTokenReads:
          fixture.repositoryForToken('expired-token').getIssueBodyByUrl.mock
            .calls,
        newTokenReads:
          fixture.repositoryForToken('re-minted-token').getIssueBodyByUrl.mock
            .calls,
        ownTokenReads: fixture.ownTokenRepository.getIssueBodyByUrl.mock.calls,
      }).toEqual({
        bodies: [
          'body read with re-minted token',
          'body read with re-minted token',
        ],
        mintedKeyPaths: [[uminoKeyPath], [uminoKeyPath]],
        expiredTokenReads: [[issueUrl], [issueUrl]],
        newTokenReads: [[issueUrl], [issueUrl]],
        ownTokenReads: [],
      });
    });

    it('falls back to the own-token repository when the read retried with the re-minted token still fails with HTTP 401, 403 or 404', async () => {
      const retriedErrorCases: { name: string; error: Error }[] = [
        { name: 'HTTP 401', error: buildKyHttpError(401) },
        { name: 'HTTP 403', error: buildKyHttpError(403) },
        { name: 'HTTP 404', error: buildKyHttpError(404) },
      ];

      const observed: {
        name: string;
        body: string | null;
        mintedKeyPaths: string[][];
        expiredTokenReads: unknown[][];
        newTokenReads: unknown[][];
        ownTokenReads: unknown[][];
      }[] = [];
      for (const retriedErrorCase of retriedErrorCases) {
        const fixture = buildTokenLifetimeFixture([
          ['expired-token'],
          ['re-minted-token'],
        ]);
        fixture
          .repositoryForToken('expired-token')
          .getIssueBodyByUrl.mockRejectedValue(buildKyHttpError(401));
        fixture
          .repositoryForToken('re-minted-token')
          .getIssueBodyByUrl.mockRejectedValue(retriedErrorCase.error);
        fixture.ownTokenRepository.getIssueBodyByUrl.mockResolvedValue(
          'body read with own token',
        );
        const resolver = await fixture.buildResolver();

        const body = await resolver(issueUrl).getIssueBodyByUrl(issueUrl);
        observed.push({
          name: retriedErrorCase.name,
          body,
          mintedKeyPaths: fixture.mintedKeyPaths(),
          expiredTokenReads:
            fixture.repositoryForToken('expired-token').getIssueBodyByUrl.mock
              .calls,
          newTokenReads:
            fixture.repositoryForToken('re-minted-token').getIssueBodyByUrl.mock
              .calls,
          ownTokenReads:
            fixture.ownTokenRepository.getIssueBodyByUrl.mock.calls,
        });
      }

      expect(observed).toEqual(
        retriedErrorCases.map((retriedErrorCase) => ({
          name: retriedErrorCase.name,
          body: 'body read with own token',
          mintedKeyPaths: [[uminoKeyPath], [uminoKeyPath]],
          expiredTokenReads: [[issueUrl]],
          newTokenReads: [[issueUrl]],
          ownTokenReads: [[issueUrl]],
        })),
      );
    });

    it('falls back to the own-token repository and logs only the project name when the mint after an HTTP 401 returns no token', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const fixture = buildTokenLifetimeFixture([['expired-token'], []]);
        fixture
          .repositoryForToken('expired-token')
          .getIssueBodyByUrl.mockRejectedValue(buildKyHttpError(401));
        fixture.ownTokenRepository.getIssueBodyByUrl.mockResolvedValue(
          'body read with own token',
        );
        const resolver = await fixture.buildResolver();

        const body = await resolver(issueUrl).getIssueBodyByUrl(issueUrl);

        expect({
          body,
          mintedKeyPaths: fixture.mintedKeyPaths(),
          expiredTokenReads:
            fixture.repositoryForToken('expired-token').getIssueBodyByUrl.mock
              .calls,
          ownTokenReads:
            fixture.ownTokenRepository.getIssueBodyByUrl.mock.calls,
          loggedLines: consoleErrorSpy.mock.calls,
        }).toEqual({
          body: 'body read with own token',
          mintedKeyPaths: [[uminoKeyPath], [uminoKeyPath]],
          expiredTokenReads: [[issueUrl]],
          ownTokenReads: [[issueUrl]],
          loggedLines: [[remintFailureLogLine]],
        });
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('falls back to the own-token repository without using the 50-minute-old token and logs only the project name when the mint at that age returns no token', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const fixture = buildTokenLifetimeFixture([['token-minted-first'], []]);
        fixture
          .repositoryForToken('token-minted-first')
          .getIssueBodyByUrl.mockResolvedValue('body read with first token');
        fixture.ownTokenRepository.getIssueBodyByUrl.mockResolvedValue(
          'body read with own token',
        );
        const resolver = await fixture.buildResolver();

        fixture.clock.epochMilliseconds += fiftyMinutesInMilliseconds;
        const body = await resolver(issueUrl).getIssueBodyByUrl(issueUrl);

        expect({
          body,
          mintedKeyPaths: fixture.mintedKeyPaths(),
          firstTokenReads:
            fixture.repositoryForToken('token-minted-first').getIssueBodyByUrl
              .mock.calls,
          ownTokenReads:
            fixture.ownTokenRepository.getIssueBodyByUrl.mock.calls,
          loggedLines: consoleErrorSpy.mock.calls,
        }).toEqual({
          body: 'body read with own token',
          mintedKeyPaths: [[uminoKeyPath], [uminoKeyPath]],
          firstTokenReads: [],
          ownTokenReads: [[issueUrl]],
          loggedLines: [[remintFailureLogLine]],
        });
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('re-throws an error that is not HTTP 401 without minting again, retrying or asking the own-token repository', async () => {
      const rethrownErrorCases: { name: string; error: Error }[] = [
        { name: 'plain Error HTTP 500', error: new Error('HTTP 500') },
        { name: 'ky HTTPError with status 500', error: buildKyHttpError(500) },
        { name: 'network Error', error: new Error('Connection refused') },
      ];

      const observed: {
        name: string;
        rejectsWithTheReadError: boolean;
        mintedKeyPaths: string[][];
        tokenReads: unknown[][];
        ownTokenReads: unknown[][];
      }[] = [];
      for (const rethrownErrorCase of rethrownErrorCases) {
        const fixture = buildTokenLifetimeFixture([
          ['held-token'],
          ['unexpected-second-token'],
        ]);
        fixture
          .repositoryForToken('held-token')
          .getIssueBodyByUrl.mockRejectedValue(rethrownErrorCase.error);
        fixture.ownTokenRepository.getIssueBodyByUrl.mockResolvedValue(
          'body read with own token',
        );
        const resolver = await fixture.buildResolver();

        const settled = await settleRead(
          resolver(issueUrl).getIssueBodyByUrl(issueUrl),
        );
        observed.push({
          name: rethrownErrorCase.name,
          rejectsWithTheReadError:
            settled.status === 'rejected' &&
            settled.reason === rethrownErrorCase.error,
          mintedKeyPaths: fixture.mintedKeyPaths(),
          tokenReads:
            fixture.repositoryForToken('held-token').getIssueBodyByUrl.mock
              .calls,
          ownTokenReads:
            fixture.ownTokenRepository.getIssueBodyByUrl.mock.calls,
        });
      }

      expect(observed).toEqual(
        rethrownErrorCases.map((rethrownErrorCase) => ({
          name: rethrownErrorCase.name,
          rejectsWithTheReadError: true,
          mintedKeyPaths: [[uminoKeyPath]],
          tokenReads: [[issueUrl]],
          ownTokenReads: [],
        })),
      );
    });

    it('serves the methods that go straight to the own-token repository without minting, even when the held token is older than 50 minutes', async () => {
      const fixture = buildTokenLifetimeFixture([['token-minted-first']]);
      fixture.ownTokenRepository.getAuthenticatedUserLogin.mockResolvedValue(
        'own-token-login',
      );
      fixture.ownTokenRepository.deleteAllCommentsByUrl.mockResolvedValue(
        undefined,
      );
      const resolver = await fixture.buildResolver();

      fixture.clock.epochMilliseconds += 2 * fiftyMinutesInMilliseconds;
      const login = await resolver(issueUrl).getAuthenticatedUserLogin();
      await resolver(issueUrl).deleteAllCommentsByUrl(issueUrl);

      expect({
        login,
        mintedKeyPaths: fixture.mintedKeyPaths(),
        deletedCommentUrls:
          fixture.ownTokenRepository.deleteAllCommentsByUrl.mock.calls,
        firstTokenRepositoryReads:
          fixture.repositoryForToken('token-minted-first')
            .getAuthenticatedUserLogin.mock.calls,
      }).toEqual({
        login: 'own-token-login',
        mintedKeyPaths: [[uminoKeyPath]],
        deletedCommentUrls: [[issueUrl]],
        firstTokenRepositoryReads: [],
      });
    });
  });
});

describe('read token order by remaining quota', () => {
  type RemainingQuota = { core: number; graphql: number } | null;

  const issueUrl = 'https://github.com/owner/repository/issues/1';

  const buildResolverFixture = async (
    tokens: string[],
    remainingQuotaByToken: Map<string, RemainingQuota>,
  ) => {
    const repositoriesByToken = new Map<string, MockProxy<IssueRepository>>();
    const repositoryForToken = (token: string): MockProxy<IssueRepository> => {
      const existingRepository = repositoriesByToken.get(token);
      if (existingRepository !== undefined) {
        return existingRepository;
      }
      const repository = mock<IssueRepository>();
      repositoriesByToken.set(token, repository);
      return repository;
    };
    const buildIssueRepositoryForToken = jest.fn(
      (token: string): IssueRepository => repositoryForToken(token),
    );
    const mintTokens = jest.fn().mockResolvedValue(tokens);
    const readRemainingQuotaForToken = jest.fn(
      async (token: string): Promise<RemainingQuota> =>
        remainingQuotaByToken.get(token) ?? null,
    );
    const resolver = await buildReadIssueRepositoryResolver(
      { project: ['/project.pem'] },
      mintTokens,
      buildIssueRepositoryForToken,
      jest.fn().mockReturnValue('owner-token'),
      jest.fn().mockReturnValue('project'),
      () => 0,
      undefined,
      undefined,
      readRemainingQuotaForToken,
    );
    return {
      resolver,
      repositoryForToken,
      readRemainingQuotaForToken,
    };
  };

  it('tries the token with the largest remaining REST core quota first', async () => {
    const fixture = await buildResolverFixture(
      ['token-in-configured-order', 'token-with-most-core-quota'],
      new Map([
        ['token-in-configured-order', { core: 10, graphql: 90 }],
        ['token-with-most-core-quota', { core: 100, graphql: 1 }],
      ]),
    );
    fixture
      .repositoryForToken('token-in-configured-order')
      .getIssueBodyByUrl.mockResolvedValue('body from first token');
    fixture
      .repositoryForToken('token-with-most-core-quota')
      .getIssueBodyByUrl.mockResolvedValue('body from second token');

    const body = await fixture.resolver(issueUrl).getIssueBodyByUrl(issueUrl);

    expect(body).toBe('body from second token');
    expect(
      fixture.repositoryForToken('token-with-most-core-quota').getIssueBodyByUrl
        .mock.calls,
    ).toEqual([[issueUrl]]);
    expect(
      fixture.repositoryForToken('token-in-configured-order').getIssueBodyByUrl
        .mock.calls,
    ).toEqual([]);
  });

  it.each([
    {
      name: 'getProjectItemById',
      call: (repository: IssueRepository) =>
        repository.getProjectItemById('project-item-id'),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getProjectItemById.mockResolvedValue({
          itemId: 'item-id',
          projectId: 'project-id',
          url: issueUrl,
          isPr: false,
        });
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getProjectItemById.mock.calls,
    },
    {
      name: 'getIssueByUrl',
      call: (repository: IssueRepository) => repository.getIssueByUrl(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueByUrl.mockResolvedValue(mock<Issue>());
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getIssueByUrl.mock.calls,
    },
    {
      name: 'findRelatedOpenPrUrls',
      call: (repository: IssueRepository) =>
        repository.findRelatedOpenPrUrls([issueUrl]),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.findRelatedOpenPrUrls.mockResolvedValue(new Map());
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.findRelatedOpenPrUrls.mock.calls,
    },
    {
      name: 'getIssueOrPullRequestCrossReferences',
      call: (repository: IssueRepository) =>
        repository.getIssueOrPullRequestCrossReferences(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueOrPullRequestCrossReferences.mockResolvedValue([]);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getIssueOrPullRequestCrossReferences.mock.calls,
    },
    {
      name: 'getIssueBodyEditHistory',
      call: (repository: IssueRepository) =>
        repository.getIssueBodyEditHistory(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueBodyEditHistory.mockResolvedValue([]);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getIssueBodyEditHistory.mock.calls,
    },
    {
      name: 'getOpenPullRequest',
      call: (repository: IssueRepository) =>
        repository.getOpenPullRequest(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getOpenPullRequest.mockResolvedValue(
          mock<RelatedPullRequest>(),
        );
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getOpenPullRequest.mock.calls,
    },
    {
      name: 'getOpenPullRequests',
      call: (repository: IssueRepository) =>
        repository.getOpenPullRequests([issueUrl]),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getOpenPullRequests.mockResolvedValue(new Map());
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getOpenPullRequests.mock.calls,
    },
    {
      name: 'findRelatedOpenPRs',
      call: (repository: IssueRepository) =>
        repository.findRelatedOpenPRs(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.findRelatedOpenPRs.mockResolvedValue([]);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.findRelatedOpenPRs.mock.calls,
    },
  ])('uses the GraphQL quota for $name', async ({ call, arrange, calls }) => {
    const fixture = await buildResolverFixture(
      ['token-a', 'token-b'],
      new Map([
        ['token-a', { core: 5000, graphql: 10 }],
        ['token-b', { core: 10, graphql: 5000 }],
      ]),
    );
    arrange(fixture.repositoryForToken('token-a'));
    arrange(fixture.repositoryForToken('token-b'));

    await call(fixture.resolver(issueUrl));

    expect(calls(fixture.repositoryForToken('token-b'))).toHaveLength(1);
    expect(calls(fixture.repositoryForToken('token-a'))).toHaveLength(0);
  });

  it.each([
    {
      name: 'getIssueBodyByUrl',
      call: (repository: IssueRepository) =>
        repository.getIssueBodyByUrl(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueBodyByUrl.mockResolvedValue('body');
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getIssueBodyByUrl.mock.calls,
    },
    {
      name: 'listIssuesCreatedSince',
      call: (repository: IssueRepository) =>
        repository.listIssuesCreatedSince({
          owner: 'owner',
          repositoryName: 'repository',
          creator: 'creator',
          title: 'title',
          actionId: 'action-id',
          createdNotBeforeMs: 0,
        }),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.listIssuesCreatedSince.mockResolvedValue([]);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.listIssuesCreatedSince.mock.calls,
    },
    {
      name: 'isRepositoryArchived',
      call: (repository: IssueRepository) =>
        repository.isRepositoryArchived('owner', 'repository'),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.isRepositoryArchived.mockResolvedValue(false);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.isRepositoryArchived.mock.calls,
    },
    {
      name: 'getOpenPullRequestCiStatus',
      call: (repository: IssueRepository) =>
        repository.getOpenPullRequestCiStatus(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getOpenPullRequestCiStatus.mockResolvedValue(null);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getOpenPullRequestCiStatus.mock.calls,
    },
    {
      name: 'getIssueOrPullRequestComments',
      call: (repository: IssueRepository) =>
        repository.getIssueOrPullRequestComments(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueOrPullRequestComments.mockResolvedValue([]);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getIssueOrPullRequestComments.mock.calls,
    },
    {
      name: 'getPullRequestDetail',
      call: (repository: IssueRepository) =>
        repository.getPullRequestDetail(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getPullRequestDetail.mockResolvedValue(null);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getPullRequestDetail.mock.calls,
    },
    {
      name: 'getPullRequestCommits',
      call: (repository: IssueRepository) =>
        repository.getPullRequestCommits(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getPullRequestCommits.mockResolvedValue([]);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getPullRequestCommits.mock.calls,
    },
    {
      name: 'getPullRequestChangedFilePaths',
      call: (repository: IssueRepository) =>
        repository.getPullRequestChangedFilePaths(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getPullRequestChangedFilePaths.mockResolvedValue([]);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getPullRequestChangedFilePaths.mock.calls,
    },
    {
      name: 'getIssueOrPullRequestBody',
      call: (repository: IssueRepository) =>
        repository.getIssueOrPullRequestBody(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueOrPullRequestBody.mockResolvedValue('body');
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getIssueOrPullRequestBody.mock.calls,
    },
    {
      name: 'getIssueOrPullRequestState',
      call: (repository: IssueRepository) =>
        repository.getIssueOrPullRequestState(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueOrPullRequestState.mockResolvedValue({
          state: 'OPEN',
          merged: false,
          isPullRequest: false,
          title: 'title',
          stateReason: '',
        });
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getIssueOrPullRequestState.mock.calls,
    },
    {
      name: 'getPullRequestSummary',
      call: (repository: IssueRepository) =>
        repository.getPullRequestSummary(issueUrl),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getPullRequestSummary.mockResolvedValue(null);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getPullRequestSummary.mock.calls,
    },
    {
      name: 'getLatestReopenedEventAt',
      call: (repository: IssueRepository) =>
        repository.getLatestReopenedEventAt(mock<Issue>()),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getLatestReopenedEventAt.mockResolvedValue(null);
      },
      calls: (repository: MockProxy<IssueRepository>) =>
        repository.getLatestReopenedEventAt.mock.calls,
    },
  ])('uses the REST core quota for $name', async ({ call, arrange, calls }) => {
    const fixture = await buildResolverFixture(
      ['token-a', 'token-b'],
      new Map([
        ['token-a', { core: 5000, graphql: 10 }],
        ['token-b', { core: 10, graphql: 5000 }],
      ]),
    );
    arrange(fixture.repositoryForToken('token-a'));
    arrange(fixture.repositoryForToken('token-b'));

    await call(fixture.resolver(issueUrl));

    expect(calls(fixture.repositoryForToken('token-a'))).toHaveLength(1);
    expect(calls(fixture.repositoryForToken('token-b'))).toHaveLength(0);
  });

  it('ranks GraphQL and REST reads by their respective quota buckets', async () => {
    const fixture = await buildResolverFixture(
      ['token-with-most-core-quota', 'token-with-most-graphql-quota'],
      new Map([
        ['token-with-most-core-quota', { core: 100, graphql: 10 }],
        ['token-with-most-graphql-quota', { core: 10, graphql: 100 }],
      ]),
    );
    const coreRepository = fixture.repositoryForToken(
      'token-with-most-core-quota',
    );
    const graphqlRepository = fixture.repositoryForToken(
      'token-with-most-graphql-quota',
    );
    coreRepository.getIssueBodyByUrl.mockResolvedValue('REST body');
    graphqlRepository.getProjectItemById.mockResolvedValue({
      itemId: 'graphql-item',
      projectId: 'project-id',
      url: issueUrl,
      isPr: false,
    });

    const repository = fixture.resolver(issueUrl);
    const restBody = await repository.getIssueBodyByUrl(issueUrl);
    const projectItem = await repository.getProjectItemById('project-item-id');

    expect(restBody).toBe('REST body');
    expect(projectItem?.itemId).toBe('graphql-item');
    expect(coreRepository.getIssueBodyByUrl.mock.calls).toEqual([[issueUrl]]);
    expect(graphqlRepository.getProjectItemById.mock.calls).toEqual([
      ['project-item-id'],
    ]);
    expect(
      fixture.repositoryForToken('token-with-most-graphql-quota')
        .getIssueBodyByUrl.mock.calls,
    ).toEqual([]);
    expect(
      fixture.repositoryForToken('token-with-most-core-quota')
        .getProjectItemById.mock.calls,
    ).toEqual([]);
  });

  it('tries the next token in quota order after a rate-limit error', async () => {
    const fixture = await buildResolverFixture(
      ['token-with-most-quota', 'token-with-next-most-quota'],
      new Map([
        ['token-with-most-quota', { core: 100, graphql: 100 }],
        ['token-with-next-most-quota', { core: 50, graphql: 50 }],
      ]),
    );
    fixture
      .repositoryForToken('token-with-most-quota')
      .getIssueBodyByUrl.mockRejectedValue(
        new GitHubRateLimitError('quota exhausted'),
      );
    fixture
      .repositoryForToken('token-with-next-most-quota')
      .getIssueBodyByUrl.mockResolvedValue('body from next token');

    await expect(
      fixture.resolver(issueUrl).getIssueBodyByUrl(issueUrl),
    ).resolves.toBe('body from next token');
    expect(
      fixture.repositoryForToken('token-with-most-quota').getIssueBodyByUrl.mock
        .calls,
    ).toEqual([[issueUrl]]);
    expect(
      fixture.repositoryForToken('token-with-next-most-quota').getIssueBodyByUrl
        .mock.calls,
    ).toEqual([[issueUrl]]);
  });

  it.each([
    {
      name: 'every read token is rate limited',
      tokens: ['token-1', 'token-2'],
      quotas: new Map<string, RemainingQuota>([
        ['token-1', { core: 100, graphql: 100 }],
        ['token-2', { core: 50, graphql: 50 }],
      ]),
      configure: (
        repositoryForToken: (token: string) => MockProxy<IssueRepository>,
      ) => {
        repositoryForToken('token-1').getIssueBodyByUrl.mockRejectedValue(
          new GitHubRateLimitError('token-1 is rate limited'),
        );
        repositoryForToken('token-2').getIssueBodyByUrl.mockRejectedValue(
          new GitHubRateLimitError('token-2 is rate limited'),
        );
      },
    },
    {
      name: 'no read token is available',
      tokens: [],
      quotas: new Map<string, RemainingQuota>(),
      configure: () => undefined,
    },
  ])(
    'uses the owner repository only after $name',
    async ({ tokens, quotas, configure }) => {
      const fixture = await buildResolverFixture(tokens, quotas);
      const ownerRepository = fixture.repositoryForToken('owner-token');
      ownerRepository.getIssueBodyByUrl.mockResolvedValue('body from owner');
      configure(fixture.repositoryForToken);

      await expect(
        fixture.resolver(issueUrl).getIssueBodyByUrl(issueUrl),
      ).resolves.toBe('body from owner');
      expect(ownerRepository.getIssueBodyByUrl.mock.calls).toEqual([
        [issueUrl],
      ]);
    },
  );

  it('keeps configured order when remaining quotas tie', async () => {
    const fixture = await buildResolverFixture(
      ['token-configured-first', 'token-configured-second'],
      new Map([
        ['token-configured-first', { core: 75, graphql: 75 }],
        ['token-configured-second', { core: 75, graphql: 75 }],
      ]),
    );
    fixture
      .repositoryForToken('token-configured-first')
      .getIssueBodyByUrl.mockResolvedValue('first configured token');
    fixture
      .repositoryForToken('token-configured-second')
      .getIssueBodyByUrl.mockResolvedValue('second configured token');

    await expect(
      fixture.resolver(issueUrl).getIssueBodyByUrl(issueUrl),
    ).resolves.toBe('first configured token');
    expect(
      fixture.repositoryForToken('token-configured-first').getIssueBodyByUrl
        .mock.calls,
    ).toEqual([[issueUrl]]);
    expect(
      fixture.repositoryForToken('token-configured-second').getIssueBodyByUrl
        .mock.calls,
    ).toEqual([]);
  });

  it('orders unknown quota after known quota and still serves the read', async () => {
    const fixture = await buildResolverFixture(
      ['token-with-unknown-quota', 'token-with-known-quota'],
      new Map([
        ['token-with-unknown-quota', null],
        ['token-with-known-quota', { core: 1, graphql: 1 }],
      ]),
    );
    fixture
      .repositoryForToken('token-with-known-quota')
      .getIssueBodyByUrl.mockResolvedValue('body from known-quota token');
    fixture
      .repositoryForToken('token-with-unknown-quota')
      .getIssueBodyByUrl.mockResolvedValue('body from unknown-quota token');

    await expect(
      fixture.resolver(issueUrl).getIssueBodyByUrl(issueUrl),
    ).resolves.toBe('body from known-quota token');
    expect(
      fixture.repositoryForToken('token-with-known-quota').getIssueBodyByUrl
        .mock.calls,
    ).toEqual([[issueUrl]]);
  });

  it.each([
    { name: 'one token', tokens: ['token-1'] },
    { name: 'two tokens', tokens: ['token-1', 'token-2'] },
    {
      name: 'four tokens',
      tokens: ['token-1', 'token-2', 'token-3', 'token-4'],
    },
  ])('handles $name without a hardcoded token count', async ({ tokens }) => {
    const fixture = await buildResolverFixture(
      tokens,
      new Map(
        tokens.map((token, index) => [
          token,
          { core: index + 1, graphql: index + 1 },
        ]),
      ),
    );
    const lastToken = tokens[tokens.length - 1];
    fixture
      .repositoryForToken(lastToken)
      .getIssueBodyByUrl.mockResolvedValue(`body from ${lastToken}`);

    await expect(
      fixture.resolver(issueUrl).getIssueBodyByUrl(issueUrl),
    ).resolves.toBe(`body from ${lastToken}`);
    expect(
      fixture.repositoryForToken(lastToken).getIssueBodyByUrl.mock.calls,
    ).toEqual([[issueUrl]]);
  });

  it('moves to the next read token after a GraphQL rate-limit error', async () => {
    const fixture = await buildResolverFixture(
      ['token-first', 'token-second'],
      new Map([
        ['token-first', { core: 1, graphql: 1 }],
        ['token-second', { core: 1, graphql: 1 }],
      ]),
    );
    fixture
      .repositoryForToken('token-first')
      .getIssueByUrl.mockRejectedValue(
        new GraphqlRateLimitError('GraphQL quota exhausted'),
      );
    fixture
      .repositoryForToken('token-second')
      .getIssueByUrl.mockResolvedValue(mock<Issue>());

    await expect(
      fixture.resolver(issueUrl).getIssueByUrl(issueUrl),
    ).resolves.toBeDefined();
    expect(
      fixture.repositoryForToken('token-first').getIssueByUrl,
    ).toHaveBeenCalledWith(issueUrl);
    expect(
      fixture.repositoryForToken('token-second').getIssueByUrl,
    ).toHaveBeenCalledWith(issueUrl);
  });
});

describe('App-level read rate-limit blocks', () => {
  const issueUrl = 'https://github.com/owner/repository/issues/1';
  const resetAt = new Date(2 * 60 * 60 * 1000).toISOString();

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.mocked(console.error).mockRestore();
  });

  const buildAppQuotaFixture = (
    mintedTokenBatches: string[][],
    quotaByToken: Map<string, { core: number; graphql: number } | null>,
  ) => {
    const repositoriesByToken = new Map<string, MockProxy<IssueRepository>>();
    const clock = { epochMilliseconds: 0 };
    const repositoryForToken = (token: string) => {
      const existingRepository = repositoriesByToken.get(token);
      if (existingRepository !== undefined) return existingRepository;
      const repository = mock<IssueRepository>();
      repositoriesByToken.set(token, repository);
      return repository;
    };
    const mintTokens = jest.fn(() =>
      Promise.resolve(mintedTokenBatches.shift() ?? []),
    );
    const readRemainingQuotaForToken = jest.fn(
      async (token: string) => quotaByToken.get(token) ?? null,
    );
    const resolverPromise = buildReadIssueRepositoryResolver(
      { project: ['/project.pem', '/project-second.pem'] },
      mintTokens,
      (token: string) => repositoryForToken(token),
      () => 'owner-token',
      () => 'project',
      () => clock.epochMilliseconds,
      undefined,
      undefined,
      readRemainingQuotaForToken,
    );
    return {
      clock,
      repositoryForToken,
      resolverPromise,
      readRemainingQuotaForToken,
    };
  };

  it('keeps a rate-limited App out of the production resolver while serving the later reads from the other App', async () => {
    const fixture = buildAppQuotaFixture(
      [['app-a-token', 'app-b-token']],
      new Map([
        ['app-a-token', { core: 12293, graphql: 100 }],
        ['app-b-token', { core: 10473, graphql: 100 }],
      ]),
    );
    const appA = fixture.repositoryForToken('app-a-token');
    const appB = fixture.repositoryForToken('app-b-token');
    appA.getIssueBodyByUrl.mockRejectedValue(
      new GitHubRateLimitError('core quota exhausted', resetAt),
    );
    appB.getIssueBodyByUrl.mockResolvedValue('body from App B');
    const resolver = await fixture.resolverPromise;

    for (let readIndex = 0; readIndex < 24; readIndex += 1) {
      await expect(
        resolver(issueUrl).getIssueBodyByUrl(issueUrl),
      ).resolves.toBe('body from App B');
      fixture.clock.epochMilliseconds += 10 * 1000;
    }

    expect(appA.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
    expect(appB.getIssueBodyByUrl).toHaveBeenCalledTimes(24);
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it('does not let a core block prevent a GraphQL read by the same App', async () => {
    const fixture = buildAppQuotaFixture(
      [['app-a-token', 'app-b-token']],
      new Map([
        ['app-a-token', { core: 100, graphql: 100 }],
        ['app-b-token', { core: 50, graphql: 50 }],
      ]),
    );
    const appA = fixture.repositoryForToken('app-a-token');
    const appB = fixture.repositoryForToken('app-b-token');
    appA.getIssueBodyByUrl.mockRejectedValue(
      new GitHubRateLimitError('core quota exhausted', resetAt),
    );
    appA.getProjectItemById.mockResolvedValue({
      itemId: 'app-a-item',
      projectId: 'project-id',
      url: issueUrl,
      isPr: false,
    });
    appB.getIssueBodyByUrl.mockResolvedValue('body from App B');
    const resolver = await fixture.resolverPromise;

    await expect(resolver(issueUrl).getIssueBodyByUrl(issueUrl)).resolves.toBe(
      'body from App B',
    );
    await expect(
      resolver(issueUrl).getProjectItemById('project-item-id'),
    ).resolves.toEqual({
      itemId: 'app-a-item',
      projectId: 'project-id',
      url: issueUrl,
      isPr: false,
    });

    expect(appA.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
    expect(appA.getProjectItemById).toHaveBeenCalledTimes(1);
    expect(appB.getProjectItemById).not.toHaveBeenCalled();
  });

  it('uses the blocked App again after its reset time', async () => {
    const fixture = buildAppQuotaFixture(
      [
        ['app-a-token', 'app-b-token'],
        ['app-a-token', 'app-b-token'],
      ],
      new Map([
        ['app-a-token', { core: 100, graphql: 100 }],
        ['app-b-token', { core: 50, graphql: 50 }],
      ]),
    );
    const appA = fixture.repositoryForToken('app-a-token');
    const appB = fixture.repositoryForToken('app-b-token');
    appA.getIssueBodyByUrl
      .mockRejectedValueOnce(
        new GitHubRateLimitError('core quota exhausted', resetAt),
      )
      .mockResolvedValue('body from App A');
    appB.getIssueBodyByUrl.mockResolvedValue('body from App B');
    const resolver = await fixture.resolverPromise;

    await expect(resolver(issueUrl).getIssueBodyByUrl(issueUrl)).resolves.toBe(
      'body from App B',
    );
    fixture.clock.epochMilliseconds = Date.parse(resetAt) + 1;
    await expect(resolver(issueUrl).getIssueBodyByUrl(issueUrl)).resolves.toBe(
      'body from App A',
    );

    expect(appA.getIssueBodyByUrl).toHaveBeenCalledTimes(2);
    expect(appB.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
  });

  it('keeps the App block after a later token is minted for the same App', async () => {
    const fixture = buildAppQuotaFixture(
      [
        ['app-a-token-first', 'app-b-token-first'],
        ['app-a-token-second', 'app-b-token-second'],
      ],
      new Map([
        ['app-a-token-first', { core: 100, graphql: 100 }],
        ['app-b-token-first', { core: 50, graphql: 50 }],
        ['app-a-token-second', { core: 100, graphql: 100 }],
        ['app-b-token-second', { core: 50, graphql: 50 }],
      ]),
    );
    const firstAppA = fixture.repositoryForToken('app-a-token-first');
    const firstAppB = fixture.repositoryForToken('app-b-token-first');
    const secondAppA = fixture.repositoryForToken('app-a-token-second');
    const secondAppB = fixture.repositoryForToken('app-b-token-second');
    firstAppA.getIssueBodyByUrl.mockRejectedValue(
      new GitHubRateLimitError('core quota exhausted', resetAt),
    );
    firstAppB.getIssueBodyByUrl.mockResolvedValue('body from first App B');
    secondAppA.getIssueBodyByUrl.mockResolvedValue('body from second App A');
    secondAppB.getIssueBodyByUrl.mockResolvedValue('body from second App B');
    const resolver = await fixture.resolverPromise;

    await expect(resolver(issueUrl).getIssueBodyByUrl(issueUrl)).resolves.toBe(
      'body from first App B',
    );
    fixture.clock.epochMilliseconds = 50 * 60 * 1000;
    await expect(resolver(issueUrl).getIssueBodyByUrl(issueUrl)).resolves.toBe(
      'body from second App B',
    );

    expect(firstAppA.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
    expect(secondAppA.getIssueBodyByUrl).not.toHaveBeenCalled();
    expect(secondAppB.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
  });

  it('logs a rate-limit block once instead of once per later read', async () => {
    const fixture = buildAppQuotaFixture(
      [['app-a-token', 'app-b-token']],
      new Map([
        ['app-a-token', { core: 100, graphql: 100 }],
        ['app-b-token', { core: 50, graphql: 50 }],
      ]),
    );
    const appA = fixture.repositoryForToken('app-a-token');
    const appB = fixture.repositoryForToken('app-b-token');
    appA.getIssueBodyByUrl.mockRejectedValue(
      new GitHubRateLimitError('core quota exhausted', resetAt),
    );
    appB.getIssueBodyByUrl.mockResolvedValue('body from App B');
    const resolver = await fixture.resolverPromise;

    await resolver(issueUrl).getIssueBodyByUrl(issueUrl);
    await resolver(issueUrl).getIssueBodyByUrl(issueUrl);
    await resolver(issueUrl).getIssueBodyByUrl(issueUrl);

    expect(console.error).toHaveBeenCalledTimes(1);
    expect(appA.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
  });

  it('falls back to the write repository when every App is exhausted', async () => {
    const fixture = buildAppQuotaFixture(
      [['app-a-token', 'app-b-token']],
      new Map([
        ['app-a-token', { core: 100, graphql: 100 }],
        ['app-b-token', { core: 50, graphql: 50 }],
      ]),
    );
    const appA = fixture.repositoryForToken('app-a-token');
    const appB = fixture.repositoryForToken('app-b-token');
    const writeRepository = fixture.repositoryForToken('owner-token');
    appA.getIssueBodyByUrl.mockRejectedValue(
      new GitHubRateLimitError('App A exhausted', resetAt),
    );
    appB.getIssueBodyByUrl.mockRejectedValue(
      new GitHubRateLimitError('App B exhausted', resetAt),
    );
    writeRepository.getIssueBodyByUrl.mockResolvedValue('body from owner');
    const resolver = await fixture.resolverPromise;

    await expect(resolver(issueUrl).getIssueBodyByUrl(issueUrl)).resolves.toBe(
      'body from owner',
    );

    expect(appA.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
    expect(appB.getIssueBodyByUrl).toHaveBeenCalledTimes(1);
    expect(writeRepository.getIssueBodyByUrl).toHaveBeenCalledWith(issueUrl);
  });
});
