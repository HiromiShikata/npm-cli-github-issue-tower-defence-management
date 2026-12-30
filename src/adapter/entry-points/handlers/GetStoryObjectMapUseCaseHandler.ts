import {
  ConsoleStatusChangeSettings,
  createConsoleStatusChangeNotifier,
} from '../../repositories/HttpConsoleStatusChangeNotifier';
import YAML from 'yaml';
import fs from 'fs';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { createGithubAppReadTokenSource } from '../cli/githubAppTokenMinter';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { SystemDateRepository } from '../../repositories/SystemDateRepository';
import { Issue } from '../../../domain/entities/Issue';
import { Project } from '../../../domain/entities/Project';

import { GetStoryObjectMapUseCase } from '../../../domain/usecases/GetStoryObjectMapUseCase';
import { StoryObjectMap } from '../../../domain/entities/StoryObjectMap';

const githubAppPrivateKeyPathsOf = (input: unknown): string[] => {
  if (
    typeof input !== 'object' ||
    input === null ||
    !('githubAppPrivateKeyPaths' in input) ||
    input.githubAppPrivateKeyPaths === undefined
  )
    return [];
  const paths = input.githubAppPrivateKeyPaths;
  if (
    Array.isArray(paths) &&
    paths.every((path): path is string => typeof path === 'string')
  )
    return paths;
  throw new Error(
    'githubAppPrivateKeyPaths must be a list of GitHub App private key file paths',
  );
};

const consoleStatusChangeSettingsOf = (
  input: object,
): ConsoleStatusChangeSettings => ({
  inTmuxConsoleBaseUrl:
    'inTmuxConsoleBaseUrl' in input &&
    typeof input.inTmuxConsoleBaseUrl === 'string'
      ? input.inTmuxConsoleBaseUrl
      : null,
  inTmuxConsoleToken:
    'inTmuxConsoleToken' in input &&
    typeof input.inTmuxConsoleToken === 'string'
      ? input.inTmuxConsoleToken
      : null,
});

export class GetStoryObjectMapUseCaseHandler {
  handle = async (
    configFilePath: string,
    _verbose: boolean,
  ): Promise<{
    project: Project;
    issues: Issue[];
    cacheUsed: boolean;
    storyObjectMap: StoryObjectMap;
  }> => {
    const configFileContent = fs.readFileSync(configFilePath, 'utf8');
    const input: unknown = YAML.parse(configFileContent);
    type inputType = Parameters<GetStoryObjectMapUseCase['run']>[0] & {
      projectName: string;
      credentials: {
        bot: {
          github: {
            token: string;
          };
        };
      };
    };

    const isInputType = (v: unknown): v is inputType => {
      if (typeof v !== 'object' || v === null) return false;
      if (!('projectName' in v) || typeof v.projectName !== 'string')
        return false;
      if (
        !('credentials' in v) ||
        typeof v.credentials !== 'object' ||
        v.credentials === null
      )
        return false;
      const credentials = v.credentials;
      if (
        !('bot' in credentials) ||
        typeof credentials.bot !== 'object' ||
        credentials.bot === null
      )
        return false;
      const bot = credentials.bot;
      if (
        !('github' in bot) ||
        typeof bot.github !== 'object' ||
        bot.github === null
      )
        return false;
      const github = bot.github;
      if (!('token' in github) || typeof github.token !== 'string')
        return false;
      return true;
    };

    const missingOrInvalidFieldPaths = (v: unknown): string[] => {
      const paths: string[] = [];
      if (!(
        typeof v === 'object' &&
        v !== null &&
        'projectName' in v &&
        typeof v.projectName === 'string'
      )) {
        paths.push('projectName');
      }
      const credentials =
        typeof v === 'object' && v !== null && 'credentials' in v
          ? v.credentials
          : null;
      const bot =
        typeof credentials === 'object' &&
        credentials !== null &&
        'bot' in credentials
          ? credentials.bot
          : null;
      const botGithub =
        typeof bot === 'object' && bot !== null && 'github' in bot
          ? bot.github
          : null;
      if (!(
        typeof botGithub === 'object' &&
        botGithub !== null &&
        'token' in botGithub &&
        typeof botGithub.token === 'string'
      )) {
        paths.push('credentials.bot.github.token');
      }
      return paths;
    };

    if (!isInputType(input)) {
      throw new Error(
        `Invalid input: required fields are missing or invalid: ${missingOrInvalidFieldPaths(input).join(', ')}`,
      );
    }
    const localStorageRepository = new LocalStorageRepository();
    const cachePath = projectCacheDirectory(input.projectName);
    const localStorageCacheRepository = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );
    const githubRepositoryParams: readonly [LocalStorageRepository, string] = [
      localStorageRepository,
      input.credentials.bot.github.token,
    ];
    const readTokenSource = createGithubAppReadTokenSource(
      githubAppPrivateKeyPathsOf(input),
    );
    const projectRepository = {
      ...new GraphqlProjectRepository(
        ...githubRepositoryParams,
        localStorageCacheRepository,
      ),
    };
    const apiV3IssueRepository = new ApiV3IssueRepository(
      ...githubRepositoryParams,
      readTokenSource,
    );
    const restIssueRepository = new RestIssueRepository(
      ...githubRepositoryParams,
      readTokenSource,
    );
    const graphqlProjectItemRepository = new GraphqlProjectItemRepository(
      ...githubRepositoryParams,
    );
    const issueRepository = new ApiV3CheerioRestIssueRepository(
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      new SystemDateRepository(),
      ...githubRepositoryParams,
      undefined,
      readTokenSource,
      createConsoleStatusChangeNotifier(consoleStatusChangeSettingsOf(input)),
    );

    const getStoryObjectMapUseCase = new GetStoryObjectMapUseCase(
      projectRepository,
      issueRepository,
    );

    return await getStoryObjectMapUseCase.run(input);
  };
}
