import fs from 'fs';
import YAML from 'yaml';

jest.mock('fs');
jest.mock('../../repositories/LocalStorageRepository');
jest.mock('../../repositories/GraphqlProjectRepository');
jest.mock('../../repositories/issue/ApiV3IssueRepository');
jest.mock('../../repositories/issue/RestIssueRepository');
jest.mock('../../repositories/issue/GraphqlProjectItemRepository');
jest.mock('../../repositories/issue/ApiV3CheerioRestIssueRepository');
jest.mock('../../repositories/LocalStorageCacheRepository');
jest.mock('../../repositories/BaseGitHubRepository');

const mockRun = jest.fn().mockResolvedValue({
  project: {},
  issues: [],
  cacheUsed: false,
  storyObjectMap: new Map(),
});

jest.mock('../../../domain/usecases/GetStoryObjectMapUseCase', () => ({
  GetStoryObjectMapUseCase: jest.fn().mockImplementation(() => ({
    run: mockRun,
  })),
}));

import { GetStoryObjectMapUseCaseHandler } from './GetStoryObjectMapUseCaseHandler';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import type { ReadTokenSource } from '../../repositories/BaseGitHubRepository';
import * as githubAppTokenMinter from '../cli/githubAppTokenMinter';

const MockedGraphqlProjectRepository = jest.mocked(GraphqlProjectRepository);
const MockedApiV3IssueRepository = jest.mocked(ApiV3IssueRepository);
const MockedRestIssueRepository = jest.mocked(RestIssueRepository);
const MockedGraphqlProjectItemRepository = jest.mocked(
  GraphqlProjectItemRepository,
);
const MockedApiV3CheerioRestIssueRepository = jest.mocked(
  ApiV3CheerioRestIssueRepository,
);

const validConfig = {
  projectUrl: 'https://github.com/orgs/test/projects/1',
  projectName: 'test-project',
  credentials: {
    bot: {
      github: {
        token: 'test-token',
      },
    },
  },
};

const isReadTokenSource = (value: unknown): value is ReadTokenSource =>
  typeof value === 'function';

const readTokenSourcesOf = (constructorCalls: unknown[][]): ReadTokenSource[] =>
  constructorCalls.flatMap((args) => args.filter(isReadTokenSource));

describe('GetStoryObjectMapUseCaseHandler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(fs.readFileSync).mockReturnValue(YAML.stringify(validConfig));
  });

  it('should throw when required credential fields are missing from config', async () => {
    jest.mocked(fs.readFileSync).mockReturnValue(YAML.stringify({}));
    const handler = new GetStoryObjectMapUseCaseHandler();
    await expect(handler.handle('config.yml', false)).rejects.toThrow(
      'Invalid input',
    );
  });

  it('should name the missing field without leaking the present credential value when projectName is missing', async () => {
    const configWithMissingProjectName = {
      credentials: {
        bot: {
          github: {
            token: 'ghp_storyMapRealisticToken1122334455XY',
          },
        },
      },
    };
    jest
      .mocked(fs.readFileSync)
      .mockReturnValue(YAML.stringify(configWithMissingProjectName));
    const handler = new GetStoryObjectMapUseCaseHandler();

    let thrownError: Error | undefined;
    try {
      await handler.handle('config.yml', false);
    } catch (error) {
      thrownError = error instanceof Error ? error : undefined;
    }

    expect(thrownError).toBeDefined();
    expect(thrownError?.message).toContain('projectName');
    expect(thrownError?.message).not.toContain(
      'ghp_storyMapRealisticToken1122334455XY',
    );
  });

  it('should pass the parsed config to the use case', async () => {
    const handler = new GetStoryObjectMapUseCaseHandler();
    await handler.handle('config.yml', false);

    expect(mockRun).toHaveBeenCalledWith(
      expect.objectContaining({
        projectUrl: 'https://github.com/orgs/test/projects/1',
      }),
    );
  });

  it('should pass bot token to repository constructors', async () => {
    const handler = new GetStoryObjectMapUseCaseHandler();
    await handler.handle('config.yml', false);

    for (const MockedClass of [
      MockedApiV3IssueRepository,
      MockedRestIssueRepository,
    ]) {
      expect(MockedClass).toHaveBeenCalledWith(
        expect.anything(),
        'test-token',
        expect.any(Function),
      );
    }

    expect(MockedGraphqlProjectItemRepository).toHaveBeenCalledWith(
      expect.anything(),
      'test-token',
    );

    expect(MockedGraphqlProjectRepository).toHaveBeenCalledWith(
      expect.anything(),
      'test-token',
      expect.anything(),
    );

    expect(MockedApiV3CheerioRestIssueRepository).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'test-token',
      undefined,
      expect.any(Function),
      expect.anything(),
    );
  });

  describe('daemon read token source', () => {
    const appPrivateKeyPaths = [
      '/keys/app-a-private-key.pem',
      '/keys/app-b-private-key.pem',
    ];
    let mintSpy: jest.SpyInstance;

    beforeEach(() => {
      mintSpy = jest
        .spyOn(githubAppTokenMinter, 'mintReadOnlyTokensFromKeyPaths')
        .mockResolvedValue([]);
    });

    afterEach(() => {
      mintSpy.mockRestore();
    });

    it.each([
      ['ApiV3IssueRepository', MockedApiV3IssueRepository],
      ['RestIssueRepository', MockedRestIssueRepository],
      [
        'ApiV3CheerioRestIssueRepository',
        MockedApiV3CheerioRestIssueRepository,
      ],
    ])(
      'hands %s a read token source that yields the App tokens in the order minted',
      async (_name, MockedClass) => {
        mintSpy.mockResolvedValue(['app-a', 'app-b']);
        jest.mocked(fs.readFileSync).mockReturnValue(
          YAML.stringify({
            ...validConfig,
            githubAppPrivateKeyPaths: appPrivateKeyPaths,
          }),
        );
        const handler = new GetStoryObjectMapUseCaseHandler();
        await handler.handle('config.yml', false);

        const readTokenSources = readTokenSourcesOf(MockedClass.mock.calls);
        expect(readTokenSources).toHaveLength(1);
        expect(
          await Promise.all(
            readTokenSources.map((readTokenSource) => readTokenSource()),
          ),
        ).toEqual([['app-a', 'app-b']]);
        expect(mintSpy).toHaveBeenCalledWith(appPrivateKeyPaths);
      },
    );

    it('keeps the manager token only and mints nothing when no App key path is configured', async () => {
      const handler = new GetStoryObjectMapUseCaseHandler();
      await handler.handle('config.yml', false);

      expect(mintSpy).not.toHaveBeenCalled();
      for (const MockedClass of [
        MockedApiV3IssueRepository,
        MockedRestIssueRepository,
        MockedApiV3CheerioRestIssueRepository,
      ]) {
        expect(MockedClass.mock.calls[0]).toContain('test-token');
        const readTokenSources = readTokenSourcesOf(MockedClass.mock.calls);
        expect(
          await Promise.all(
            readTokenSources.map((readTokenSource) => readTokenSource()),
          ),
        ).toEqual(readTokenSources.map(() => []));
      }
    });
  });
});
