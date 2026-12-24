import * as http from 'node:http';
import {
  handleConsoleV2NodeHttpRequest,
  consoleV2WaitMilliseconds,
} from './v2/server/adapter/http/consoleV2NodeHttpServer';
import { createConsoleV2UiStaticListener } from './v2/server/adapter/http/consoleV2UiStatic';
import { createNodeFsConsoleChangeLogRepository } from './v2/server/adapter/repository/nodeFsConsoleChangeLogRepository';
import { createNodeFsConsoleDurableFileSystem } from './v2/server/adapter/repository/nodeFsConsoleDurableFileSystem';
import { createNodeFsConsoleProjectItemRecordRepository } from './v2/server/adapter/repository/nodeFsConsoleProjectItemRecordRepository';
import { consoleChangeLogReadChangesAfter } from './v2/server/usecase/consoleChangeLogReadChangesAfter';
import { consoleChangeLogReadFullSnapshot } from './v2/server/usecase/consoleChangeLogReadFullSnapshot';
import { createConsoleV2HttpHandler as createHandler } from './v2/server/adapter/http/consoleV2HttpHandler';

export type ConsoleHttpRequestListener = (
  request: http.IncomingMessage,
  response: http.ServerResponse,
) => void;

export const consoleHttpRequestPathIsV2 = (pathname: string): boolean =>
  pathname === '/v2' || pathname.startsWith('/v2/');

export const createConsoleHttpRequestListener = (input: {
  handleV1?: ConsoleHttpRequestListener;
  v2: {
    accessToken: string;
    changeLogBaseDirectory: string | null;
    uiDistDir: string;
    logError: (error: unknown) => void;
  };
}): ConsoleHttpRequestListener => {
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
  let readFullSnapshot;
  if (
    changeLogRepository === null ||
    input.v2.changeLogBaseDirectory === null
  ) {
    readFullSnapshot = async () => ({ kind: 'unknownProject' as const });
  } else {
    const projectItemRecordRepository =
      createNodeFsConsoleProjectItemRecordRepository({
        baseDirectory: input.v2.changeLogBaseDirectory,
        fileSystem: createNodeFsConsoleDurableFileSystem(),
      });
    readFullSnapshot = consoleChangeLogReadFullSnapshot(
      {
        changeLogRepository,
        projectItemRecordRepository,
        projectItemSource: {
          readCurrent: async (projectCode: string) => {
            const projectItems =
              await projectItemRecordRepository.load(projectCode);
            return projectItems === undefined
              ? { kind: 'unknownProject' as const }
              : { kind: 'found' as const, projectItems };
          },
        },
      },
      1000,
    );
  }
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
  return (request, response) => {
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
        { handle: v2Handler, logError: input.v2.logError },
        request,
        response,
      );
      return;
    }
    v2UiListener(request, response);
  };
};
