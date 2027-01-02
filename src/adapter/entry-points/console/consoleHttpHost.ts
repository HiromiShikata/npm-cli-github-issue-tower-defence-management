import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  handleConsoleV2NodeHttpRequest,
  consoleV2WaitMilliseconds,
} from './v2/server/adapter/http/consoleV2NodeHttpServer';
import { createConsoleV2UiStaticListener } from './v2/server/adapter/http/consoleV2UiStatic';
import { createNodeFsConsoleChangeLogRepository } from './v2/server/adapter/repository/nodeFsConsoleChangeLogRepository';
import { createNodeFsConsoleDurableFileSystem } from './v2/server/adapter/repository/nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleProjectItemRecordRepository } from './v2/server/adapter/repository/nodeFsConsoleProjectItemRecordRepository';
import { createNodeFsConsoleStoryRecordRepository } from './v2/server/adapter/repository/nodeFsConsoleStoryRecordRepository';
import { createNodeFsConsoleProjectRecordRepository } from './v2/server/adapter/repository/nodeFsConsoleProjectRecordRepository';
import { createLocalStorageCacheConsoleProjectItemSource } from './v2/server/adapter/repository/localStorageCacheConsoleProjectItemSource';
import { consoleChangeLogReadChangesAfter } from './v2/server/usecase/consoleChangeLogReadChangesAfter';
import { consoleChangeLogReadFullSnapshot } from './v2/server/usecase/consoleChangeLogReadFullSnapshot';
import { createConsoleV2HttpHandler as createHandler } from './v2/server/adapter/http/consoleV2HttpHandler';
import type { ConsoleV2RepositoryTokenResolver } from './v2/server/adapter/http/consoleV2GitHubUpstream';
import type { ConsoleV2LocalAttachmentReader } from './v2/server/adapter/http/consoleV2LocalAttachment';
import { consoleProjectItemDetailRead } from './v2/server/usecase/consoleProjectItemDetailRead';
import { consoleOperationApply } from './v2/server/usecase/consoleOperationApply';
import { consoleOperationDispatcher } from './v2/server/usecase/consoleOperationDispatcher';
import { githubConsoleOperationKindApplierFactories } from './v2/server/adapter/repository/githubConsoleOperationKindApplierFactories';
import { createNodeFsConsoleOperationLedgerRepository } from './v2/server/adapter/repository/nodeFsConsoleOperationLedgerRepository';
import { createTdpmCacheConsoleProjectItemLocator } from './v2/server/adapter/repository/tdpmCacheConsoleProjectItemLocator';
import { createTdpmConsoleProjectSettingsReader } from './v2/server/adapter/repository/tdpmConsoleProjectSettingsReader';
import { createTdpmCacheConsoleProjectPreparationLimitSource } from './v2/server/adapter/repository/tdpmCacheConsoleProjectPreparationLimitSource';
import { consoleProjectPreparationLimitList } from './v2/server/usecase/consoleProjectPreparationLimitList';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import type { Project } from '../../../domain/entities/Project';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { fetchProjectReadmeWithCache } from '../cli/projectConfig';
import type { ConsoleGithubTokenResolver } from './consoleGithubTokenResolver';
import type { IssueAttachmentRepository } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';

const repositoryTokenResolverOf = (
  resolveGithubToken: ((repositoryOwner: string) => string) | null,
): ConsoleV2RepositoryTokenResolver | undefined =>
  resolveGithubToken === null
    ? undefined
    : (owner) => resolveGithubToken(owner);

export type ConsoleHttpRequestListener = (
  request: http.IncomingMessage,
  response: http.ServerResponse,
) => void;

export const consoleHttpRequestPathIsV2 = (pathname: string): boolean =>
  pathname === '/v2' || pathname.startsWith('/v2/');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

type ConsoleV2HostInput = {
  handleV1?: ConsoleHttpRequestListener;
  projectIssuesCacheRepository?: Pick<ProjectIssuesCacheRepository, 'read'>;
  projectIssuesCacheRepositoryResolver?: (
    pjcode: string,
  ) => Pick<ProjectIssuesCacheRepository, 'read'>;
  v2: {
    accessToken: string;
    changeLogBaseDirectory: string | null;
    consoleDataOutputDir?: string | null;
    uiDistDir: string;
    logError: (error: unknown) => void;
    readLocalAttachment?: ConsoleV2LocalAttachmentReader;
    resolveProjectId?: (projectCode: string) => Promise<string | null>;
    resolveProject?: (projectCode: string) => Promise<Project | null>;
    listProjectCodes?: () => Promise<string[]>;
    consoleProjectConfigDirectory?: string | null;
    resolveGithubToken?: ConsoleGithubTokenResolver | null;
    resolveProjectRepository?:
      | ((
          projectUrl: string,
        ) => Pick<ProjectRepository, 'updateStoryList' | 'getProject'>)
      | null;
    resolveUnqueuedProjectRepository?:
      | ((
          projectUrl: string,
        ) => Pick<ProjectRepository, 'updateStoryList' | 'getProject'>)
      | null;
    resolveContentRepository?: (url: string) => IssueRepository;
    resolveUnqueuedContentRepository?: (url: string) => IssueRepository;
    issueRepository?: IssueRepository | null;
    issueOperationsEnabled?: boolean;
    attachmentRepository?: IssueAttachmentRepository;
    isRepositoryConfigured?: (owner: string, repository: string) => boolean;
    writeLogLine?: (line: string) => void;
    now?: () => Date;
  };
};

export const createConsoleHttpRequestListenerWithProjectIssuesCache = (
  input: ConsoleV2HostInput,
): ConsoleHttpRequestListener => {
  const projectIssuesCacheRepositoryByProjectId = new Map<
    string,
    Pick<ProjectIssuesCacheRepository, 'read'>
  >();
  const resolveProjectId = async (projectCode: string) => {
    const projectId = (await input.v2.resolveProjectId?.(projectCode)) ?? null;
    if (
      projectId !== null &&
      input.projectIssuesCacheRepositoryResolver !== undefined
    ) {
      projectIssuesCacheRepositoryByProjectId.set(
        projectId,
        input.projectIssuesCacheRepositoryResolver(projectCode),
      );
    }
    return projectId;
  };
  const changeLogRepository =
    input.v2.changeLogBaseDirectory === null
      ? null
      : createNodeFsConsoleChangeLogRepository({
          baseDirectory: input.v2.changeLogBaseDirectory,
          fileSystem: createNodeFsConsoleDurableFileSystem(),
        });
  const projectIssuesCacheReader = {
    read: async (projectId: string) => {
      const existing = projectIssuesCacheRepositoryByProjectId.get(projectId);
      const repository = existing ?? input.projectIssuesCacheRepository;
      if (repository === undefined) return null;
      if (existing === undefined) {
        projectIssuesCacheRepositoryByProjectId.set(projectId, repository);
      }
      const cached = await repository.read(projectId);
      if (cached === null) return null;
      const itemUpdatedAtByItemId = {
        ...cached.itemUpdatedAtByItemId,
      };
      for (const issue of cached.issues) {
        itemUpdatedAtByItemId[issue.itemId] ??= cached.lastFetchedAt;
      }
      return { ...cached, itemUpdatedAtByItemId };
    },
  };
  const settingsReader = createTdpmConsoleProjectSettingsReader({
    consoleProjectConfigDirectory:
      input.v2.consoleProjectConfigDirectory ?? null,
    resolveGithubToken: input.v2.resolveGithubToken ?? null,
    readmeCacheOf: (pjcode) =>
      new LocalStorageCacheRepository(
        new LocalStorageRepository(),
        projectCacheDirectory(pjcode),
      ),
    fetchReadme: fetchProjectReadmeWithCache,
  });
  const projectItemSource = createLocalStorageCacheConsoleProjectItemSource({
    projectIssuesCacheReader,
    resolveProjectId,
    settingsReader,
  });
  const resolveUnqueuedContentRepository =
    input.v2.resolveUnqueuedContentRepository;
  const resolveContentRepository = (url: string): IssueRepository =>
    input.v2.resolveContentRepository?.(url) ??
    input.v2.issueRepository ??
    (() => {
      throw new Error('Issue repository is unavailable');
    })();
  const projectItemLocator = createTdpmCacheConsoleProjectItemLocator({
    resolveProjectId,
    projectIssuesCacheReader,
  });
  const createOperationApply = ():
    ReturnType<typeof consoleOperationApply> | undefined => {
    if (
      changeLogRepository === null ||
      input.v2.changeLogBaseDirectory === null ||
      input.v2.resolveProject === undefined ||
      resolveUnqueuedContentRepository === undefined ||
      input.v2.writeLogLine === undefined ||
      input.v2.now === undefined
    )
      return undefined;
    const resolveProject = input.v2.resolveProject;
    const changeLogBaseDirectory = input.v2.changeLogBaseDirectory;
    const writeLogLine = input.v2.writeLogLine;
    const now = input.v2.now;
    const operationLedgerRepository =
      createNodeFsConsoleOperationLedgerRepository({
        baseDirectory: changeLogBaseDirectory,
        fileSystem: createNodeFsConsoleDurableFileSystem(),
      });
    return consoleOperationApply({
      operationApplier: consoleOperationDispatcher(
        input.v2.isRepositoryConfigured === undefined ||
          input.v2.attachmentRepository === undefined
          ? []
          : githubConsoleOperationKindApplierFactories.map((factory) =>
              factory({
                resolveProject,
                resolveContentRepository: resolveUnqueuedContentRepository,
                resolveProjectRepository:
                  input.v2.resolveUnqueuedProjectRepository ?? null,
                projectItemLocator,
                attachmentRepository: input.v2.attachmentRepository,
                operationLedgerRepository,
                isRepositoryConfigured: input.v2.isRepositoryConfigured,
                writeLogLine,
                logError: input.v2.logError,
                now,
              }),
            ),
      ),
      operationLedgerRepository,
      projectItemSource,
      changeLogRepository,
    });
  };
  const appendDependencies =
    changeLogRepository === null || input.v2.changeLogBaseDirectory === null
      ? null
      : {
          changeLogRepository,
          projectItemRecordRepository:
            createNodeFsConsoleProjectItemRecordRepository({
              baseDirectory: input.v2.changeLogBaseDirectory,
              fileSystem: createNodeFsConsoleDurableFileSystem(),
            }),
          storyRecordRepository: createNodeFsConsoleStoryRecordRepository({
            baseDirectory: input.v2.changeLogBaseDirectory,
            fileSystem: createNodeFsConsoleDurableFileSystem(),
          }),
          projectRecordRepository: createNodeFsConsoleProjectRecordRepository({
            baseDirectory: input.v2.changeLogBaseDirectory,
            fileSystem: createNodeFsConsoleDurableFileSystem(),
          }),
          projectItemSource,
        };
  const readChangesAfter =
    appendDependencies === null
      ? async () => ({ kind: 'unknownProject' as const })
      : consoleChangeLogReadChangesAfter(appendDependencies, 1000);
  const readFullSnapshot =
    appendDependencies === null
      ? async () => ({ kind: 'unknownProject' as const })
      : consoleChangeLogReadFullSnapshot(appendDependencies, 1000);
  const readDefaultNameWithOwner = (projectCode: string): string | null => {
    if (
      input.v2.consoleDataOutputDir === undefined ||
      input.v2.consoleDataOutputDir === null
    )
      return null;
    try {
      const raw: unknown = JSON.parse(
        fs.readFileSync(
          path.join(
            input.v2.consoleDataOutputDir,
            projectCode,
            'stories',
            'list.json',
          ),
          'utf-8',
        ),
      );
      return isRecord(raw) &&
        typeof raw.defaultNameWithOwner === 'string' &&
        raw.defaultNameWithOwner.length > 0
        ? raw.defaultNameWithOwner
        : null;
    } catch (error: unknown) {
      if (!(isRecord(error) && error.code === 'ENOENT')) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        console.error(
          `[console-v2] failed to read stories cache for project ${projectCode}: ${errorMessage}`,
        );
      }
      return null;
    }
  };
  const readFullSnapshotWithDefault = async (projectCode: string) => {
    const result = await readFullSnapshot(projectCode);
    return result.kind === 'snapshot'
      ? {
          ...result,
          defaultNameWithOwner: readDefaultNameWithOwner(projectCode),
        }
      : result;
  };
  const v2Handler = createHandler({
    accessToken: input.v2.accessToken,
    resolveRepositoryToken: repositoryTokenResolverOf(
      input.v2.resolveGithubToken ?? null,
    ),
    readChangesAfter,
    readFullSnapshot: readFullSnapshotWithDefault,
    streamPollIntervalMilliseconds: 1000,
    waitMilliseconds: consoleV2WaitMilliseconds,
    logError: input.v2.logError,
    readProjectItemDetail: async (projectCode, projectItemId) => {
      const result = await consoleProjectItemDetailRead({
        projectItemLocator,
        resolveContentRepository,
      })(projectCode, projectItemId);
      return result.kind === 'found'
        ? {
            ...result,
            detail: {
              ...result.detail,
              issueOperationsEnabled: input.v2.issueOperationsEnabled,
            },
          }
        : result;
    },
    readLocalAttachment: input.v2.readLocalAttachment,
    operationApply: createOperationApply(),
    ...(input.v2.listProjectCodes === undefined ||
    input.v2.resolveProject === undefined
      ? {}
      : {
          readProjectPreparationLimits: consoleProjectPreparationLimitList({
            projectPreparationLimitSource:
              createTdpmCacheConsoleProjectPreparationLimitSource({
                listProjectCodes: input.v2.listProjectCodes,
                resolveProjectUrl: async (pjcode) =>
                  (await input.v2.resolveProject?.(pjcode))?.url ?? null,
                settingsReader,
              }),
          }),
        }),
  });
  const v2UiListener = createConsoleV2UiStaticListener({
    uiDistDir: input.v2.uiDistDir,
  });
  return createConsoleHttpRequestListenerCore({
    handleV1: input.handleV1,
    accessToken: input.v2.accessToken,
    v2Handler,
    v2UiListener,
    logError: input.v2.logError,
  });
};

const createConsoleHttpRequestListenerCore =
  (input: {
    handleV1: ConsoleHttpRequestListener | undefined;
    accessToken: string;
    v2Handler: ReturnType<typeof createHandler>;
    v2UiListener: ConsoleHttpRequestListener;
    logError: (error: unknown) => void;
  }): ConsoleHttpRequestListener =>
  (request, response) => {
    let requestPath: string;
    try {
      requestPath = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      if (input.handleV1 === undefined) {
        response.writeHead(500);
        response.end();
        return;
      }
      input.handleV1(request, response);
      return;
    }
    if (!consoleHttpRequestPathIsV2(requestPath)) {
      if (input.handleV1 === undefined) {
        response.writeHead(500);
        response.end();
        return;
      }
      input.handleV1(request, response);
      return;
    }
    if (requestPath.startsWith('/v2/api/')) {
      void handleConsoleV2NodeHttpRequest(
        {
          handle: input.v2Handler,
          logError: input.logError,
          accessToken: input.accessToken,
        },
        request,
        response,
      );
      return;
    }
    input.v2UiListener(request, response);
  };

export const createConsoleHttpRequestListener = (input: {
  handleV1?: ConsoleHttpRequestListener;
  v2: {
    accessToken: string;
    changeLogBaseDirectory: string | null;
    consoleDataOutputDir?: string | null;
    uiDistDir: string;
    logError: (error: unknown) => void;
    readLocalAttachment?: ConsoleV2LocalAttachmentReader;
    projectIssuesCacheRepository?: Pick<ProjectIssuesCacheRepository, 'read'>;
    projectIssuesCacheRepositoryResolver?: (
      pjcode: string,
    ) => Pick<ProjectIssuesCacheRepository, 'read'>;
    resolveProjectId?: (projectCode: string) => Promise<string | null>;
    resolveProject?: (projectCode: string) => Promise<Project | null>;
    listProjectCodes?: () => Promise<string[]>;
    consoleProjectConfigDirectory?: string | null;
    resolveGithubToken?: ConsoleGithubTokenResolver | null;
    resolveProjectRepository?:
      | ((
          projectUrl: string,
        ) => Pick<ProjectRepository, 'updateStoryList' | 'getProject'>)
      | null;
    resolveUnqueuedProjectRepository?:
      | ((
          projectUrl: string,
        ) => Pick<ProjectRepository, 'updateStoryList' | 'getProject'>)
      | null;
    resolveContentRepository?: (url: string) => IssueRepository;
    resolveUnqueuedContentRepository?: (url: string) => IssueRepository;
    issueRepository?: IssueRepository | null;
    issueOperationsEnabled?: boolean;
    attachmentRepository?: IssueAttachmentRepository;
    isRepositoryConfigured?: (owner: string, repository: string) => boolean;
    writeLogLine?: (line: string) => void;
    now?: () => Date;
  };
}): ConsoleHttpRequestListener => {
  if (
    input.v2.projectIssuesCacheRepository === undefined &&
    input.v2.projectIssuesCacheRepositoryResolver === undefined
  ) {
    return createConsoleHttpRequestListenerCore({
      handleV1: input.handleV1,
      accessToken: input.v2.accessToken,
      v2Handler: createHandler({
        accessToken: input.v2.accessToken,
        resolveRepositoryToken: repositoryTokenResolverOf(
          input.v2.resolveGithubToken ?? null,
        ),
        readChangesAfter: async () => ({ kind: 'unknownProject' as const }),
        readFullSnapshot: async () => ({ kind: 'unknownProject' as const }),
        streamPollIntervalMilliseconds: 1000,
        waitMilliseconds: consoleV2WaitMilliseconds,
        logError: input.v2.logError,
        readLocalAttachment: input.v2.readLocalAttachment,
      }),
      v2UiListener: createConsoleV2UiStaticListener({
        uiDistDir: input.v2.uiDistDir,
      }),
      logError: input.v2.logError,
    });
  }
  return createConsoleHttpRequestListenerWithProjectIssuesCache({
    handleV1: input.handleV1,
    projectIssuesCacheRepository: input.v2.projectIssuesCacheRepository,
    projectIssuesCacheRepositoryResolver:
      input.v2.projectIssuesCacheRepositoryResolver,
    v2: input.v2,
  });
};
