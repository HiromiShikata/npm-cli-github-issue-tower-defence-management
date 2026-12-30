import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import type { RateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import {
  isQueuedRateLimitWriteError,
  isQueuedRateLimitWriteResult,
} from '../../repositories/issue/rateLimitWriteQueue';
import { buildConsoleOperationMarker } from '../../../domain/usecases/consoleOperationMarker';
import type {
  ConsoleAcceptedOperation,
  ConsoleOperationJournal,
  ConsoleOperationStep,
} from './consoleOperationJournal';
import { probeConsoleOperationStep } from './consoleOperationStepProbes';
import { runWithOwnerSeen } from './consoleRateLimitWriteRouting';

type OperationScope = {
  active: boolean;
  operation: ConsoleAcceptedOperation;
  journal: ConsoleOperationJournal;
  ordinals: Map<string, number>;
  queue?: RateLimitWriteQueue;
  background: Promise<unknown>[];
  failure?: Error;
};
const operationStorage = new AsyncLocalStorage<OperationScope>();
const currentScope = (): OperationScope | undefined => {
  const scope = operationStorage.getStore();
  return scope?.active === true ? scope : undefined;
};
const repositoryTargets = new WeakMap<object, object>();
const stepStorage = new AsyncLocalStorage<{ actionId: string; key: string }>();
export const currentConsoleOperation = (): ConsoleAcceptedOperation | null =>
  currentScope()?.operation ?? null;
export const consoleOperationAcceptedAtMs = (): number =>
  currentConsoleOperation()?.acceptedAtMs ?? Date.now();
export const trackConsoleOperationBackground = (
  task: Promise<unknown>,
): void => {
  currentScope()?.background.push(task);
};
export const settleConsoleOperationBackground = async (): Promise<void> => {
  const scope = currentScope();
  if (scope === undefined) return;
  try {
    for (let index = 0; index < scope.background.length; index += 1)
      await scope.background[index];
  } catch (error) {
    throw scope.failure ?? error;
  }
  if (scope.failure !== undefined) throw scope.failure;
};
export const runInOperation = async <T>(
  journal: ConsoleOperationJournal,
  operation: ConsoleAcceptedOperation,
  queue: RateLimitWriteQueue | undefined,
  task: () => Promise<T>,
): Promise<T> => {
  const scope: OperationScope = {
    active: true,
    journal,
    operation,
    queue,
    ordinals: new Map(),
    background: [],
  };
  return operationStorage.run(scope, async () => {
    try {
      return await task();
    } finally {
      scope.active = false;
    }
  });
};
export class ConsoleOperationUncertainError extends Error {}
export class ConsoleOperationPausedError extends Error {}
export class ConsoleOperationPersistenceError extends Error {}
const saveStep = (scope: OperationScope, step: ConsoleOperationStep): void => {
  try {
    scope.journal.saveStep(scope.operation.actionId, step);
  } catch (error) {
    scope.failure = new ConsoleOperationPersistenceError(
      `Cannot persist ${step.key}: ${error instanceof Error ? error.message : String(error)}`,
    );
    throw scope.failure;
  }
};
export const consoleOperationMergeCompleted = async (
  repository: object,
): Promise<boolean> => {
  const scope = currentScope();
  const saved = scope?.operation.steps.find(
    (step) => step.key === 'mergePullRequest#0',
  );
  if (scope === undefined || saved === undefined) return false;
  if (saved.phase === 'done') return true;
  if (saved.phase === 'queued') return false;
  if (queuedStep(scope, saved.key)) {
    saveStep(scope, {
      ...saved,
      phase: 'queued',
    });
    return false;
  }
  try {
    const result = await probeConsoleOperationStep(
      repositoryTargets.get(repository) ?? repository,
      'mergePullRequest',
      saved.args,
    );
    if (result.done)
      saveStep(scope, {
        ...saved,
        phase: 'done',
        result: null,
      });
    return result.done;
  } catch (error) {
    if (error instanceof ConsoleOperationPersistenceError) throw error;
    scope.failure = new ConsoleOperationUncertainError(
      `Cannot establish whether merge completed: ${error instanceof Error ? error.message : String(error)}`,
    );
    throw scope.failure;
  }
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const recordOf = (value: unknown): Record<string, unknown> | null =>
  isRecord(value) ? value : null;

const encodeSnapshot = (value: unknown): unknown => {
  if (value instanceof Date)
    return { consoleSnapshotDate: value.toISOString() };
  if (value instanceof Map)
    return {
      consoleSnapshotMap: [...value].map(([key, entry]: [unknown, unknown]) => [
        encodeSnapshot(key),
        encodeSnapshot(entry),
      ]),
    };
  if (Array.isArray(value)) return value.map(encodeSnapshot);
  const record = recordOf(value);
  return record === null
    ? value
    : Object.fromEntries(
        Object.entries(record).map(([key, entry]) => [
          key,
          encodeSnapshot(entry),
        ]),
      );
};
const decodeSnapshot = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(decodeSnapshot);
  const record = recordOf(value);
  if (record === null) return value;
  if (typeof record.consoleSnapshotDate === 'string')
    return new Date(record.consoleSnapshotDate);
  if (Array.isArray(record.consoleSnapshotMap))
    return new Map(
      record.consoleSnapshotMap.map((entry: unknown) => {
        if (!Array.isArray(entry)) throw new Error('Invalid saved map');
        return [decodeSnapshot(entry[0]), decodeSnapshot(entry[1])];
      }),
    );
  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, decodeSnapshot(entry)]),
  );
};
const nextKey = (scope: OperationScope, method: string): string => {
  const ordinal = scope.ordinals.get(method) ?? 0;
  scope.ordinals.set(method, ordinal + 1);
  return `${method}#${ordinal}`;
};
const writes = new Set([
  'deferWrite',
  'updateIssue',
  'updateIssueTitle',
  'updateIssueBody',
  'updateIssueCommentBody',
  'updateNextActionDate',
  'updateNextActionHour',
  'updateProjectTextField',
  'updateStory',
  'updateStoryOptionColor',
  'updateStatus',
  'clearProjectField',
  'createComment',
  'updateLabels',
  'removeLabel',
  'getOrCreateLabel',
  'updateAssigneeList',
  'update',
  'approvePullRequest',
  'mergePullRequest',
  'requestChangesWithInlineComment',
  'createPullRequestReviewComment',
  'closePullRequest',
  'closeIssueByUrl',
  'reopenIssueByUrl',
  'deletePullRequestBranch',
  'createCommentByUrl',
  'addIssueToProject',
  'removeIssueFromProject',
  'updateStoryByProjectItemId',
  'setDependedIssueUrl',
  'replaceDependedIssueUrlField',
  'setIssueAgentField',
  'updateBranch',
  'deleteAllCommentsByUrl',
  'updateStoryList',
]);
const reads = new Set([
  'resolveText',
  'get',
  'getIssueOrPullRequestState',
  'resolveProject',
  'listProjectBindings',
  'getIssueByUrlForWritePreRead',
  'getIssueByUrl',
  'getProjectItemById',
  'getProject',
  'getStoryObjectMap',
  'getAllIssues',
  'readCachedIssues',
  'getOpenPullRequest',
  'getPullRequestDetail',
  'getAuthenticatedUserLogin',
  'getIssueOrPullRequestComments',
  'findRelatedOpenPRs',
]);
const commentBodyIndex = (method: string): number =>
  method === 'createPullRequestReviewComment'
    ? 4
    : method === 'requestChangesWithInlineComment'
      ? 2
      : method === 'createComment' || method === 'createCommentByUrl'
        ? 1
        : -1;
const reviveDates = (value: unknown, key = ''): unknown => {
  if (value instanceof Date) return value;
  if (Array.isArray(value))
    return value.map((entry: unknown) => reviveDates(entry));
  const record = recordOf(value);
  if (record !== null)
    return Object.fromEntries(
      Object.entries(record).map(([name, entry]) => [
        name,
        reviveDates(entry, name),
      ]),
    );
  return typeof value === 'string' &&
    /^(createdAt|updatedAt|nextActionDate|completionDate50PercentConfidence|statusEnteredAt)$/.test(
      key,
    )
    ? new Date(value)
    : value;
};
const queuedStep = (scope: OperationScope, key: string): boolean => {
  try {
    return (scope.queue?.list() ?? []).some((item) => {
      const record = recordOf(item);
      return (
        record?.operationActionId === scope.operation.actionId &&
        record.operationStepKey === key
      );
    });
  } catch (error) {
    scope.failure = new ConsoleOperationUncertainError(
      `Cannot read the write queue for ${key}: ${error instanceof Error ? error.message : String(error)}`,
    );
    throw scope.failure;
  }
};
export const wrapConsoleOperationRepository = <T extends object>(
  target: T,
  resolveProjectRepository?: (url: string) => object,
): T => {
  const wrapped = new Proxy(target, {
    get(repository, property, receiver): unknown {
      const method: unknown = Reflect.get(repository, property, receiver);
      if (
        typeof method !== 'function' ||
        typeof property !== 'string' ||
        (!writes.has(property) &&
          !reads.has(property) &&
          property !== 'createNewIssue')
      )
        return method;
      const invoke = (args: unknown[]): unknown => {
        const commentIds = args[1];
        if (
          property === 'deleteAllCommentsByUrl' &&
          Array.isArray(commentIds) &&
          commentIds.every(
            (id: unknown): id is number | string =>
              typeof id === 'number' || typeof id === 'string',
          )
        )
          return runWithOwnerSeen({ commentIds }, async () => {
            const result: unknown = Reflect.apply(method, repository, args);
            return result;
          });
        const result: unknown = Reflect.apply(method, repository, args);
        return result;
      };
      return async (...args: unknown[]): Promise<unknown> => {
        const scope = currentScope();
        if (scope === undefined) return invoke(args);
        if (property === 'createNewIssue')
          return stepStorage.run(
            {
              actionId: scope.operation.actionId,
              key: nextKey(scope, property),
            },
            () => invoke(args),
          );
        if (reads.has(property)) {
          if (
            scope.operation.requestPath === '/api/createissue' &&
            property !== 'resolveProject' &&
            property !== 'getProject'
          )
            return invoke(args);
          const key = nextKey(scope, `read:${property}`);
          const saved = scope.operation.steps.find((step) => step.key === key);
          if (saved !== undefined) return decodeSnapshot(saved.result);
          const savedStoryProject =
            property === 'getProject' &&
            (scope.operation.requestPath.includes('story') ||
              scope.operation.requestPath === '/api/sortstoriesbycolor')
              ? scope.operation.steps
                  .filter((step) => !step.key.startsWith('read:'))
                  .flatMap((step) => step.args)
                  .find((value) => {
                    const project = recordOf(value);
                    return (
                      project?.id === args[0] &&
                      typeof project?.url === 'string' &&
                      recordOf(project.story) !== null
                    );
                  })
              : undefined;
          const result = savedStoryProject ?? (await invoke(args));
          saveStep(scope, {
            key,
            phase: 'done',
            args: [],
            result: encodeSnapshot(result) ?? null,
          });
          return result;
        }
        const key = nextKey(scope, property);
        const saved = scope.operation.steps.find((step) => step.key === key);
        const skippedResult = (result: unknown): unknown =>
          result == null && property === 'createCommentByUrl'
            ? {
                id: 0,
                author: '',
                body: args[1],
                createdAt: new Date(scope.operation.acceptedAtMs),
              }
            : reviveDates(result);
        if (saved?.phase === 'done' || saved?.phase === 'queued')
          return skippedResult(saved.result);
        if (saved !== undefined && queuedStep(scope, key)) {
          saveStep(scope, {
            ...saved,
            phase: 'queued',
          });
          return skippedResult(saved.result);
        }
        if (saved !== undefined) {
          let result;
          try {
            result = await probeConsoleOperationStep(
              repository,
              property,
              saved.args,
              property === 'updateStoryOptionColor' &&
                resolveProjectRepository !== undefined
                ? resolveProjectRepository(String(recordOf(saved.args[0])?.url))
                : repository,
            );
          } catch (error) {
            scope.failure = new ConsoleOperationUncertainError(
              `Cannot establish whether ${key} completed: ${error instanceof Error ? error.message : String(error)}`,
            );
            throw scope.failure;
          }
          if (result.done) {
            saveStep(scope, {
              ...saved,
              phase: 'done',
              result: result.result ?? null,
            });
            return reviveDates(result.result);
          }
          args = saved.args.map((arg) => reviveDates(arg));
          if (
            property === 'updateNextActionDate' &&
            typeof args[2] === 'string'
          )
            args[2] = new Date(args[2]);
        } else {
          if (property === 'deferWrite')
            args[3] = createHash('sha256')
              .update(`${scope.operation.actionId}/${key}`)
              .digest('hex');
          if (property === 'approvePullRequest') {
            args[1] ??= null;
            args[2] = buildConsoleOperationMarker(
              scope.operation.actionId,
              key,
            );
          }
          const index = commentBodyIndex(property);
          if (index >= 0 && typeof args[index] === 'string')
            args[index] =
              `${args[index]}\n${buildConsoleOperationMarker(scope.operation.actionId, key)}`;
          if (
            property === 'deleteAllCommentsByUrl' &&
            Array.isArray(scope.operation.body.consoleAcceptedCommentIds)
          )
            args = [args[0], scope.operation.body.consoleAcceptedCommentIds];
          if (property === 'deleteAllCommentsByUrl' && args[1] === undefined) {
            const comments: unknown = await invokeRepository(
              repository,
              'getIssueOrPullRequestComments',
              [args[0]],
            );
            if (!Array.isArray(comments))
              throw new Error('Cannot save comment ids');
            args = [
              args[0],
              comments.flatMap((comment: unknown) => {
                const id = recordOf(comment)?.id;
                return typeof id === 'number' || typeof id === 'string'
                  ? [id]
                  : [];
              }),
            ];
          }
        }
        saveStep(scope, {
          key,
          phase: 'writing',
          args,
          result: null,
        });
        return stepStorage.run(
          { actionId: scope.operation.actionId, key },
          async () => {
            try {
              const result = await invoke(args);
              saveStep(scope, {
                key,
                phase: isQueuedRateLimitWriteResult(result) ? 'queued' : 'done',
                args,
                result: result ?? null,
              });
              return reviveDates(result);
            } catch (error) {
              if (isQueuedRateLimitWriteError(error))
                saveStep(scope, {
                  key,
                  phase: 'queued',
                  args,
                  result: null,
                });
              throw error;
            }
          },
        );
      };
    },
  });
  repositoryTargets.set(wrapped, target);
  return wrapped;
};
export const invokeRepository = async (
  repository: object,
  methodName: string,
  args: unknown[],
): Promise<unknown> => {
  const method: unknown = Reflect.get(repository, methodName);
  if (typeof method !== 'function')
    throw new Error(`Cannot read ${methodName}`);
  return Reflect.apply(method, repository, args);
};
export const wrapConsoleOperationRateLimitQueue = (
  queue: RateLimitWriteQueue,
  deadLetterPath?: string,
): RateLimitWriteQueue => ({
  ...queue,
  append(item) {
    const step = stepStorage.getStore();
    queue.append(
      step === undefined
        ? item
        : {
            ...item,
            ...{ operationActionId: step.actionId, operationStepKey: step.key },
          },
    );
  },
  list() {
    if (deadLetterPath === undefined || !fs.existsSync(deadLetterPath))
      return queue.list();
    const dead: unknown = JSON.parse(fs.readFileSync(deadLetterPath, 'utf8'));
    if (!Array.isArray(dead)) throw new Error('Invalid dead letter queue');
    return [
      ...queue.list(),
      ...dead.filter(
        (
          item: unknown,
        ): item is ReturnType<RateLimitWriteQueue['list']>[number] => {
          const value = recordOf(item);
          return (
            typeof value?.id === 'string' &&
            typeof value.method === 'string' &&
            Array.isArray(value.args)
          );
        },
      ),
    ];
  },
});
