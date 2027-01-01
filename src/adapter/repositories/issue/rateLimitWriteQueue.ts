import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { HTTPError } from 'ky';
import {
  currentExpectedStatusName,
  currentOwnerSeen as currentOwnerSeenContext,
  hasExpectedStatusNameContext,
  replayFieldOfMethod,
} from '../../entry-points/console/consoleRateLimitWriteRouting';
import {
  type ConsoleAttemptedWrite,
  consoleWriteAcceptedAt,
  consoleWritePressedAt,
  hasConsoleWriteJournal,
  recordConsoleWrite,
} from './consoleOperationWriteJournal';
import {
  GitHubRateLimitError,
  githubRateLimitResetAt,
  isGitHubRateLimitError,
} from './githubRateLimitRetry';
import {
  type ConsoleCreateConfirmationRepository,
  findAcceptedConsoleCreate,
  findAcceptedConsoleUpdate,
} from './rateLimitWriteConfirmation';

export type OwnerSeenIssueFields = {
  headSha?: string | null;
  commentIds?: Array<number | string> | null;
  status?: string | null;
  title?: string | null;
  body?: string | null;
  labels?: string[] | null;
  state?: string | null;
  story?: string | null;
  nextActionDate?: string | null;
  nextActionHour?: number | null;
  agentOptionId?: string | null;
  dependedIssueUrls?: string[] | null;
  projectField?: string | number | string[] | null;
};

export type RateLimitQueuedWrite = {
  id: string;
  tokenKey: string;
  method: string;
  args: unknown[];
  enqueuedAt: string;
  acceptedAt?: string;
  pressedAt?: string;
  rateLimitResetAt: string | null;
  resendAttempts: number;
  attemptedAt?: string;
  completedAt?: string;
  expectedStatusName?: string | null;
  ownerSeen?: OwnerSeenIssueFields;
};

export type RateLimitWriteQueue = {
  append(item: RateLimitQueuedWrite): void;
  list(): RateLimitQueuedWrite[];
  update(item: RateLimitQueuedWrite): void;
  remove(id: string): void;
  deadLetter(id: string): void;
};

export type QueuedRateLimitWriteResult = {
  ok: true;
  queued: true;
  queueEntryId: string;
  error?: string;
  rateLimitResetAt?: string | null;
};

export const isQueuedRateLimitWriteResult = (
  value: unknown,
): value is QueuedRateLimitWriteResult =>
  typeof value === 'object' &&
  value !== null &&
  'ok' in value &&
  value.ok === true &&
  'queued' in value &&
  value.queued === true &&
  'queueEntryId' in value &&
  typeof value.queueEntryId === 'string';

export const isQueuedRateLimitWriteError = (
  value: unknown,
): value is { queueEntryId: string } =>
  typeof value === 'object' &&
  value !== null &&
  'queued' in value &&
  value.queued === true &&
  'queueEntryId' in value &&
  typeof value.queueEntryId === 'string';

export const RATE_LIMIT_WRITE_UNKNOWN_RESET_WAIT_MS = 60 * 60 * 1000;
export const RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS = 5;
const NEVER_QUEUED_WRITE_METHODS = new Set<string>();
const PROJECT_REPLAY_METHODS = new Set([
  'updateStory',
  'updateNextActionDate',
  'updateNextActionHour',
  'setIssueAgentField',
  'setDependedIssueUrl',
  'replaceDependedIssueUrlField',
  'clearProjectField',
]);
const CREATE_METHODS = new Set([
  'createNewIssue',
  'createComment',
  'createCommentByUrl',
  'createPullRequestReviewComment',
]);
const completedRateLimitWriteIdsByQueue = new WeakMap<
  RateLimitWriteQueue,
  Set<string>
>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const hasConsoleCreateConfirmationReads = <T extends object>(
  target: T,
): target is T & ConsoleCreateConfirmationRepository =>
  [
    'searchIssue',
    'getIssueByUrl',
    'getIssueOrPullRequestComments',
    'listPullRequestReviewComments',
  ].every((method) => {
    const value: unknown = Reflect.get(target, method);
    return value === undefined || typeof value === 'function';
  });

const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;

const stringArrayOrNull = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? value
    : null;

const issueArgumentAt = (
  method: string,
  args: unknown[],
): Record<string, unknown> | null => {
  const index =
    method === 'updateStory' || method === 'updateNextActionHour'
      ? 1
      : method === 'replaceDependedIssueUrlField'
        ? 1
        : method === 'clearProjectField'
          ? 2
          : -1;
  const issue = index >= 0 ? args[index] : null;
  return isRecord(issue) ? issue : null;
};

const projectOwnerSeenOf = (
  method: string,
  args: unknown[],
): OwnerSeenIssueFields => {
  const issue = issueArgumentAt(method, args);
  if (method === 'updateStory') return { story: stringOrNull(issue?.story) };
  if (method === 'updateNextActionHour') {
    return { nextActionHour: numberOrNull(issue?.nextActionHour) };
  }
  if (method === 'replaceDependedIssueUrlField') {
    return { dependedIssueUrls: stringArrayOrNull(issue?.dependedIssueUrls) };
  }
  if (method === 'clearProjectField') {
    const project = args[0];
    const fieldId = args[1];
    if (
      typeof project === 'object' &&
      project !== null &&
      typeof fieldId === 'string'
    ) {
      const fields: Record<string, unknown> = isRecord(project) ? project : {};
      const fieldWithId = (field: unknown): Record<string, unknown> | null =>
        isRecord(field) && typeof field.fieldId === 'string' ? field : null;
      if (fieldWithId(fields.nextActionDate)?.fieldId === fieldId) {
        const date = issue?.nextActionDate;
        return {
          nextActionDate:
            date instanceof Date ? date.toISOString().slice(0, 10) : null,
        };
      }
      if (fieldWithId(fields.nextActionHour)?.fieldId === fieldId) {
        return {
          nextActionHour: numberOrNull(issue?.nextActionHour),
        };
      }
      if (fieldWithId(fields.agent)?.fieldId === fieldId) {
        return {
          agentOptionId: stringOrNull(issue?.agentOptionId),
        };
      }
      if (
        fieldWithId(fields.dependedIssueUrlSeparatedByComma)?.fieldId ===
        fieldId
      ) {
        return {
          dependedIssueUrls: stringArrayOrNull(issue?.dependedIssueUrls),
        };
      }
      if (fieldWithId(fields.story)?.fieldId === fieldId) {
        return { story: stringOrNull(issue?.story) };
      }
    }
    return { projectField: null };
  }
  if (method === 'setIssueAgentField') return { agentOptionId: null };
  return { dependedIssueUrls: null };
};

const argsWithOwnerSeenReplayData = (
  method: string,
  args: unknown[],
  ownerSeen: OwnerSeenIssueFields | null,
): unknown[] => {
  if (
    ownerSeen?.headSha !== undefined &&
    (method === 'approvePullRequest' || method === 'mergePullRequest')
  ) {
    return [...args, ownerSeen.headSha];
  }
  if (
    method === 'deleteAllCommentsByUrl' &&
    ownerSeen?.commentIds !== undefined
  ) {
    return [args[0], ownerSeen.commentIds];
  }
  return args;
};

const withLegacyOwnerSeen = (
  item: RateLimitQueuedWrite,
): RateLimitQueuedWrite => {
  if (item.ownerSeen !== undefined) return item;
  if (typeof item.expectedStatusName !== 'string') return item;
  return { ...item, ownerSeen: { status: item.expectedStatusName } };
};

const readQueueItems = (filePath: string): RateLimitQueuedWrite[] => {
  if (!existsSync(filePath)) return [];
  try {
    const value: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!Array.isArray(value)) throw new Error('The queue is not an array');
    if (!value.every(isRateLimitQueuedWrite)) {
      throw new Error('The queue contains an invalid entry');
    }
    return value.map(withLegacyOwnerSeen);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to read rate-limit write queue ${filePath}: ${message}`,
      {
        cause: error,
      },
    );
  }
};

const isRateLimitQueuedWrite = (
  value: unknown,
): value is RateLimitQueuedWrite =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'tokenKey' in value &&
  typeof value.tokenKey === 'string' &&
  'method' in value &&
  typeof value.method === 'string' &&
  'args' in value &&
  Array.isArray(value.args) &&
  'enqueuedAt' in value &&
  typeof value.enqueuedAt === 'string' &&
  'rateLimitResetAt' in value &&
  (value.rateLimitResetAt === null ||
    typeof value.rateLimitResetAt === 'string') &&
  'resendAttempts' in value &&
  typeof value.resendAttempts === 'number' &&
  (!('acceptedAt' in value) || typeof value.acceptedAt === 'string') &&
  (!('pressedAt' in value) || typeof value.pressedAt === 'string') &&
  (!('attemptedAt' in value) || typeof value.attemptedAt === 'string') &&
  (!('expectedStatusName' in value) ||
    value.expectedStatusName === null ||
    typeof value.expectedStatusName === 'string') &&
  (!('completedAt' in value) || typeof value.completedAt === 'string');

const withoutDerivedOwnerSeen = (
  item: RateLimitQueuedWrite,
): RateLimitQueuedWrite => {
  if (
    item.ownerSeen === undefined ||
    typeof item.expectedStatusName !== 'string'
  )
    return item;
  const keys = Object.keys(item.ownerSeen);
  if (keys.length !== 1 || keys[0] !== 'status') return item;
  if (item.ownerSeen.status !== item.expectedStatusName) return item;
  const stored: RateLimitQueuedWrite = { ...item };
  delete stored.ownerSeen;
  return stored;
};

const writeQueueItems = (
  filePath: string,
  items: RateLimitQueuedWrite[],
): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(
    temporaryPath,
    JSON.stringify(items.map(withoutDerivedOwnerSeen)),
    { mode: 0o600 },
  );
  renameSync(temporaryPath, filePath);
};

export const createFileRateLimitWriteQueue = (
  filePath: string,
): RateLimitWriteQueue => {
  const deadLetterFilePath = `${filePath}.dead-letter.json`;
  return {
    append: (item) =>
      writeQueueItems(filePath, [...readQueueItems(filePath), item]),
    list: () => readQueueItems(filePath),
    update: (item) => {
      const items = readQueueItems(filePath);
      const index = items.findIndex((storedItem) => storedItem.id === item.id);
      if (index >= 0) items[index] = item;
      writeQueueItems(filePath, items);
    },
    remove: (id) =>
      writeQueueItems(
        filePath,
        readQueueItems(filePath).filter((item) => item.id !== id),
      ),
    deadLetter: (id) => {
      const items = readQueueItems(filePath);
      const item = items.find((storedItem) => storedItem.id === id);
      if (item === undefined) return;
      const deadLetterItems = readQueueItems(deadLetterFilePath);
      writeQueueItems(deadLetterFilePath, [...deadLetterItems, item]);
      writeQueueItems(
        filePath,
        items.filter((storedItem) => storedItem.id !== id),
      );
    },
  };
};

export const createNonOverlappingRunner = (
  task: () => Promise<void>,
): (() => Promise<void>) => {
  let running = false;
  return (): Promise<void> => {
    if (running) return Promise.resolve();
    running = true;
    try {
      return task().finally(() => {
        running = false;
      });
    } catch (error) {
      running = false;
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  };
};

const isGraphqlErrorResponse = (error: unknown): error is { errors: unknown } =>
  typeof error === 'object' && error !== null && 'errors' in error;

const isGraphqlErrorItem = (item: unknown): item is { type: unknown } =>
  typeof item === 'object' && item !== null && 'type' in item;

const graphqlRateLimitErrorTypeOf = (error: unknown): string | null => {
  if (!isGraphqlErrorResponse(error)) return null;
  const errors = error.errors;
  if (!Array.isArray(errors)) return null;
  for (const item of errors) {
    if (
      isGraphqlErrorItem(item) &&
      typeof item.type === 'string' &&
      (item.type === 'RATE_LIMITED' || item.type === 'RATE_LIMIT')
    ) {
      return item.type;
    }
  }
  return null;
};

export const isRateLimitWriteError = (error: unknown): boolean =>
  error instanceof GitHubRateLimitError ||
  graphqlRateLimitErrorTypeOf(error) !== null ||
  (error instanceof HTTPError && isGitHubRateLimitError(error));

const rateLimitResetAtOf = (error: unknown, nowMs: number): string | null =>
  error instanceof HTTPError
    ? githubRateLimitResetAt(error, nowMs)
    : error instanceof GitHubRateLimitError
      ? error.rateLimitResetAt
      : null;

export const wrapWithRateLimitWriteQueue = <T extends object>(params: {
  target: T;
  methodNames: readonly string[];
  journalOnlyMethodNames?: readonly string[];
  tokenKey: string;
  queue: RateLimitWriteQueue;
  now: () => Date;
  log: (line: string) => void;
  currentExpectedStatusName?: () => string | null;
  currentOwnerSeen?: () => OwnerSeenIssueFields | null;
}): T => {
  const methodNames = new Set(params.methodNames);
  const journalOnlyMethodNames = new Set(params.journalOnlyMethodNames);
  const readCurrentExpectedStatusName =
    params.currentExpectedStatusName ?? currentExpectedStatusName;
  const readCurrentOwnerSeen =
    params.currentOwnerSeen ?? currentOwnerSeenContext;
  return new Proxy(params.target, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (
        typeof property !== 'string' ||
        (!methodNames.has(property) && !journalOnlyMethodNames.has(property)) ||
        NEVER_QUEUED_WRITE_METHODS.has(property) ||
        typeof value !== 'function'
      )
        return value;
      const write = (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args);
        if (
          !methodNames.has(property) ||
          (journalOnlyMethodNames.has(property) && hasConsoleWriteJournal())
        )
          return Promise.resolve(result);
        return Promise.resolve(result).catch((error: unknown) => {
          if (!isRateLimitWriteError(error)) throw error;
          try {
            JSON.stringify(args);
          } catch {
            throw error;
          }
          let expectedStatusName: string | null | undefined;
          if (hasExpectedStatusNameContext()) {
            expectedStatusName = readCurrentExpectedStatusName();
          }
          const contextOwnerSeen = readCurrentOwnerSeen();
          const projectOwnerSeen = PROJECT_REPLAY_METHODS.has(property)
            ? projectOwnerSeenOf(property, args)
            : undefined;
          let ownerSeen: OwnerSeenIssueFields | undefined =
            expectedStatusName === undefined
              ? (contextOwnerSeen ?? projectOwnerSeen)
              : {
                  ...contextOwnerSeen,
                  ...projectOwnerSeen,
                  status: expectedStatusName,
                };
          const guardedField = replayFieldOfMethod[property];
          if (
            guardedField !== undefined &&
            guardedField !== 'state' &&
            ownerSeen?.[guardedField] === undefined &&
            property !== 'approvePullRequest' &&
            property !== 'mergePullRequest'
          ) {
            if (PROJECT_REPLAY_METHODS.has(property)) {
              ownerSeen = { ...ownerSeen, [guardedField]: null };
            } else {
              throw error;
            }
          }
          const acceptedAt = consoleWriteAcceptedAt();
          const pressedAt = consoleWritePressedAt();
          const item: RateLimitQueuedWrite = {
            id: randomUUID(),
            tokenKey: params.tokenKey,
            method: property,
            args: argsWithOwnerSeenReplayData(property, args, contextOwnerSeen),
            enqueuedAt: params.now().toISOString(),
            ...(acceptedAt === undefined ? {} : { acceptedAt }),
            ...(pressedAt === undefined ? {} : { pressedAt }),
            rateLimitResetAt:
              rateLimitResetAtOf(error, params.now().getTime()) ??
              new Date(
                params.now().getTime() + RATE_LIMIT_WRITE_UNKNOWN_RESET_WAIT_MS,
              ).toISOString(),
            resendAttempts: 0,
            ...(expectedStatusName === undefined ? {} : { expectedStatusName }),
            ...(ownerSeen === undefined ? {} : { ownerSeen }),
          };
          params.queue.append(item);
          params.log(
            `[console-write-queue] enqueued id=${item.id} method=${item.method} tokenKey=${item.tokenKey}`,
          );
          const queuedResult: QueuedRateLimitWriteResult = {
            ok: true,
            queued: true,
            queueEntryId: item.id,
          };
          Object.defineProperties(queuedResult, {
            error: {
              value: error instanceof Error ? error.message : String(error),
              enumerable: false,
            },
            rateLimitResetAt: {
              value: item.rateLimitResetAt,
              enumerable: false,
            },
          });
          return queuedResult;
        });
      };
      return (...args: unknown[]) =>
        hasConsoleWriteJournal()
          ? recordConsoleWrite(
              property,
              args,
              () => write(...args),
              CREATE_METHODS.has(property)
                ? (attempt: ConsoleAttemptedWrite) => {
                    if (!hasConsoleCreateConfirmationReads(target)) {
                      throw new Error(
                        `${property} confirmation reads are unavailable`,
                      );
                    }
                    return findAcceptedConsoleCreate(
                      {
                        id: `${property}:${attempt.attemptedAt}`,
                        tokenKey: params.tokenKey,
                        method: property,
                        args,
                        enqueuedAt: attempt.attemptedAt,
                        rateLimitResetAt: null,
                        resendAttempts: 0,
                        attemptedAt: attempt.attemptedAt,
                      },
                      () => target,
                    );
                  }
                : () => findAcceptedConsoleUpdate(property, args, target),
            )
          : write(...args);
    },
  });
};

export const resendQueuedRateLimitWrites = async (params: {
  queue: RateLimitWriteQueue;
  resolveTarget: (
    tokenKey: string,
    item: RateLimitQueuedWrite,
  ) => Record<string, (...args: unknown[]) => Promise<unknown>> | undefined;
  retainFailed?: boolean;
  continueAfterFailedCheck?:
    boolean | ((error: unknown, resendAttempts: number) => boolean);
  onFailedCheckAtAttemptCap?: (
    item: RateLimitQueuedWrite,
    error: unknown,
  ) => boolean | Promise<boolean>;
  shouldSend?: (item: RateLimitQueuedWrite) => Promise<boolean>;
  confirmAcceptedBeforeRestart?: (
    item: RateLimitQueuedWrite,
  ) => Promise<boolean>;
  now: () => Date;
  log: (line: string) => void;
}): Promise<{ sent: number; failed: number; waitingUntil: string | null }> => {
  let sent = 0;
  let failed = 0;
  let waitingUntil: string | null = null;
  const locallyRemovedIds = new Set<string>();
  const completedRateLimitWriteIds =
    completedRateLimitWriteIdsByQueue.get(params.queue) ?? new Set<string>();
  completedRateLimitWriteIdsByQueue.set(
    params.queue,
    completedRateLimitWriteIds,
  );
  const originalList = params.queue.list.bind(params.queue);
  const removeLocally = (id: string): void => {
    params.queue.remove(id);
    locallyRemovedIds.add(id);
    if (originalList().some((item) => item.id === id)) {
      params.queue.list = () =>
        originalList().filter((item) => !locallyRemovedIds.has(item.id));
    }
  };
  const queueItems = params.queue.list();
  for (const queuedItem of queueItems) {
    const item =
      params.queue.list().find((candidate) => candidate.id === queuedItem.id) ??
      queuedItem;
    if (locallyRemovedIds.has(item.id)) continue;
    if (
      item.completedAt !== undefined ||
      (completedRateLimitWriteIds.has(item.id) &&
        !(
          CREATE_METHODS.has(item.method) &&
          item.attemptedAt !== undefined &&
          params.confirmAcceptedBeforeRestart !== undefined
        ))
    ) {
      try {
        removeLocally(item.id);
        sent += 1;
      } catch (error) {
        failed += 1;
        params.log(
          `[console-write-queue] id=${item.id} method=${item.method} failure ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      }
      continue;
    }
    if (
      item.rateLimitResetAt !== null &&
      new Date(item.rateLimitResetAt).getTime() > params.now().getTime()
    ) {
      waitingUntil = item.rateLimitResetAt;
      break;
    }
    if (params.shouldSend !== undefined) {
      let shouldSend: boolean;
      try {
        shouldSend = await params.shouldSend(item);
      } catch (error) {
        failed += 1;
        params.log(
          `[console-write-queue] id=${item.id} method=${item.method} failure ${error instanceof Error ? error.message : String(error)}`,
        );
        if (isRateLimitWriteError(error)) {
          waitingUntil =
            rateLimitResetAtOf(error, params.now().getTime()) ??
            new Date(
              params.now().getTime() + RATE_LIMIT_WRITE_UNKNOWN_RESET_WAIT_MS,
            ).toISOString();
          item.rateLimitResetAt = waitingUntil;
          params.queue.update({ ...item, rateLimitResetAt: waitingUntil });
          break;
        }
        const resendAttempts = item.resendAttempts + 1;
        if (
          params.retainFailed &&
          item.resendAttempts < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS &&
          resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS
        ) {
          params.log(
            `[console-write-queue] id=${item.id} method=${item.method} failed after ${resendAttempts} attempts: ${error instanceof Error ? error.message : String(error)}`,
          );
          const handled =
            (await params.onFailedCheckAtAttemptCap?.(item, error)) === true;
          if (handled) removeLocally(item.id);
        }
        if (
          !params.retainFailed &&
          resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS
        ) {
          params.queue.deadLetter(item.id);
          params.log(
            `[console-write-queue] id=${item.id} method=${item.method} moved to dead letter after ${resendAttempts} attempts`,
          );
        } else {
          params.queue.update({ ...item, resendAttempts });
        }
        waitingUntil = null;
        if (
          params.continueAfterFailedCheck === true ||
          (typeof params.continueAfterFailedCheck === 'function' &&
            params.continueAfterFailedCheck(error, resendAttempts))
        )
          continue;
        break;
      }
      if (!shouldSend) {
        removeLocally(item.id);
        params.log(
          `[console-write-queue] id=${item.id} method=${item.method} skipped`,
        );
        continue;
      }
    }
    if (
      CREATE_METHODS.has(item.method) &&
      item.attemptedAt !== undefined &&
      params.confirmAcceptedBeforeRestart !== undefined
    ) {
      try {
        const accepted = await params.confirmAcceptedBeforeRestart(item);
        if (accepted) {
          completedRateLimitWriteIds.add(item.id);
          const completedItem = {
            ...item,
            completedAt: params.now().toISOString(),
          };
          params.queue.update(completedItem);
          removeLocally(item.id);
          sent += 1;
          params.log(
            `[console-write-queue] id=${item.id} method=${item.method} success`,
          );
          continue;
        }
      } catch (error) {
        failed += 1;
        params.log(
          `[console-write-queue] id=${item.id} method=${item.method} failure ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      }
    }
    const target = params.resolveTarget(item.tokenKey, item);
    if (target === undefined || typeof target[item.method] !== 'function') {
      if (!params.retainFailed) params.queue.deadLetter(item.id);
      failed += 1;
      params.log(
        `[console-write-queue] id=${item.id} method=${item.method} tokenKey=${item.tokenKey} failure target unavailable`,
      );
      continue;
    }
    const attemptedAt =
      CREATE_METHODS.has(item.method) && item.attemptedAt === undefined
        ? params.now().toISOString()
        : item.attemptedAt;
    if (attemptedAt !== item.attemptedAt) {
      item.attemptedAt = attemptedAt;
      try {
        params.queue.update({ ...item, attemptedAt });
      } catch (error) {
        failed += 1;
        params.log(
          `[console-write-queue] id=${item.id} method=${item.method} failure ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      }
    }
    try {
      await target[item.method](...item.args);
      completedRateLimitWriteIds.add(item.id);
      const completedItem = {
        ...item,
        completedAt: params.now().toISOString(),
      };
      params.queue.update(completedItem);
      removeLocally(item.id);
      sent += 1;
      params.log(
        `[console-write-queue] id=${item.id} method=${item.method} success`,
      );
    } catch (error) {
      failed += 1;
      const rateLimited = isRateLimitWriteError(error);
      const completed = completedRateLimitWriteIds.has(item.id);
      const resendAttempts = item.resendAttempts + 1;
      if (params.retainFailed && !rateLimited && !completed) {
        params.queue.update({ ...item, resendAttempts });
        if (resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS) {
          params.log(
            `[console-write-queue] id=${item.id} route=${item.tokenKey} failed after ${resendAttempts} attempts: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        continue;
      }
      params.log(
        `[console-write-queue] id=${item.id} method=${item.method} failure ${error instanceof Error ? error.message : String(error)}`,
      );
      if (completed) {
        break;
      }
      if (rateLimited) {
        waitingUntil =
          rateLimitResetAtOf(error, params.now().getTime()) ??
          (params.retainFailed
            ? null
            : new Date(
                params.now().getTime() + RATE_LIMIT_WRITE_UNKNOWN_RESET_WAIT_MS,
              ).toISOString());
        item.rateLimitResetAt = waitingUntil;
        params.queue.update({ ...item, rateLimitResetAt: waitingUntil });
        break;
      }
      if (
        !params.retainFailed &&
        resendAttempts >= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS
      ) {
        params.queue.deadLetter(item.id);
        params.log(
          `[console-write-queue] id=${item.id} method=${item.method} moved to dead letter after ${resendAttempts} attempts`,
        );
      } else {
        params.queue.update({ ...item, resendAttempts });
      }
      waitingUntil = null;
      break;
    }
  }
  return { sent, failed, waitingUntil };
};
