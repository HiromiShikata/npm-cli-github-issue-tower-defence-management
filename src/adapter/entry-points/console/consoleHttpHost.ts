import * as http from 'node:http';
import {
  handleConsoleV2NodeHttpRequest,
  consoleV2WaitMilliseconds,
} from './v2/server/adapter/http/consoleV2NodeHttpServer';
import { createConsoleV2UiStaticListener } from './v2/server/adapter/http/consoleV2UiStatic';
import { createNodeFsConsoleChangeLogRepository } from './v2/server/adapter/repository/nodeFsConsoleChangeLogRepository';
import { createNodeFsConsoleDurableFileSystem } from './v2/server/adapter/repository/nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleProjectItemRecordRepository } from './v2/server/adapter/repository/nodeFsConsoleProjectItemRecordRepository';
import { createNodeFsConsoleStoryRecordRepository } from './v2/server/adapter/repository/nodeFsConsoleStoryRecordRepository';
import { createLocalStorageCacheConsoleProjectItemSource } from './v2/server/adapter/repository/localStorageCacheConsoleProjectItemSource';
import type { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { consoleChangeLogReadChangesAfter } from './v2/server/usecase/consoleChangeLogReadChangesAfter';
import { consoleChangeLogReadFullSnapshot } from './v2/server/usecase/consoleChangeLogReadFullSnapshot';
import { createConsoleV2HttpHandler as createHandler } from './v2/server/adapter/http/consoleV2HttpHandler';

export type ConsoleHttpRequestListener = (
  request: http.IncomingMessage,
  response: http.ServerResponse,
) => void;

export const consoleHttpRequestPathIsV2 = (pathname: string): boolean =>
  pathname === '/v2' || pathname.startsWith('/v2/');

type ConsoleV2HostInput = {
  projectIssuesCacheRepository: Pick<ProjectIssuesCacheRepository, 'read'>;
  v2: {
    accessToken: string;
    changeLogBaseDirectory: string | null;
    uiDistDir: string;
    logError: (error: unknown) => void;
  };
};

export const createConsoleHttpRequestListenerWithProjectIssuesCache = (
  input: ConsoleV2HostInput,
): ConsoleHttpRequestListener => {
  const changeLogRepository =
    input.v2.changeLogBaseDirectory === null
      ? null
      : createNodeFsConsoleChangeLogRepository({
          baseDirectory: input.v2.changeLogBaseDirectory,
          fileSystem: createNodeFsConsoleDurableFileSystem(),
        });
  const readChangesAfter =
    changeLogRepository === null
      ? async () => ({ kind: 'unknownProject' as const })
      : consoleChangeLogReadChangesAfter({ changeLogRepository });
  const readFullSnapshot =
    changeLogRepository === null || input.v2.changeLogBaseDirectory === null
      ? async () => ({ kind: 'unknownProject' as const })
      : consoleChangeLogReadFullSnapshot(
          {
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
            projectItemSource: createLocalStorageCacheConsoleProjectItemSource({
              projectIssuesCacheReader: {
                read: async (projectId) => {
                  const cached =
                    await input.projectIssuesCacheRepository.read(projectId);
                  if (cached === null) return null;
                  const itemUpdatedAtByItemId = {
                    ...cached.itemUpdatedAtByItemId,
                  };
                  for (const issue of cached.issues) {
                    itemUpdatedAtByItemId[issue.itemId] ??=
                      cached.lastFetchedAt;
                  }
                  return { ...cached, itemUpdatedAtByItemId };
                },
              },
              resolveProjectId: async (projectCode) => projectCode,
            }),
          },
          1000,
        );
  const v2Handler = createHandler({
    accessToken: input.v2.accessToken,
    readChangesAfter,
    readFullSnapshot,
    streamPollIntervalMilliseconds: 1000,
    waitMilliseconds: consoleV2WaitMilliseconds,
    logError: input.v2.logError,
  });
  const v2UiListener = createConsoleV2UiStaticListener({
    uiDistDir: input.v2.uiDistDir,
  });
  return createConsoleHttpRequestListenerCore({
    handleV1: undefined,
    v2Handler,
    v2UiListener,
    logError: input.v2.logError,
  });
};

const createConsoleHttpRequestListenerCore =
  (input: {
    handleV1: ConsoleHttpRequestListener | undefined;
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
        { handle: input.v2Handler, logError: input.logError },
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
    uiDistDir: string;
    logError: (error: unknown) => void;
    projectIssuesCacheRepository?: Pick<ProjectIssuesCacheRepository, 'read'>;
  };
}): ConsoleHttpRequestListener => {
  if (input.v2.projectIssuesCacheRepository === undefined) {
    return createConsoleHttpRequestListenerCore({
      handleV1: input.handleV1,
      v2Handler: createHandler({
        accessToken: input.v2.accessToken,
        readChangesAfter: async () => ({ kind: 'unknownProject' as const }),
        readFullSnapshot: async () => ({ kind: 'unknownProject' as const }),
        streamPollIntervalMilliseconds: 1000,
        waitMilliseconds: consoleV2WaitMilliseconds,
        logError: input.v2.logError,
      }),
      v2UiListener: createConsoleV2UiStaticListener({
        uiDistDir: input.v2.uiDistDir,
      }),
      logError: input.v2.logError,
    });
  }
  const cacheListener = createConsoleHttpRequestListenerWithProjectIssuesCache({
    projectIssuesCacheRepository: input.v2.projectIssuesCacheRepository,
    v2: input.v2,
  });
  return (request, response) => {
    if (input.handleV1 !== undefined) {
      const requestPath = new URL(request.url ?? '/', 'http://localhost')
        .pathname;
      if (!consoleHttpRequestPathIsV2(requestPath)) {
        input.handleV1(request, response);
        return;
      }
    }
    cacheListener(request, response);
  };
};
