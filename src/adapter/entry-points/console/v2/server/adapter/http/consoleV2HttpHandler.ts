import { ConsoleV2InvalidProjectCodeError } from '../repository/consoleV2ProjectStorePath';
import type { ConsoleChangeLogReadResult } from '../../domain/consoleChangeLog';
import type { ConsoleChangeLogReadChangesAfterResult } from '../../usecase/consoleChangeLogReadChangesAfter';
import type { ConsoleChangeLogReadFullSnapshotResult } from '../../usecase/consoleChangeLogReadFullSnapshot';
import {
  consoleV2AccessTokenMatches,
  consoleV2AccessTokenPresented,
} from './consoleV2AccessToken';
import { consoleV2CursorParse } from './consoleV2Cursor';
import {
  consoleV2ChangesBodyOf,
  consoleV2ChangeEntryDtoOf,
  consoleV2SnapshotBodyOf,
} from './consoleV2HttpDto';
import type {
  ConsoleV2HttpRequest,
  ConsoleV2HttpResponse,
} from './consoleV2HttpRequest';
import {
  consoleV2SsePatchFrame,
  consoleV2SseResyncFrame,
} from './consoleV2SseFrame';

export type ConsoleV2HttpHandlerDependencies = {
  accessToken: string;
  readChangesAfter: (
    projectCode: string,
    cursorRevision: number,
  ) => Promise<ConsoleChangeLogReadChangesAfterResult>;
  readFullSnapshot: (
    projectCode: string,
  ) => Promise<ConsoleChangeLogReadFullSnapshotResult>;
  streamPollIntervalMilliseconds: number;
  waitMilliseconds: (
    milliseconds: number,
    signal: AbortSignal,
  ) => Promise<void>;
  logError: (error: unknown) => void;
};

const consoleV2Json = (
  statusCode: number,
  body: unknown,
): ConsoleV2HttpResponse => ({ kind: 'json', statusCode, body });
const consoleV2Error = (
  error: string,
  statusCode: number,
): ConsoleV2HttpResponse => consoleV2Json(statusCode, { error });
const consoleV2InternalError = (
  dependencies: ConsoleV2HttpHandlerDependencies,
  error: unknown,
): ConsoleV2HttpResponse => {
  dependencies.logError(error);
  return consoleV2Error('internal', 500);
};

const consoleV2ProjectRouteOf = (
  request: ConsoleV2HttpRequest,
): { projectCode: string; route: 'changes' | 'snapshot' | 'stream' } | null => {
  const pathParts = request.url.pathname.split('/');
  if (
    pathParts.length === 5 &&
    pathParts[1] === 'v2' &&
    pathParts[2] === 'api' &&
    (pathParts[4] === 'changes' ||
      pathParts[4] === 'snapshot' ||
      pathParts[4] === 'stream')
  )
    return { projectCode: pathParts[3], route: pathParts[4] };
  if (
    pathParts.length !== 6 ||
    pathParts[1] !== 'v2' ||
    pathParts[2] !== 'api' ||
    pathParts[3] !== 'projects'
  )
    return null;
  const route = pathParts[5];
  if (route !== 'changes' && route !== 'snapshot' && route !== 'stream')
    return null;
  return { projectCode: pathParts[4], route };
};

const consoleV2ResultError = (
  result: ConsoleChangeLogReadResult | { kind: 'unknownProject' },
): ConsoleV2HttpResponse | null => {
  if (result.kind === 'unknownProject')
    return consoleV2Error('unknownProject', 404);
  if (result.kind === 'invalidCursorRevision')
    return consoleV2Error('invalidCursor', 400);
  return null;
};

export const createConsoleV2HttpHandler =
  (dependencies: ConsoleV2HttpHandlerDependencies) =>
  async (request: ConsoleV2HttpRequest): Promise<ConsoleV2HttpResponse> => {
    if (request.url.pathname.startsWith('/v2/api/')) {
      if (
        !consoleV2AccessTokenMatches(
          dependencies.accessToken,
          consoleV2AccessTokenPresented(request),
        )
      )
        return consoleV2Json(401, 'Unauthorized');

      const projectRoute = consoleV2ProjectRouteOf(request);
      if (projectRoute === null) return consoleV2Error('notFound', 404);
      if (request.method !== 'GET')
        return consoleV2Error('methodNotAllowed', 405);

      if (projectRoute.route === 'changes') {
        const cursor = consoleV2CursorParse(
          request.url.searchParams.get('cursor'),
        );
        if (cursor.kind === 'invalid')
          return consoleV2Error('invalidCursor', 400);
        try {
          const result = await dependencies.readChangesAfter(
            projectRoute.projectCode,
            cursor.revision,
          );
          if (result.kind === 'unknownProject')
            return consoleV2Error('unknownProject', 404);
          if (result.kind === 'invalidCursorRevision')
            return consoleV2Error('invalidCursor', 400);
          return consoleV2Json(200, consoleV2ChangesBodyOf(result));
        } catch (error) {
          if (error instanceof ConsoleV2InvalidProjectCodeError)
            return consoleV2Error('invalidProjectCode', 400);
          return consoleV2InternalError(dependencies, error);
        }
      }

      if (projectRoute.route === 'snapshot') {
        try {
          const result = await dependencies.readFullSnapshot(
            projectRoute.projectCode,
          );
          if (result.kind === 'unknownProject')
            return consoleV2Error('unknownProject', 404);
          if (result.kind !== 'snapshot')
            return consoleV2InternalError(dependencies, result);
          return consoleV2Json(200, consoleV2SnapshotBodyOf(result));
        } catch (error) {
          if (error instanceof ConsoleV2InvalidProjectCodeError)
            return consoleV2Error('invalidProjectCode', 400);
          return consoleV2InternalError(dependencies, error);
        }
      }

      const lastEventId = request.headers['last-event-id'];
      const cursor = consoleV2CursorParse(
        lastEventId !== undefined
          ? lastEventId
          : request.url.searchParams.get('cursor'),
      );
      if (cursor.kind === 'invalid')
        return consoleV2Error('invalidCursor', 400);
      let initialResult: ConsoleChangeLogReadChangesAfterResult;
      try {
        initialResult = await dependencies.readChangesAfter(
          projectRoute.projectCode,
          cursor.revision,
        );
      } catch (error) {
        if (error instanceof ConsoleV2InvalidProjectCodeError)
          return consoleV2Error('invalidProjectCode', 400);
        return {
          kind: 'eventStream',
          statusCode: 200,
          start: async () => {
            dependencies.logError(error);
          },
        };
      }
      const initialError = consoleV2ResultError(initialResult);
      if (initialError !== null) return initialError;

      return {
        kind: 'eventStream',
        statusCode: 200,
        start: async (write, signal) => {
          let currentRevision = cursor.revision;
          let result: ConsoleChangeLogReadChangesAfterResult = initialResult;
          let hasPolled = false;
          try {
            while (!signal.aborted) {
              if (hasPolled && result.kind === 'upToDate') return;
              if (result.kind === 'fullResyncRequired') {
                write(
                  consoleV2SseResyncFrame(result.latestRevision, result.reason),
                );
                return;
              }
              if (result.kind === 'changes') {
                for (const entry of result.entries)
                  write(
                    consoleV2SsePatchFrame(consoleV2ChangeEntryDtoOf(entry)),
                  );
                currentRevision = result.latestRevision;
              }
              await dependencies.waitMilliseconds(
                dependencies.streamPollIntervalMilliseconds,
                signal,
              );
              if (signal.aborted) return;
              result = await dependencies.readChangesAfter(
                projectRoute.projectCode,
                currentRevision,
              );
              hasPolled = true;
              if (
                result.kind === 'unknownProject' ||
                result.kind === 'invalidCursorRevision'
              )
                return;
            }
          } catch (error) {
            dependencies.logError(error);
          }
        },
      };
    }
    return consoleV2Error('notFound', 404);
  };
