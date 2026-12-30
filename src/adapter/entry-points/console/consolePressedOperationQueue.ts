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
};

type ConsoleOperationDispatch = (
  requestPath: string,
  body: Record<string, unknown>,
) => Promise<ConsoleOperationResponse>;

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
      () => dispatch(operation.requestPath, operation.body),
    ),
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isAcceptedOperation = (body: Record<string, unknown>): boolean =>
  body.acceptsInProgress === true &&
  typeof body.actionId === 'string' &&
  body.actionId.length > 0;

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
      acceptedAt: params.now().toISOString(),
      completedWrites: [],
      attemptedWrites: [],
    };
    const enqueueFailure = (error: unknown): void => {
      if (!isGitHubRateLimitError(error) && !isAcceptedOperation(body)) {
        throw error;
      }
      const id = randomUUID();
      params.queue.append({
        id,
        method: 'dispatch',
        tokenKey: requestPath,
        args: [operation],
        enqueuedAt: operation.acceptedAt,
        rateLimitResetAt: isGitHubRateLimitError(error)
          ? githubRateLimitResetAt(error, params.now().getTime())
          : null,
        resendAttempts: isGitHubRateLimitError(error) ? 0 : 1,
      });
      params.log(
        `[console-pressed-operation-queue] enqueued id=${id} route=${requestPath}`,
      );
    };
    try {
      const response = await dispatchWithJournal(
        operation,
        params.dispatch,
        () => Promise.resolve(),
        params.now,
      );
      if (response.statusCode >= 500 && isAcceptedOperation(body)) {
        enqueueFailure(
          new Error(`Pressed operation failed (HTTP ${response.statusCode})`),
        );
        return { statusCode: 200, body: { ok: true, queued: true } };
      }
      if (response.backgroundTask === undefined) return response;
      return {
        ...response,
        backgroundTask: response.backgroundTask.catch((error: unknown) => {
          enqueueFailure(error);
        }),
      };
    } catch (error) {
      enqueueFailure(error);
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
            params.now,
          );
          await response.backgroundTask;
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
          failed: item.resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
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
  const { resend } = createConsolePressedOperationQueue({
    ...queueOptions,
    dispatch,
  });
  return {
    resend,
    run: (
      requestPath: string,
      body: Record<string, unknown>,
      dispatch: ConsoleOperationDispatch,
    ) =>
      createConsolePressedOperationQueue({ ...queueOptions, dispatch }).run(
        requestPath,
        body,
      ),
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
