import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createNonOverlappingRunner,
  createFileRateLimitWriteQueue,
  resendQueuedRateLimitWrites,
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
};

type ConsoleOperationDispatch = (
  requestPath: string,
  body: Record<string, unknown>,
) => Promise<ConsoleOperationResponse>;

const dispatchWithJournal = (
  operation: ConsolePressedOperation,
  dispatch: ConsoleOperationDispatch,
  onRecorded: () => Promise<void>,
): Promise<ConsoleOperationResponse> =>
  runWithoutRateLimitWait(() =>
    runWithWriteJournal(
      {
        acceptedAt: operation.acceptedAt,
        completed: operation.completedWrites,
        onRecorded,
      },
      async () => {
        const response = await dispatch(operation.requestPath, operation.body);
        await response.backgroundTask;
        return response;
      },
    ),
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCompletedWrite = (value: unknown): value is ConsoleCompletedWrite =>
  isRecord(value) &&
  typeof value.method === 'string' &&
  typeof value.argsJson === 'string';

const operationOf = (item: RateLimitQueuedWrite): ConsolePressedOperation => {
  const operation: unknown = item.args[0];
  if (
    !isRecord(operation) ||
    typeof operation.requestPath !== 'string' ||
    !isRecord(operation.body) ||
    typeof operation.acceptedAt !== 'string' ||
    !Array.isArray(operation.completedWrites) ||
    !operation.completedWrites.every(isCompletedWrite)
  ) {
    throw new Error(`Invalid pressed operation: ${item.id}`);
  }
  return {
    requestPath: operation.requestPath,
    body: operation.body,
    acceptedAt: operation.acceptedAt,
    completedWrites: operation.completedWrites,
  };
};

export const createConsolePressedOperationQueue = (params: {
  queue: RateLimitWriteQueue;
  now: () => Date;
  log: (line: string) => void;
  dispatch: ConsoleOperationDispatch;
}) => ({
  run: async (
    requestPath: string,
    body: Record<string, unknown>,
    dispatch: ConsoleOperationDispatch = params.dispatch,
    acceptedAt: Date = params.now(),
  ): Promise<ConsoleOperationResponse> => {
    if (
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
    ) {
      return { statusCode: 200, body: { ok: true, queued: true } };
    }
    const operation: ConsolePressedOperation = {
      requestPath,
      body,
      acceptedAt: acceptedAt.toISOString(),
      completedWrites: [],
    };
    try {
      return await dispatchWithJournal(operation, dispatch, () =>
        Promise.resolve(),
      );
    } catch (error) {
      if (!isGitHubRateLimitError(error)) throw error;
      const id = randomUUID();
      params.queue.append({
        id,
        method: 'dispatch',
        tokenKey: requestPath,
        args: [operation],
        enqueuedAt: operation.acceptedAt,
        rateLimitResetAt: githubRateLimitResetAt(error, params.now().getTime()),
        resendAttempts: 0,
      });
      params.log(
        `[console-pressed-operation-queue] enqueued id=${id} route=${requestPath}`,
      );
      return { statusCode: 200, body: { ok: true, queued: true } };
    }
  },
  resend: createNonOverlappingRunner(async () => {
    await resendQueuedRateLimitWrites({
      ...params,
      retainFailed: true,
      resolveTarget: (_requestPath, entry) => ({
        dispatch: async () => {
          const response = await dispatchWithJournal(
            operationOf(entry),
            params.dispatch,
            async () => params.queue.update(entry),
          );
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
});

export type ConsoleUnwrittenOperation = {
  id: string;
  issueUrl: string | null;
  acceptedAt: string;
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
  running: Iterable<ConsoleUnwrittenOperation>;
  nowMs: number;
}): ConsoleUnwrittenOperation[] =>
  [
    ...params.pressed
      .list()
      .filter((item) => item.completedAt === undefined)
      .map((item) => ({
        id: item.id,
        issueUrl: consoleOperationIssueUrlOf(operationOf(item).body),
        acceptedAt: operationOf(item).acceptedAt,
      })),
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
      })),
    ...params.running,
  ].filter((item) => params.nowMs - Date.parse(item.acceptedAt) >= 60_000);

export const defaultConsoleActionsDir = (
  env: NodeJS.ProcessEnv = process.env,
): string =>
  join(
    env.XDG_STATE_HOME || join(homedir(), '.local', 'state'),
    'github-issue-tower-defence-management',
    'console-actions',
  );

const createOperationRetryClock = (): (() => Date) => {
  let epochMs = Date.now();
  let elapsedMs = performance.now();
  return () => {
    const currentElapsedMs = performance.now();
    const elapsedEpochMs = epochMs + currentElapsedMs - elapsedMs;
    const wallEpochMs = Date.now();
    if (wallEpochMs > elapsedEpochMs) {
      epochMs = wallEpochMs;
      elapsedMs = currentElapsedMs;
    }
    return new Date(Math.max(elapsedEpochMs, wallEpochMs));
  };
};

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
  const running = new Map<string, ConsoleUnwrittenOperation>();
  const queue = createConsolePressedOperationQueue({
    queue: pressed,
    now: createOperationRetryClock(),
    log: console.log,
    dispatch,
  });
  return {
    queue,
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
