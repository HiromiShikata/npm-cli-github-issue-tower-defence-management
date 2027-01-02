import fs from 'fs';
import YAML from 'yaml';
import { isRecord } from '../../../domain/usecases/isRecord';
import { resolveAllowedIssueAuthors } from '../../../domain/usecases/resolveAllowedIssueAuthors';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import { GitHubIssueCommentRepository } from '../../repositories/GitHubIssueCommentRepository';
import { GitHubRecentCommentListingRepository } from '../../repositories/GitHubRecentCommentListingRepository';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import {
  noReadTokens,
  ReadTokenSource,
} from '../../repositories/BaseGitHubRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { SystemDateRepository } from '../../repositories/SystemDateRepository';
import { ConsoleAgentCommentWakeProject } from '../handlers/consoleAgentCommentWake';
import { normalizeAllowedIssueAuthors } from '../handlers/normalizeAllowedIssueAuthors';
import { consoleListsProjectConfigPath } from './consoleListsProjectSettings';

type WakeProjectSettings =
  | { kind: 'disabled' }
  | { kind: 'enabled'; allowedIssueAuthors: string[] | null };

type ProjectConfigParseResult =
  { kind: 'parsed'; value: unknown } | { kind: 'unparsable'; reason: string };

const projectConfigParse = (content: string): ProjectConfigParseResult => {
  const lineCounter = new YAML.LineCounter();
  try {
    return {
      kind: 'parsed',
      value: YAML.parse(content, { prettyErrors: false, lineCounter }),
    };
  } catch (error) {
    if (!(error instanceof YAML.YAMLParseError))
      return { kind: 'unparsable', reason: 'YAML parse failure' };
    const { line, col } = lineCounter.linePos(error.pos[0]);
    return {
      kind: 'unparsable',
      reason: `YAML parse failure ${error.code} at line ${line}, column ${col}`,
    };
  }
};

const wakeProjectSettingsRead = (
  configFilePath: string,
): WakeProjectSettings => {
  const result = projectConfigParse(fs.readFileSync(configFilePath, 'utf-8'));
  if (result.kind === 'unparsable')
    throw new Error(`${result.reason} in ${configFilePath}`);
  const parsed = result.value;
  if (!isRecord(parsed))
    throw new Error(`configuration is not a mapping in ${configFilePath}`);
  if (parsed.disabled) return { kind: 'disabled' };
  const { startPreparation } = parsed;
  return {
    kind: 'enabled',
    allowedIssueAuthors: resolveAllowedIssueAuthors({
      topLevel: normalizeAllowedIssueAuthors(parsed.allowedIssueAuthors),
      startPreparation: isRecord(startPreparation)
        ? normalizeAllowedIssueAuthors(startPreparation.allowedIssueAuthors)
        : null,
    }),
  };
};

const wakeProjectBuild = (params: {
  projectName: string;
  projectUrl: string;
  token: string;
  allowedIssueAuthors: string[] | null;
  localStorageRepository: LocalStorageRepository;
  logError: (message: string) => void;
  readTokenSource?: ReadTokenSource;
}): ConsoleAgentCommentWakeProject => {
  const { projectName, projectUrl, token, localStorageRepository } = params;
  const cache = new LocalStorageCacheRepository(
    localStorageRepository,
    projectCacheDirectory(projectName),
  );
  const repositoryParams = [localStorageRepository, token] as const;
  const projectRepository = new GraphqlProjectRepository(
    ...repositoryParams,
    cache,
  );
  const issueRepository = new ApiV3CheerioRestIssueRepository(
    new ApiV3IssueRepository(...repositoryParams),
    new RestIssueRepository(...repositoryParams),
    new GraphqlProjectItemRepository(...repositoryParams),
    cache,
    projectRepository,
    new SystemDateRepository(),
    ...repositoryParams,
  );
  const boardCacheRepository = new ProjectIssuesCacheRepository(cache);
  let resolvedProjectId: string | null = null;
  let isMissingBoardCacheLogged = false;
  return {
    projectName,
    readBoard: async () => {
      if (resolvedProjectId === null) {
        resolvedProjectId =
          await projectRepository.findProjectIdByUrl(projectUrl);
        if (resolvedProjectId === null)
          throw new Error(`project not found: ${projectUrl}`);
      }
      const cached = await boardCacheRepository.read(resolvedProjectId);
      if (cached === null) {
        if (!isMissingBoardCacheLogged)
          params.logError(
            `[${projectName}] agent comment wake check waits for the board cache of ${projectUrl}`,
          );
        isMissingBoardCacheLogged = true;
        return null;
      }
      isMissingBoardCacheLogged = false;
      return { project: cached.project, issues: cached.issues };
    },
    listRecentComments: new GitHubRecentCommentListingRepository(
      token,
      undefined,
      params.readTokenSource ?? noReadTokens,
    ).listRecentComments,
    allowedIssueAuthors: params.allowedIssueAuthors,
    issueRepository,
    issueCommentRepository: new GitHubIssueCommentRepository(
      token,
      cache,
      undefined,
      params.readTokenSource ?? noReadTokens,
    ),
  };
};

export const consoleAgentCommentWakeProjectsBuild = (params: {
  consoleProjects: Record<string, string> | null;
  consoleGithubTokens: Record<string, string> | null;
  consoleProjectConfigDirectory: string | null;
  defaultToken: string;
  localStorageRepository: LocalStorageRepository;
  logError: (message: string) => void;
  readTokenSource?: ReadTokenSource;
}): ConsoleAgentCommentWakeProject[] =>
  Object.entries(params.consoleProjects ?? {}).flatMap(
    ([projectName, projectUrl]) => {
      try {
        if (params.consoleProjectConfigDirectory === null)
          throw new Error('consoleProjectConfigDirectory is not set');
        const settings = wakeProjectSettingsRead(
          consoleListsProjectConfigPath(
            params.consoleProjectConfigDirectory,
            projectName,
          ),
        );
        if (settings.kind === 'disabled') return [];
        return [
          wakeProjectBuild({
            projectName,
            projectUrl,
            token:
              params.consoleGithubTokens?.[projectName]?.trim() ||
              params.defaultToken,
            allowedIssueAuthors: settings.allowedIssueAuthors,
            localStorageRepository: params.localStorageRepository,
            logError: params.logError,
            readTokenSource: params.readTokenSource,
          }),
        ];
      } catch (error) {
        params.logError(
          `[${projectName}] agent comment wake check is not started: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
    },
  );
