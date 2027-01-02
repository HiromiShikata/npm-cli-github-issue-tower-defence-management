import { runWithoutRateLimitWait } from '../../../../../../repositories/issue/githubRateLimitWaitPolicy';
import { ConsoleV2InvalidProjectCodeError } from '../repository/consoleV2ProjectStorePath';
import { GitHubRateLimitError } from '../../../../../../repositories/issue/githubRateLimitRetry';
import type { ConsoleChangeLogReadResult } from '../../domain/consoleChangeLog';
import type { ConsoleProjectPreparationLimit } from '../../domain/consoleProjectPreparationLimit';
import type { ConsoleChangeLogReadChangesAfterResult } from '../../usecase/consoleChangeLogReadChangesAfter';
import type { ConsoleChangeLogReadFullSnapshotResult } from '../../usecase/consoleChangeLogReadFullSnapshot';
import type { ConsoleOperationApplyResult } from '../../usecase/consoleOperationApply';
import type { ConsoleProjectItemDetailReadResult } from '../../usecase/consoleProjectItemDetailRead';
import {
  consoleV2AccessTokenMatches,
  consoleV2AccessTokenPresented,
} from './consoleV2AccessToken';
import { consoleV2AttachmentMediaResponse } from './consoleV2AttachmentMedia';
import { consoleV2CursorParse } from './consoleV2Cursor';
import {
  type ConsoleV2RepositoryTokenResolver,
  type ConsoleV2UpstreamFetch,
  defaultConsoleV2UpstreamFetch,
} from './consoleV2GitHubUpstream';
import {
  consoleV2ChangeEntryDtoOf,
  consoleV2ChangesBodyOf,
  consoleV2ProjectItemDetailDtoOf,
  consoleV2ProjectsBodyOf,
  consoleV2SnapshotBodyOf,
} from './consoleV2HttpDto';
import type {
  ConsoleV2HttpRequest,
  ConsoleV2HttpResponse,
} from './consoleV2HttpRequest';
import { consoleV2ImageProxyResponse } from './consoleV2ImageProxy';
import {
  type ConsoleV2LocalAttachmentReader,
  consoleV2LocalAttachmentResponse,
} from './consoleV2LocalAttachment';
import { parseConsoleOperationRequestBody } from './consoleV2OperationRequest';
import {
  consoleV2SseGeneratedFrame,
  consoleV2SsePatchFrame,
  consoleV2SseResyncFrame,
} from './consoleV2SseFrame';

export type ConsoleV2HttpHandlerDependencies = {
  accessToken: string;
  issueOperationsEnabled?: boolean;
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
  readProjectItemDetail?: (
    projectCode: string,
    projectItemId: string,
  ) => Promise<ConsoleProjectItemDetailReadResult>;
  operationApply?: (
    projectCode: string,
    operation: import('../../domain/consoleOperation').ConsoleOperation,
  ) => Promise<ConsoleOperationApplyResult>;
  readProjectPreparationLimits?: () => Promise<
    ConsoleProjectPreparationLimit[]
  >;
  resolveRepositoryToken?: ConsoleV2RepositoryTokenResolver;
  fetchUpstream?: ConsoleV2UpstreamFetch;
  readLocalAttachment?: ConsoleV2LocalAttachmentReader;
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
):
  | {
      projectCode: string;
      route: 'changes' | 'snapshot' | 'stream' | 'operations';
    }
  | { projectCode: string; projectItemId: string; route: 'detail' }
  | null => {
  const pathParts = request.url.pathname.split('/');
  if (
    pathParts.length === 5 &&
    pathParts[1] === 'v2' &&
    pathParts[2] === 'api' &&
    (pathParts[4] === 'changes' ||
      pathParts[4] === 'snapshot' ||
      pathParts[4] === 'stream' ||
      pathParts[4] === 'operations')
  )
    return { projectCode: pathParts[3], route: pathParts[4] };
  if (
    pathParts.length === 8 &&
    pathParts[1] === 'v2' &&
    pathParts[2] === 'api' &&
    pathParts[3] === 'projects' &&
    pathParts[5] === 'items' &&
    pathParts[7] === 'detail' &&
    pathParts[4] !== ''
  )
    return {
      projectCode: pathParts[4],
      projectItemId: pathParts[6],
      route: 'detail',
    };
  if (
    pathParts.length !== 6 ||
    pathParts[1] !== 'v2' ||
    pathParts[2] !== 'api' ||
    pathParts[3] !== 'projects'
  )
    return null;
  const route = pathParts[5];
  if (
    route !== 'changes' &&
    route !== 'snapshot' &&
    route !== 'stream' &&
    route !== 'operations'
  )
    return null;
  return { projectCode: pathParts[4], route };
};

const consoleV2ResultError = (
  result:
    | ConsoleChangeLogReadResult
    | ConsoleChangeLogReadChangesAfterResult
    | { kind: 'unknownProject' },
): ConsoleV2HttpResponse | null => {
  if (result.kind === 'unknownProject')
    return consoleV2Error('unknownProject', 404);
  if (result.kind === 'invalidCursorRevision')
    return consoleV2Error('invalidCursor', 400);
  if (
    result.kind === 'invalidRetainedEntryLimit' ||
    result.kind === 'recordedStateMissing'
  )
    return consoleV2Error('internal', 500);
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

      if (request.url.pathname === '/v2/api/projects') {
        if (request.method !== 'GET')
          return consoleV2Error('methodNotAllowed', 405);
        if (dependencies.readProjectPreparationLimits === undefined)
          return consoleV2Error('notFound', 404);
        try {
          return consoleV2Json(
            200,
            consoleV2ProjectsBodyOf(
              await dependencies.readProjectPreparationLimits(),
            ),
          );
        } catch (error) {
          return consoleV2InternalError(dependencies, error);
        }
      }

      const mediaRoute = consoleV2MediaRouteOf(request);
      if (mediaRoute !== null) {
        if (request.method !== 'GET')
          return consoleV2Error('methodNotAllowed', 405);
        return consoleV2MediaRouteResponse(dependencies, request, mediaRoute);
      }

      const projectRoute = consoleV2ProjectRouteOf(request);
      if (projectRoute === null) return consoleV2Error('notFound', 404);
      if (projectRoute.route === 'operations') {
        if (request.method !== 'POST')
          return consoleV2Error('methodNotAllowed', 405);
        if (dependencies.operationApply === undefined)
          return consoleV2Error('methodNotAllowed', 405);
        const operation = parseConsoleOperationRequestBody(
          request.body ?? '',
          request.headers['idempotency-key'] ?? null,
        );
        if (operation === null) return consoleV2Error('invalidOperation', 400);
        if (
          dependencies.issueOperationsEnabled !== true &&
          (operation.kind === 'IssueRename' ||
            operation.kind === 'IssueBodyUpdate' ||
            operation.kind === 'IssueCommentBodyUpdate')
        )
          return consoleV2Json(501, {
            kind: 'unsupportedKind',
            operationKind: operation.kind,
          });
        try {
          const apply = dependencies.operationApply;
          const result = await runWithoutRateLimitWait(() =>
            apply(projectRoute.projectCode, operation),
          );
          if (result.kind === 'retryable') return consoleV2Json(503, result);
          if (result.kind === 'operationIdConflict')
            return consoleV2Json(409, result);
          if (result.kind === 'unknownProject')
            return consoleV2Json(404, result);
          if (result.kind === 'unsupportedKind')
            return consoleV2Json(501, result);
          return consoleV2Json(200, result);
        } catch (error) {
          if (error instanceof ConsoleV2InvalidProjectCodeError)
            return consoleV2Error('invalidProjectCode', 400);
          return consoleV2InternalError(dependencies, error);
        }
      }
      if (request.method !== 'GET')
        return consoleV2Error('methodNotAllowed', 405);

      if (projectRoute.route === 'detail') {
        try {
          const result =
            dependencies.readProjectItemDetail === undefined
              ? { kind: 'unknownProject' as const }
              : await dependencies.readProjectItemDetail(
                  projectRoute.projectCode,
                  decodeURIComponent(projectRoute.projectItemId),
                );
          if (result.kind === 'unknownProject')
            return consoleV2Error('unknownProject', 404);
          if (result.kind === 'unknownItem')
            return consoleV2Error('unknownItem', 404);
          return consoleV2Json(
            200,
            consoleV2ProjectItemDetailDtoOf(result.detail, {
              issueOperationsEnabled:
                dependencies.issueOperationsEnabled === true,
            }),
          );
        } catch (error) {
          if (error instanceof GitHubRateLimitError)
            return consoleV2Error('rateLimit', 429);
          dependencies.logError(error);
          return consoleV2Error('badGateway', 502);
        }
      }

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
          if (
            result.kind === 'invalidRetainedEntryLimit' ||
            result.kind === 'recordedStateMissing'
          ) {
            return consoleV2InternalError(dependencies, result);
          }
          if (
            result.kind !== 'upToDate' &&
            result.kind !== 'changes' &&
            result.kind !== 'fullResyncRequired'
          ) {
            return consoleV2InternalError(dependencies, result);
          }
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
        return consoleV2InternalError(dependencies, error);
      }
      const initialError = consoleV2ResultError(initialResult);
      if (initialError !== null) return initialError;

      return {
        kind: 'eventStream',
        statusCode: 200,
        start: async (write, signal) => {
          let currentRevision = cursor.revision;
          let result: ConsoleChangeLogReadChangesAfterResult = initialResult;
          try {
            while (!signal.aborted) {
              if (result.kind === 'fullResyncRequired') {
                write(
                  consoleV2SseResyncFrame(result.latestRevision, result.reason),
                );
                return;
              }
              if (
                (result.kind === 'upToDate' || result.kind === 'changes') &&
                result.generatedAt !== undefined
              ) {
                write(consoleV2SseGeneratedFrame(result.generatedAt));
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
              if (
                result.kind !== 'upToDate' &&
                result.kind !== 'changes' &&
                result.kind !== 'fullResyncRequired'
              ) {
                dependencies.logError(
                  new Error(`console V2 change stream stopped: ${result.kind}`),
                );
                return;
              }
            }
          } catch (error) {
            dependencies.logError(error);
          }
        },
      };
    }
    return consoleV2Error('notFound', 404);
  };

type ConsoleV2MediaRoute = 'attachment-local' | 'img' | 'media';

const consoleV2MediaRouteOf = (
  request: ConsoleV2HttpRequest,
): ConsoleV2MediaRoute | null => {
  switch (request.url.pathname) {
    case '/v2/api/attachment-local':
      return 'attachment-local';
    case '/v2/api/img':
      return 'img';
    case '/v2/api/media':
      return 'media';
    default:
      return null;
  }
};

const consoleV2MediaRouteResponse = async (
  dependencies: ConsoleV2HttpHandlerDependencies,
  request: ConsoleV2HttpRequest,
  route: ConsoleV2MediaRoute,
): Promise<ConsoleV2HttpResponse> => {
  const searchParams = request.url.searchParams;
  const fetchUpstream =
    dependencies.fetchUpstream ?? defaultConsoleV2UpstreamFetch;
  const url = searchParams.get('url') ?? '';
  const itemUrl = searchParams.get('itemUrl') ?? '';
  try {
    if (route === 'attachment-local')
      return await consoleV2LocalAttachmentResponse(
        searchParams.get('id'),
        dependencies.readLocalAttachment,
      );
    if (route === 'img')
      return await consoleV2ImageProxyResponse({
        url,
        itemUrl,
        resolveToken: dependencies.resolveRepositoryToken,
        fetchUpstream,
      });
    return await consoleV2AttachmentMediaResponse({
      url,
      itemUrl,
      range: request.headers.range,
      resolveToken: dependencies.resolveRepositoryToken,
      fetchUpstream,
    });
  } catch (error) {
    return consoleV2InternalError(dependencies, error);
  }
};
