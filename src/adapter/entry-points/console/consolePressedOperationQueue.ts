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
import { isPendingIntent } from './consoleActionResultStore';
import { pressedAtOf } from './consolePressedAt';
import {
  createFilePressedOperationOutcomeStore,
  PRESSED_OPERATION_OUTCOME_RETENTION_MS,
} from './pressedOperationOutcomeStore';
import {
  ConsoleReplayContinueAfterFailedCheckError,
  ConsoleReplayRecordCommentError,
  type ConsolePressedOperationComparison,
} from './consolePressedOperationComparison';

export type ConsoleOperationResponse = {
  statusCode: number;
  body: unknown;
  backgroundTask?: Promise<void>;
  replayBody?: Record<string, unknown>;
};

type ConsolePressedOperation = {
  requestPath: string;
  body: Record<string, unknown>;
  acceptedAt: string;
  pressedAt: string;
  completedWrites: ConsoleCompletedWrite[];
  attemptedWrites: ConsoleAttemptedWrite[];
  failed?: boolean;
  predecessorState?: 'completed' | 'failed';
  seen?: Record<string, unknown>;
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
        pressedAt: operation.pressedAt,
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
    pressedAt:
      typeof operation.pressedAt === 'string'
        ? operation.pressedAt
        : operation.acceptedAt,
    completedWrites: operation.completedWrites,
    attemptedWrites: operation.attemptedWrites ?? [],
    failed: operation.failed === true,
    predecessorState:
      operation.predecessorState === 'completed' ||
      operation.predecessorState === 'failed'
        ? operation.predecessorState
        : undefined,
    ...(isRecord(operation.seen) ? { seen: operation.seen } : {}),
  };
};

export const createConsolePressedOperationQueue = (params: {
  queue: RateLimitWriteQueue;
  now: () => Date;
  log: (line: string) => void;
  dispatch: ConsoleOperationDispatch;
  outcomes?: RateLimitWriteQueue;
  readStoredActionRecord?: (
    actionId: string,
  ) => { body: Record<string, unknown>; recordedAtMs: number } | null;
  comparison?: ConsolePressedOperationComparison;
}) => {
  const inFlight = new Set<string>();
  const outcomes = new Map<string, RateLimitQueuedWrite>();
  const expired = (item: RateLimitQueuedWrite): boolean =>
    params.now().getTime() - Date.parse(item.completedAt ?? item.enqueuedAt) >=
    PRESSED_OPERATION_OUTCOME_RETENTION_MS;
  for (const item of params.outcomes?.list() ?? []) {
    outcomes.set(item.id, item);
  }
  const evictExpired = (): void => {
    for (const [id, item] of outcomes) {
      if (!expired(item)) break;
      outcomes.delete(id);
    }
  };
  const active = new Map<string, Promise<void>>();
  const recordOutcome = (
    entry: RateLimitQueuedWrite,
    outcome: 'completed' | 'failed',
    visited = new Set<string>(),
  ): void => {
    const actionId = operationOf(entry).body.actionId;
    if (typeof actionId !== 'string' || visited.has(actionId)) return;
    visited.add(actionId);
    if (params.outcomes !== undefined) {
      evictExpired();
      const stored = outcomes.get(actionId);
      const outcomeEntry: RateLimitQueuedWrite = {
        id: actionId,
        method: 'outcome',
        tokenKey: '',
        args: [outcome],
        enqueuedAt: params.now().toISOString(),
        rateLimitResetAt: null,
        resendAttempts: 0,
        completedAt: params.now().toISOString(),
      };
      if (stored === undefined) params.outcomes.append(outcomeEntry);
      else params.outcomes.update(outcomeEntry);
      outcomes.delete(actionId);
      outcomes.set(actionId, outcomeEntry);
    } else {
      const completedAt = params.now().toISOString();
      outcomes.delete(actionId);
      outcomes.set(actionId, {
        id: actionId,
        method: 'outcome',
        tokenKey: '',
        args: [outcome],
        enqueuedAt: completedAt,
        completedAt,
        rateLimitResetAt: null,
        resendAttempts: 0,
      });
    }
    for (const dependent of params.queue.list()) {
      const operation = operationOf(dependent);
      if (operation.body.predecessorActionId !== actionId) continue;
      operation.predecessorState = outcome;
      if (outcome === 'failed') operation.failed = true;
      dependent.args[0] = operation;
      params.queue.update(dependent);
      if (outcome === 'failed' && operation.body.actionId !== actionId)
        recordOutcome(dependent, 'failed', visited);
    }
  };
  const predecessorStateOf = (
    operation: ConsolePressedOperation,
  ): 'completed' | 'failed' | 'pending' => {
    const predecessor = operation.body.predecessorActionId;
    if (typeof predecessor !== 'string' || predecessor.length === 0)
      return 'completed';
    if (operation.predecessorState !== undefined)
      return operation.predecessorState;
    evictExpired();
    const predecessorOutcome = outcomes.get(predecessor);
    const outcome =
      predecessorOutcome !== undefined && !expired(predecessorOutcome)
        ? predecessorOutcome.args[0]
        : undefined;
    if (outcome === 'completed' || outcome === 'failed') return outcome;
    const stored = params.readStoredActionRecord?.(predecessor);
    if (stored != null)
      return isPendingIntent(stored)
        ? 'pending'
        : stored.body.ok === true
          ? 'completed'
          : 'failed';
    const entry = params.queue
      .list()
      .find((item) => operationOf(item).body.actionId === predecessor);
    if (entry === undefined) return 'failed';
    return operationOf(entry).failed ||
      entry.resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS
      ? 'failed'
      : 'pending';
  };
  const failedResponse = (): ConsoleOperationResponse => ({
    statusCode: 409,
    body: { ok: false, error: 'Predecessor operation failed' },
  });
  const accept = (
    requestPath: string,
    body: Record<string, unknown>,
  ): RateLimitQueuedWrite => {
    evictExpired();
    const acceptedAt = params.now().toISOString();
    const operation: ConsolePressedOperation = {
      requestPath,
      body,
      acceptedAt,
      pressedAt: pressedAtOf(body, acceptedAt, params.now().getTime()),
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
    const predecessor = body.predecessorActionId;
    if (typeof predecessor === 'string') {
      evictExpired();
      const predecessorOutcome = outcomes.get(predecessor);
      const outcome =
        predecessorOutcome !== undefined && !expired(predecessorOutcome)
          ? predecessorOutcome.args[0]
          : undefined;
      if (outcome === 'completed' || outcome === 'failed') {
        operation.predecessorState = outcome;
      } else {
        const stored = params.readStoredActionRecord?.(predecessor);
        if (stored != null && !isPendingIntent(stored))
          operation.predecessorState =
            stored.body.ok === true ? 'completed' : 'failed';
      }
    }
    params.queue.append(entry);
    inFlight.add(entry.id);
    return entry;
  };
  return {
    accept,
    isDependent: (actionId: unknown): boolean =>
      typeof actionId === 'string' &&
      params.queue.list().some((item) => {
        const operation = operationOf(item);
        return (
          operation.body.actionId === actionId &&
          typeof operation.body.predecessorActionId === 'string' &&
          operation.body.predecessorActionId.length > 0
        );
      }),
    status: (actionId: unknown): ConsoleOperationResponse | null => {
      if (typeof actionId !== 'string') return null;
      const entry = params.queue.list().find((item) => {
        const operation = operationOf(item);
        return (
          operation.body.actionId === actionId &&
          typeof operation.body.predecessorActionId === 'string'
        );
      });
      if (entry === undefined) return null;
      const operation = operationOf(entry);
      const failed =
        operation.failed === true || predecessorStateOf(operation) === 'failed';
      return failed
        ? {
            statusCode: 200,
            body: {
              ok: true,
              state: 'failed',
              statusCode: 409,
              error: 'Predecessor operation failed',
            },
          }
        : { statusCode: 200, body: { ok: true, state: 'in_progress' } };
    },
    run: async function run(
      requestPath: string,
      body: Record<string, unknown>,
      accepted?: RateLimitQueuedWrite,
      dispatch: ConsoleOperationDispatch = params.dispatch,
    ): Promise<ConsoleOperationResponse> {
      evictExpired();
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
        return typeof body.predecessorActionId === 'string'
          ? {
              statusCode: 200,
              body: { ok: true, state: 'in_progress', actionId: body.actionId },
            }
          : { statusCode: 200, body: { ok: true, queued: true } };
      const entry = accepted ?? accept(requestPath, body);
      const storedEntry = params.queue
        .list()
        .find((item) => item.id === entry.id);
      if (storedEntry !== undefined) entry.args = storedEntry.args;
      const operation = operationOf(entry);
      const predecessorState = predecessorStateOf(operation);
      if (predecessorState !== 'completed') {
        if (predecessorState === 'failed') {
          operation.failed = true;
          entry.args[0] = operation;
          params.queue.update(entry);
          recordOutcome(entry, 'failed');
          inFlight.delete(entry.id);
          return failedResponse();
        }
        const predecessor = operation.body.predecessorActionId;
        const predecessorTask =
          typeof predecessor === 'string' ? active.get(predecessor) : undefined;
        inFlight.delete(entry.id);
        if (predecessorTask === undefined)
          return {
            statusCode: 200,
            body: { ok: true, state: 'in_progress', actionId: body.actionId },
          };
        const backgroundTask = predecessorTask
          .catch(() => {})
          .then(async () => {
            const current = params.queue
              .list()
              .find((item) => item.id === entry.id);
            if (current === undefined) return;
            const result = await run(requestPath, body, current, dispatch);
            await result.backgroundTask;
            if (
              result.statusCode >= 300 ||
              (isRecord(result.body) && result.body.ok === false)
            )
              throw new Error('Predecessor operation failed');
          })
          .finally(() => {
            if (
              typeof body.actionId === 'string' &&
              active.get(body.actionId) === backgroundTask
            )
              active.delete(body.actionId);
          });
        if (typeof body.actionId === 'string')
          active.set(body.actionId, backgroundTask);
        return {
          statusCode: 200,
          body: { ok: true, state: 'in_progress', actionId: body.actionId },
          backgroundTask,
        };
      }
      const finishFailure = (error: unknown): void => {
        if (!isGitHubRateLimitError(error)) {
          recordOutcome(entry, 'failed');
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
      const enqueueFailure = async (
        error: unknown,
        rewriteAlreadySent: boolean,
      ): Promise<void> => {
        if (!isGitHubRateLimitError(error)) {
          finishFailure(error);
          return;
        }
        const comparison = params.comparison;
        const seen =
          comparison === undefined ||
          (rewriteAlreadySent &&
            operation.body.__deleteStoryFollowUp === undefined)
            ? undefined
            : await runWithoutRateLimitWait(() =>
                comparison.captureSeen(operation.requestPath, operation.body),
              );
        if (seen !== undefined) {
          operation.seen = seen;
          entry.args[0] = operation;
          params.queue.update(entry);
        }
        finishFailure(error);
      };
      let resolveActive: () => void = () => undefined;
      const activeTask = new Promise<void>((resolve) => {
        resolveActive = resolve;
      });
      if (typeof body.actionId === 'string')
        active.set(body.actionId, activeTask);
      const finishActive = (): void => {
        if (
          typeof body.actionId === 'string' &&
          active.get(body.actionId) === activeTask
        )
          active.delete(body.actionId);
        resolveActive();
      };
      if (accepted !== undefined) inFlight.add(entry.id);
      try {
        const response = await dispatchWithJournal(
          operation,
          dispatch,
          async () => params.queue.update(entry),
          params.now,
        );
        if (response.backgroundTask === undefined) {
          try {
            recordOutcome(
              entry,
              response.statusCode >= 300 ||
                (isRecord(response.body) &&
                  (response.body.ok === false ||
                    response.body.elapsedCommentFailed === true))
                ? 'failed'
                : 'completed',
            );
            params.queue.remove(entry.id);
          } finally {
            inFlight.delete(entry.id);
          }
          finishActive();
          return response;
        }
        if (response.replayBody !== undefined) {
          operation.body = {
            ...operation.body,
            ...response.replayBody,
            acceptedAt: operation.acceptedAt,
            pressedAt: operation.pressedAt,
          };
          entry.args[0] = operation;
          params.queue.update(entry);
        }
        const backgroundTask = response.backgroundTask
          .then(() => {
            recordOutcome(
              entry,
              response.statusCode >= 300 ||
                (isRecord(response.body) && response.body.ok === false)
                ? 'failed'
                : 'completed',
            );
            params.queue.remove(entry.id);
          })
          .catch((error: unknown) => enqueueFailure(error, true))
          .finally(() => {
            inFlight.delete(entry.id);
            finishActive();
          });
        return { ...response, backgroundTask };
      } catch (error) {
        try {
          await enqueueFailure(error, false);
        } finally {
          inFlight.delete(entry.id);
          finishActive();
        }
        return { statusCode: 200, body: { ok: true, queued: true } };
      }
    },
    resend: createNonOverlappingRunner(async () => {
      for (const entry of params.queue.list()) {
        const operation = operationOf(entry);
        if (
          operation.failed &&
          typeof operation.body.actionId === 'string' &&
          outcomes.get(operation.body.actionId)?.args[0] === 'failed'
        )
          continue;
        if (entry.resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS)
          recordOutcome(entry, 'failed');
        if (operation.failed || predecessorStateOf(operation) === 'failed') {
          operation.failed = true;
          entry.args[0] = operation;
          params.queue.update(entry);
          recordOutcome(entry, 'failed');
        }
      }
      const queue: RateLimitWriteQueue = {
        ...params.queue,
        list: () =>
          params.queue
            .list()
            .filter(
              (entry) =>
                !inFlight.has(entry.id) &&
                !operationOf(entry).failed &&
                predecessorStateOf(operationOf(entry)) === 'completed',
            ),
      };
      await resendQueuedRateLimitWrites({
        ...params,
        queue,
        retainFailed: true,
        onFailedCheckAtAttemptCap: async (failedEntry, error) => {
          const failedOperation = operationOf(failedEntry);
          failedOperation.failed = true;
          failedEntry.args[0] = failedOperation;
          params.queue.update(failedEntry);
          recordOutcome(failedEntry, 'failed');
          if (params.comparison?.recordFailedCheck === undefined) return false;
          return await params.comparison.recordFailedCheck(
            failedOperation,
            error,
          );
        },
        continueAfterFailedCheck: (error, resendAttempts) =>
          resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS ||
          error instanceof ConsoleReplayContinueAfterFailedCheckError ||
          error instanceof ConsoleReplayRecordCommentError ||
          (error instanceof Error &&
            error.message === 'record could not be posted'),
        shouldSend: async (entry) => {
          const comparison = params.comparison;
          const operation = operationOf(entry);
          if (comparison === undefined || operation.seen === undefined)
            return true;
          try {
            return await runWithoutRateLimitWait(() =>
              comparison.shouldSend(operation),
            );
          } catch (error) {
            if (error instanceof ConsoleReplayContinueAfterFailedCheckError) {
              operation.failed = true;
              entry.args[0] = operation;
              params.queue.update(entry);
              recordOutcome(entry, 'failed');
            }
            throw error;
          }
        },
        resolveTarget: (_requestPath, entry) => ({
          dispatch: async () => {
            const operation = operationOf(entry);
            let response: ConsoleOperationResponse;
            try {
              if (operation.body.__deleteStoryFollowUp !== undefined) {
                operation.body = {
                  ...operation.body,
                  __completedWrites: [
                    ...(Array.isArray(operation.body.__completedWrites)
                      ? operation.body.__completedWrites.filter(
                          (write): write is Record<string, unknown> =>
                            typeof write === 'object' &&
                            write !== null &&
                            !Array.isArray(write),
                        )
                      : []),
                    ...operation.completedWrites,
                  ],
                };
              }
              response = await dispatchWithJournal(
                operation,
                params.dispatch,
                async () => params.queue.update(entry),
                params.now,
              );
              await response.backgroundTask;
            } catch (error) {
              if (!isGitHubRateLimitError(error))
                recordOutcome(entry, 'failed');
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
              recordOutcome(entry, 'failed');
              throw new Error(
                `Pressed operation replay failed (HTTP ${response.statusCode})`,
              );
            }
            if (params.comparison?.rebaseSeen !== undefined) {
              const entries = queue.list();
              const sentIndex = entries.findIndex(
                (candidate) => candidate.id === entry.id,
              );
              for (const later of entries.slice(sentIndex + 1)) {
                const laterOperation = operationOf(later);
                const rebased = await params.comparison.rebaseSeen(
                  operation,
                  laterOperation,
                );
                if (rebased === undefined) continue;
                laterOperation.body = rebased.body;
                laterOperation.seen = rebased.seen;
                later.args[0] = laterOperation;
                queue.update(later);
              }
            }
            recordOutcome(entry, 'completed');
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
  readStoredActionRecord?: (
    actionId: string,
  ) => { body: Record<string, unknown>; recordedAtMs: number } | null,
  comparison?: ConsolePressedOperationComparison,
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
    readStoredActionRecord,
    comparison,
  };
  const pressedQueue = createConsolePressedOperationQueue({
    ...queueOptions,
    dispatch,
    readStoredActionRecord,
    outcomes: createFilePressedOperationOutcomeStore({
      filePath: join(directory, 'pressed-operation-outcomes.jsonl'),
      legacyFilePath: join(directory, 'pressed-operation-outcomes.json'),
      now: queueOptions.now,
      log: queueOptions.log,
    }),
  });
  return {
    resend: pressedQueue.resend,
    accept: pressedQueue.accept,
    status: pressedQueue.status,
    isDependent: pressedQueue.isDependent,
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
