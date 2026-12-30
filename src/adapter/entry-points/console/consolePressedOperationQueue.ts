import { AsyncLocalStorage } from 'node:async_hooks';
import { buildConsoleOperationMarker } from '../../../domain/usecases/consoleOperationMarker';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createNonOverlappingRunner,
  createFileRateLimitWriteQueue,
  resendQueuedRateLimitWrites,
  RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import {
  githubRateLimitResetAt,
  isGitHubRateLimitError,
} from '../../repositories/issue/githubRateLimitRetry';
import { runWithoutRateLimitWait } from '../../repositories/issue/githubRateLimitWaitPolicy';
import {
  runWithWriteJournal,
  UnknownConsoleWriteOutcomeError,
  type ConsoleAttemptedWrite,
  type ConsoleCompletedWrite,
} from '../../repositories/issue/consoleOperationWriteJournal';

export type ConsoleOperationResponse = {
  statusCode: number;
  body: unknown;
  backgroundTask?: Promise<void>;
};

type ConsolePressedOperation = {
  requestPath: string;
  body: Record<string, unknown>;
  acceptedAt: string;
  completedWrites: ConsoleCompletedWrite[];
  attemptedWrites: ConsoleAttemptedWrite[];
  failed?: boolean;
};

type ConsoleOperationDispatch = (
  requestPath: string,
  body: Record<string, unknown>,
) => Promise<ConsoleOperationResponse>;

type MarkerScope = { actionId: string; counts: Map<string, number> };
const markerScope = new AsyncLocalStorage<MarkerScope>();

export const withConsoleOperationMarkers = <T extends object>(
  repository: T,
): T =>
  new Proxy(repository, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof property !== 'string' || typeof value !== 'function')
        return value;
      const bodyIndex =
        property === 'createPullRequestReviewComment'
          ? 4
          : property === 'requestChangesWithInlineComment'
            ? 2
            : property === 'createComment' || property === 'createCommentByUrl'
              ? 1
              : -1;
      if (bodyIndex < 0 && property !== 'approvePullRequest') return value;
      return (...args: unknown[]) => {
        const scope = markerScope.getStore();
        if (scope !== undefined) {
          const index = scope.counts.get(property) ?? 0;
          scope.counts.set(property, index + 1);
          const marker = buildConsoleOperationMarker(
            scope.actionId,
            `${property}#${index}`,
          );
          if (property === 'approvePullRequest') {
            args[1] ??= null;
            args[2] =
              typeof args[2] === 'string' ? `${args[2]}\n${marker}` : marker;
          } else if (typeof args[bodyIndex] === 'string') {
            args[bodyIndex] = `${args[bodyIndex]}\n${marker}`;
          }
        }
        const result: unknown = Reflect.apply(value, target, args);
        return result;
      };
    },
  });

const dispatchWithJournal = (
  operation: ConsolePressedOperation,
  dispatch: ConsoleOperationDispatch,
  onRecorded: () => Promise<void>,
  now: () => Date,
): Promise<ConsoleOperationResponse> =>
  runWithoutRateLimitWait(() =>
    runWithWriteJournal(
      {
        acceptedAt: operation.acceptedAt,
        completed: operation.completedWrites,
        attempted: operation.attemptedWrites,
        now,
        onRecorded,
        onAttempted: () => onRecorded(),
      },
      () => {
        const actionId = operation.body.actionId;
        return typeof actionId === 'string' && actionId.length > 0
          ? markerScope.run({ actionId, counts: new Map() }, () =>
              dispatch(operation.requestPath, operation.body),
            )
          : dispatch(operation.requestPath, operation.body);
      },
    ),
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCompletedWrite = (value: unknown): value is ConsoleCompletedWrite =>
  isRecord(value) &&
  typeof value.method === 'string' &&
  typeof value.argsJson === 'string';

const isAttemptedWrite = (value: unknown): value is ConsoleAttemptedWrite =>
  isRecord(value) &&
  typeof value.method === 'string' &&
  typeof value.argsJson === 'string' &&
  typeof value.attemptedAt === 'string';

const operationOf = (item: RateLimitQueuedWrite): ConsolePressedOperation => {
  const operation: unknown = item.args[0];
  if (
    !isRecord(operation) ||
    typeof operation.requestPath !== 'string' ||
    !isRecord(operation.body) ||
    typeof operation.acceptedAt !== 'string' ||
    !Array.isArray(operation.completedWrites) ||
    !operation.completedWrites.every(isCompletedWrite) ||
    (operation.attemptedWrites !== undefined &&
      (!Array.isArray(operation.attemptedWrites) ||
        !operation.attemptedWrites.every(isAttemptedWrite)))
  ) {
    throw new Error(`Invalid pressed operation: ${item.id}`);
  }
  return {
    requestPath: operation.requestPath,
    body: operation.body,
    acceptedAt: operation.acceptedAt,
    completedWrites: operation.completedWrites,
    attemptedWrites: operation.attemptedWrites ?? [],
    failed: operation.failed === true,
  };
};

export const createConsolePressedOperationQueue = (params: {
  queue: RateLimitWriteQueue;
  now: () => Date;
  log: (line: string) => void;
  dispatch: ConsoleOperationDispatch;
}) => {
  const inFlight = new Set<string>();
  const accept = (
    requestPath: string,
    body: Record<string, unknown>,
  ): RateLimitQueuedWrite => {
    const operation: ConsolePressedOperation = {
      requestPath,
      body,
      acceptedAt: params.now().toISOString(),
      completedWrites: [],
      attemptedWrites: [],
    };
    const entry: RateLimitQueuedWrite = {
      id: randomUUID(),
      method: 'dispatch',
      tokenKey: requestPath,
      args: [operation],
      enqueuedAt: operation.acceptedAt,
      rateLimitResetAt: null,
      resendAttempts: 0,
    };
    params.queue.append(entry);
    inFlight.add(entry.id);
    return entry;
  };
  return {
    accept,
    run: async (
      requestPath: string,
      body: Record<string, unknown>,
      accepted?: RateLimitQueuedWrite,
      dispatch: ConsoleOperationDispatch = params.dispatch,
    ): Promise<ConsoleOperationResponse> => {
      if (
        accepted === undefined &&
        typeof body.actionId === 'string' &&
        body.actionId.length > 0 &&
        params.queue.list().some((item) => {
          const queued = operationOf(item);
          return (
            item.completedAt === undefined &&
            queued.requestPath === requestPath &&
            queued.body.actionId === body.actionId
          );
        })
      )
        return { statusCode: 200, body: { ok: true, queued: true } };
      const entry = accepted ?? accept(requestPath, body);
      const operation = operationOf(entry);
      const finishFailure = (error: unknown): void => {
        if (!isGitHubRateLimitError(error)) {
          if (operation.attemptedWrites.length === 0)
            params.queue.remove(entry.id);
          else {
            entry.resendAttempts += 1;
            params.queue.update(entry);
          }
          throw error;
        }
        entry.rateLimitResetAt = githubRateLimitResetAt(
          error,
          params.now().getTime(),
        );
        params.queue.update(entry);
      };
      try {
        const response = await dispatchWithJournal(
          operation,
          dispatch,
          async () => params.queue.update(entry),
          params.now,
        );
        if (response.backgroundTask === undefined) {
          params.queue.remove(entry.id);
          inFlight.delete(entry.id);
          return response;
        }
        return {
          ...response,
          backgroundTask: response.backgroundTask
            .then(() => {
              params.queue.remove(entry.id);
            })
            .catch(finishFailure)
            .finally(() => {
              inFlight.delete(entry.id);
            }),
        };
      } catch (error) {
        try {
          finishFailure(error);
        } finally {
          inFlight.delete(entry.id);
        }
        return { statusCode: 200, body: { ok: true, queued: true } };
      }
    },
    resend: createNonOverlappingRunner(async () => {
      const queue: RateLimitWriteQueue = {
        ...params.queue,
        list: () =>
          params.queue
            .list()
            .filter(
              (entry) => !inFlight.has(entry.id) && !operationOf(entry).failed,
            ),
      };
      await resendQueuedRateLimitWrites({
        ...params,
        queue,
        retainFailed: true,
        resolveTarget: (_requestPath, entry) => ({
          dispatch: async () => {
            const operation = operationOf(entry);
            let response: ConsoleOperationResponse;
            try {
              response = await dispatchWithJournal(
                operation,
                params.dispatch,
                async () => params.queue.update(entry),
                params.now,
              );
              await response.backgroundTask;
            } catch (error) {
              if (error instanceof UnknownConsoleWriteOutcomeError) {
                operation.failed = true;
                entry.args[0] = operation;
                params.queue.update(entry);
              }
              throw error;
            }
            if (
              response.statusCode >= 300 ||
              (typeof response.body === 'object' &&
                response.body !== null &&
                'ok' in response.body &&
                response.body.ok === false)
            ) {
              throw new Error(
                `Pressed operation replay failed (HTTP ${response.statusCode})`,
              );
            }
          },
        }),
      });
    }),
  };
};

export const resendConsoleQueuedWrites = (
  params: Omit<
    Parameters<typeof resendQueuedRateLimitWrites>[0],
    'retainFailed'
  >,
): ReturnType<typeof resendQueuedRateLimitWrites> =>
  resendQueuedRateLimitWrites({ ...params, retainFailed: true });

export type ConsoleUnwrittenOperation = {
  id: string;
  issueUrl: string | null;
  acceptedAt: string;
  failed: boolean;
};

const issueUrlOf = (value: unknown): string | null =>
  typeof value === 'string' &&
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+(?:[/?#]|$)/.test(
    value,
  )
    ? value
    : null;

export const consoleOperationIssueUrlOf = (
  body: Record<string, unknown>,
): string | null =>
  issueUrlOf(body.issueUrl) ?? issueUrlOf(body.url) ?? issueUrlOf(body.prUrl);

export const listConsoleUnwrittenOperations = (params: {
  pressed: RateLimitWriteQueue;
  writes: RateLimitWriteQueue;
  running: Iterable<Omit<ConsoleUnwrittenOperation, 'failed'>>;
  nowMs: number;
}): ConsoleUnwrittenOperation[] =>
  [
    ...params.pressed
      .list()
      .filter((item) => item.completedAt === undefined)
      .map((item) => {
        const operation = operationOf(item);
        return {
          id: item.id,
          issueUrl: consoleOperationIssueUrlOf(operation.body),
          acceptedAt: operation.acceptedAt,
          failed:
            operation.failed === true ||
            item.resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
        };
      }),
    ...params.writes
      .list()
      .filter((item) => item.completedAt === undefined)
      .map((item) => ({
        id: item.id,
        issueUrl:
          issueUrlOf(item.tokenKey) ??
          item.args
            .map((arg) =>
              isRecord(arg) ? issueUrlOf(arg.url) : issueUrlOf(arg),
            )
            .find((url) => url !== null) ??
          null,
        acceptedAt: item.acceptedAt ?? item.enqueuedAt,
        failed: item.resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
      })),
    ...Array.from(params.running, (item) => ({ ...item, failed: false })),
  ].filter((item) => params.nowMs - Date.parse(item.acceptedAt) >= 60_000);

export const defaultConsoleActionsDir = (
  env: NodeJS.ProcessEnv = process.env,
): string =>
  join(
    env.XDG_STATE_HOME || join(homedir(), '.local', 'state'),
    'github-issue-tower-defence-management',
    'console-actions',
  );

export const createPressedOperationRuntime = (
  directory: string,
  dispatch: ConsoleOperationDispatch,
) => {
  const pressed = createFileRateLimitWriteQueue(
    join(directory, 'pressed-operation-queue.json'),
  );
  const writes = createFileRateLimitWriteQueue(
    join(directory, 'rate-limit-write-queue.json'),
  );
  const running = new Map<string, Omit<ConsoleUnwrittenOperation, 'failed'>>();
  const queueOptions = {
    queue: pressed,
    now: () => new Date(Date.now()),
    log: console.log,
  };
  const pressedQueue = createConsolePressedOperationQueue({
    ...queueOptions,
    dispatch,
  });
  return {
    resend: pressedQueue.resend,
    accept: pressedQueue.accept,
    run: (
      requestPath: string,
      body: Record<string, unknown>,
      dispatch: ConsoleOperationDispatch,
      accepted?: RateLimitQueuedWrite,
    ) => pressedQueue.run(requestPath, body, accepted, dispatch),
    running,
    list: () =>
      listConsoleUnwrittenOperations({
        pressed,
        writes,
        running: running.values(),
        nowMs: Date.now(),
      }),
  };
};
