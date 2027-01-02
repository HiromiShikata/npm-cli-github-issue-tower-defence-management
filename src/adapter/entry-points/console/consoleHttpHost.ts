import * as http from 'node:http';
import {
  readBoundedRequestBody,
  type BoundedRequestBody,
} from '../../http/boundedRequestBody';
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
import {
  githubConsoleIssueOperationKindApplierFactories,
  githubConsoleProjectOperationKindApplierFactories,
} from './v2/server/adapter/repository/githubConsoleOperationKindApplierFactories';
import { createNodeFsConsoleOperationLedgerRepository } from './v2/server/adapter/repository/nodeFsConsoleOperationLedgerRepository';
import { createTdpmCacheConsoleProjectItemLocator } from './v2/server/adapter/repository/tdpmCacheConsoleProjectItemLocator';
import { createTdpmConsoleProjectSettingsReader } from './v2/server/adapter/repository/tdpmConsoleProjectSettingsReader';
import { createTdpmCacheConsoleProjectPreparationLimitSource } from './v2/server/adapter/repository/tdpmCacheConsoleProjectPreparationLimitSource';
import { consoleProjectPreparationLimitList } from './v2/server/usecase/consoleProjectPreparationLimitList';
import { createGithubProjectReadmeGateway } from './v2/server/adapter/repository/githubConsoleProjectOperationApplier';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import type { Project } from '../../../domain/entities/Project';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { fetchProjectReadmeWithCache } from '../cli/projectConfig';
import type { ConsoleGithubTokenResolver } from './consoleGithubTokenResolver';
import type { ConsoleProjectOperationReadmeGateway } from './v2/server/adapter/repository/githubConsoleOperationApplierContext';
import { createConsoleV2TimerSettingsStore } from './v2/server/adapter/repository/consoleV2TimerSettingsStore';
import {
  consoleV2StoryWriteTurn,
  runConsoleV2StoryWriteExclusively,
  type ConsoleV2StoryWriteTurn,
} from './v2/server/adapter/repository/consoleV2StoryWriteQueue';
import type { IssueAttachmentRepository } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';

const repositoryTokenResolverOf = (
  resolveGithubToken: ((repositoryOwner: string) => string) | null,
): ConsoleV2RepositoryTokenResolver | undefined =>
  resolveGithubToken === null
    ? undefined
    : (owner) => resolveGithubToken(owner);
export { createConsoleV2StoryWriteTurn } from './v2/server/adapter/repository/consoleV2StoryWriteQueue';

export type ConsoleHttpRequestListener = (
  request: http.IncomingMessage,
  response: http.ServerResponse,
) => void;

export const consoleHttpRequestPathIsV2 = (pathname: string): boolean =>
  pathname === '/v2' || pathname.startsWith('/v2/');

const consoleV1StoryRequestPaths: ReadonlySet<string> = new Set([
  '/api/addstory',
  '/api/deletestory',
  '/api/renamestory',
  '/api/reorderstory',
  '/api/sortstoriesbycolor',
  '/api/storycolor',
  '/api/storydescription',
]);

const v1StoryAnswerOf = (
  body: string | Buffer | Uint8Array | undefined,
): { actionId: string } | null => {
  if (body === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body).toString('utf8'));
  } catch {
    return null;
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    !('ok' in parsed) ||
    !('state' in parsed) ||
    !('actionId' in parsed) ||
    parsed.ok !== true ||
    parsed.state !== 'in_progress' ||
    typeof parsed.actionId !== 'string'
  )
    return null;
  return { actionId: parsed.actionId };
};

type ConsoleV2HostInput = {
  handleV1?: ConsoleHttpRequestListener;
  projectIssuesCacheRepository?: Pick<ProjectIssuesCacheRepository, 'read'>;
  projectIssuesCacheRepositoryResolver?: (
    pjcode: string,
  ) => Pick<ProjectIssuesCacheRepository, 'read'>;
  v2: {
    accessToken: string;
    v2ProjectOperationWritesEnabled?: boolean;
    changeLogBaseDirectory: string | null;
    uiDistDir: string;
    logError: (error: unknown) => void;
    readLocalAttachment?: ConsoleV2LocalAttachmentReader;
    readV1ActionState?: (actionId: string) => Promise<string | null>;
    repositoryNameWithOwner?: string;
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
    isProjectCodeConfigured?: (projectCode: string) => boolean;
    projectReadmeGateway?: ConsoleProjectOperationReadmeGateway;
    consoleDataOutputDir?: string | null;
  };
};

export const createConsoleHttpRequestListenerWithProjectIssuesCache = (
  input: ConsoleV2HostInput,
): ConsoleHttpRequestListener => {
  if (
    input.v2.v2ProjectOperationWritesEnabled === true &&
    (typeof input.v2.repositoryNameWithOwner !== 'string' ||
      input.v2.repositoryNameWithOwner.trim() === '')
  )
    throw new Error('repository name with owner is required');
  const repositoryNameWithOwner = input.v2.repositoryNameWithOwner ?? '';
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
    const issueOperationKindApplierEnabled =
      input.v2.isRepositoryConfigured !== undefined &&
      input.v2.attachmentRepository !== undefined;
    return consoleOperationApply({
      operationApplier: consoleOperationDispatcher(
        [
          ...(input.v2.v2ProjectOperationWritesEnabled === true
            ? githubConsoleProjectOperationKindApplierFactories
            : []),
          ...(issueOperationKindApplierEnabled
            ? githubConsoleIssueOperationKindApplierFactories
            : []),
        ].map((factory) =>
          factory({
            resolveProject,
            repositoryNameWithOwner,
            isProjectCodeConfigured: input.v2.isProjectCodeConfigured,
            projectReadmeGateway:
              input.v2.projectReadmeGateway ??
              (input.v2.resolveGithubToken === undefined ||
              input.v2.resolveGithubToken === null
                ? undefined
                : createGithubProjectReadmeGateway(
                    (owner) =>
                      input.v2.resolveGithubToken?.(owner) ??
                      (() => {
                        throw new Error('GitHub token is unavailable');
                      })(),
                  )),
            timerSettingsStore: createConsoleV2TimerSettingsStore(
              input.v2.consoleDataOutputDir,
            ),
            runStoryWriteExclusively: runConsoleV2StoryWriteExclusively,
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
    v2Handler,
    v2UiListener,
    logError: input.v2.logError,
    readV1ActionState: input.v2.readV1ActionState,
    storyWriteTurn:
      input.v2.v2ProjectOperationWritesEnabled === true
        ? consoleV2StoryWriteTurn
        : null,
  });
};

export const createConsoleHttpRequestListenerCore =
  (input: {
    handleV1: ConsoleHttpRequestListener | undefined;
    accessToken: string;
    v2Handler: ReturnType<typeof createHandler>;
    v2UiListener: ConsoleHttpRequestListener;
    logError: (error: unknown) => void;
    readV1ActionState?: (actionId: string) => Promise<string | null>;
    storyWriteTurn: ConsoleV2StoryWriteTurn | null;
  }): ConsoleHttpRequestListener =>
  (request, response) => {
    const handleV1Request = (
      requestPath: string | null,
      handleV1: ConsoleHttpRequestListener,
    ): void => {
      if (
        input.storyWriteTurn === null ||
        requestPath === null ||
        !consoleV1StoryRequestPaths.has(requestPath)
      ) {
        handleV1(request, response);
        return;
      }
      let bodyResult: Promise<BoundedRequestBody | null> | undefined;
      let admittedSynchronously = false;
      const run = (
        release: () => void,
        handledRequest: http.IncomingMessage,
      ): void => {
        let responseBody: string | Buffer | Uint8Array | undefined;
        let finished = false;
        const originalEnd = response.end.bind(response);
        const releaseAfterActionFinished = (): void => {
          if (finished) return;
          finished = true;
          const answer = v1StoryAnswerOf(responseBody);
          if (answer === null || input.readV1ActionState === undefined) {
            release();
            return;
          }
          const readUntilFinished = async (): Promise<void> => {
            try {
              while (
                (await input.readV1ActionState?.(answer.actionId)) ===
                'in_progress'
              )
                await new Promise<void>((resolve) => setTimeout(resolve, 25));
            } catch (error) {
              input.logError(error);
            }
            release();
          };
          void readUntilFinished();
        };
        const capturingEnd = (
          chunk?: unknown,
          ...args: unknown[]
        ): http.ServerResponse => {
          if (
            typeof chunk === 'string' ||
            Buffer.isBuffer(chunk) ||
            chunk instanceof Uint8Array
          )
            responseBody = chunk;
          Reflect.apply(originalEnd, response, [chunk, ...args]);
          releaseAfterActionFinished();
          return response;
        };
        Object.defineProperty(response, 'end', {
          value: capturingEnd,
          configurable: true,
          writable: true,
        });
        try {
          handleV1(handledRequest, response);
        } catch (error) {
          release();
          throw error;
        }
      };
      const admit = (release: () => void): void => {
        if (bodyResult === undefined) {
          run(release, request);
          return;
        }
        void bodyResult
          .then((body) => {
            if (body === null) {
              release();
              return;
            }
            if (!body.ok) {
              if (response.req?.httpVersionMajor !== 2)
                response.setHeader('Connection', 'close');
              response.writeHead(413, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              });
              response.end(
                JSON.stringify({ error: 'request body is too large' }),
              );
              release();
              return;
            }
            const bufferedRequest = new http.IncomingMessage(request.socket);
            bufferedRequest.method = request.method;
            bufferedRequest.url = request.url;
            bufferedRequest.headers = { ...request.headers };
            bufferedRequest.httpVersion = request.httpVersion;
            bufferedRequest.complete = true;
            bufferedRequest.push(Buffer.from(body.raw));
            bufferedRequest.push(null);
            run(release, bufferedRequest);
          })
          .catch((error: unknown) => {
            input.logError(error);
            if (response.headersSent) response.end();
            else {
              response.writeHead(500, {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'no-store',
              });
              response.end('Internal Server Error');
            }
            release();
          });
      };
      input.storyWriteTurn.runV1StoryRequest((release) => {
        admittedSynchronously = true;
        admit(release);
      });
      if (!admittedSynchronously)
        bodyResult = readBoundedRequestBody(request)
          .then((body) =>
            request.destroyed && !request.complete ? null : body,
          )
          .catch(() => null);
    };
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
      handleV1Request(requestPath, input.handleV1);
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
    v2ProjectOperationWritesEnabled?: boolean;
    changeLogBaseDirectory: string | null;
    uiDistDir: string;
    logError: (error: unknown) => void;
    readLocalAttachment?: ConsoleV2LocalAttachmentReader;
    readV1ActionState?: (actionId: string) => Promise<string | null>;
    repositoryNameWithOwner?: string;
    isProjectCodeConfigured?: (projectCode: string) => boolean;
    projectReadmeGateway?: ConsoleProjectOperationReadmeGateway;
    consoleDataOutputDir?: string | null;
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
    input.v2.v2ProjectOperationWritesEnabled === true &&
    (typeof input.v2.repositoryNameWithOwner !== 'string' ||
      input.v2.repositoryNameWithOwner.trim() === '')
  )
    throw new Error('repository name with owner is required');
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
      storyWriteTurn: null,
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
