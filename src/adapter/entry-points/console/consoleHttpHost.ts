import * as http from 'node:http';
import { sha256Hex } from './consoleAccessTokenReplacementRecord';
import { consoleV2AccessTokensPresented } from './v2/server/adapter/http/consoleV2AccessToken';
import type { ConsoleV2HttpRequest } from './v2/server/adapter/http/consoleV2HttpRequest';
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

type ConsoleV2HostInput = {
  handleV1?: ConsoleHttpRequestListener;
  projectIssuesCacheRepository?: Pick<ProjectIssuesCacheRepository, 'read'>;
  projectIssuesCacheRepositoryResolver?: (
    pjcode: string,
  ) => Pick<ProjectIssuesCacheRepository, 'read'>;
  v2: {
    accessToken: string;
    revokedAccessTokenSha256s?: readonly string[];
    authorizeAccessToken?: (request: ConsoleV2HttpRequest) => boolean;
    changeLogBaseDirectory: string | null;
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
  const v2Handler = createHandler({
    accessToken: input.v2.accessToken,
    resolveRepositoryToken: repositoryTokenResolverOf(
      input.v2.resolveGithubToken ?? null,
    ),
    revokedAccessTokenSha256s: input.v2.revokedAccessTokenSha256s ?? [],
    authorizeAccessToken: input.v2.authorizeAccessToken,
    readChangesAfter,
    readFullSnapshot,
    streamPollIntervalMilliseconds: 1000,
    waitMilliseconds: consoleV2WaitMilliseconds,
    logError: input.v2.logError,
    readLocalAttachment: input.v2.readLocalAttachment,
    readProjectItemDetail: consoleProjectItemDetailRead({
      projectItemLocator,
      resolveContentRepository,
    }),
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
    revokedAccessTokenSha256s: input.v2.revokedAccessTokenSha256s ?? [],
    authorizeAccessToken: input.v2.authorizeAccessToken,
    v2Handler,
    v2UiListener,
    logError: input.v2.logError,
  });
};

const createConsoleHttpRequestListenerCore =
  (input: {
    handleV1: ConsoleHttpRequestListener | undefined;
    accessToken: string;
    revokedAccessTokenSha256s: readonly string[];
    authorizeAccessToken?: (request: ConsoleV2HttpRequest) => boolean;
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
          revokedAccessTokenSha256s: input.revokedAccessTokenSha256s,
          authorizeAccessToken: input.authorizeAccessToken,
        },
        request,
        response,
      );
      return;
    }
    input.v2UiListener(request, response);
  };

type ConsoleRevocationGateRequest = {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
};

type ConsoleRevocationGateResponse = {
  writeHead: (statusCode: number, headers: Record<string, string>) => unknown;
  end: (body: string) => unknown;
};

export const rejectRevokedConsoleV2Requests =
  <
    Request extends ConsoleRevocationGateRequest,
    Response extends ConsoleRevocationGateResponse,
  >(
    revokedSha256s: readonly string[],
    handle: (request: Request, response: Response) => void,
  ) =>
  (request: Request, response: Response): void => {
    let url: URL;
    try {
      url = new URL(
        request.url ?? '/',
        `http://${request.headers.host ?? 'localhost'}`,
      );
    } catch {
      handle(request, response);
      return;
    }
    if (url.pathname.startsWith('/v2/api/')) {
      const headers: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(request.headers))
        headers[name] = Array.isArray(value) ? value.join(', ') : value;
      const presentedTokens = consoleV2AccessTokensPresented({
        method: request.method ?? 'GET',
        url,
        headers,
      });
      if (
        presentedTokens.length > 0 &&
        presentedTokens.every((token) =>
          revokedSha256s.includes(sha256Hex(token)),
        )
      ) {
        response.writeHead(401, {
          'content-type': 'text/plain; charset=utf-8',
        });
        response.end('Unauthorized');
        return;
      }
    }
    handle(request, response);
  };

const createConsoleHttpRequestListenerWithoutRevocationGate = (input: {
  handleV1?: ConsoleHttpRequestListener;
  v2: {
    accessToken: string;
    revokedAccessTokenSha256s?: readonly string[];
    authorizeAccessToken?: (request: ConsoleV2HttpRequest) => boolean;
    changeLogBaseDirectory: string | null;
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
      revokedAccessTokenSha256s: input.v2.revokedAccessTokenSha256s ?? [],
      authorizeAccessToken: input.v2.authorizeAccessToken,
      v2Handler: createHandler({
        accessToken: input.v2.accessToken,
        resolveRepositoryToken: repositoryTokenResolverOf(
          input.v2.resolveGithubToken ?? null,
        ),
        revokedAccessTokenSha256s: input.v2.revokedAccessTokenSha256s ?? [],
        authorizeAccessToken: input.v2.authorizeAccessToken,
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

export const createConsoleHttpRequestListener = (
  input: Parameters<
    typeof createConsoleHttpRequestListenerWithoutRevocationGate
  >[0],
): ConsoleHttpRequestListener =>
  rejectRevokedConsoleV2Requests(
    input.v2.revokedAccessTokenSha256s ?? [],
    createConsoleHttpRequestListenerWithoutRevocationGate(input),
  );
