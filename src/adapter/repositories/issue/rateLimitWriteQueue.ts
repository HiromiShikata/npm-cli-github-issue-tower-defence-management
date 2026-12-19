import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { GitHubRateLimitError } from './githubRateLimitRetry';

export type RateLimitQueuedWrite = {
  id: string;
  tokenKey: string;
  method: string;
  args: unknown[];
  enqueuedAt: string;
  rateLimitResetAt: string | null;
};

export type RateLimitWriteQueue = {
  append(item: RateLimitQueuedWrite): void;
  list(): RateLimitQueuedWrite[];
  remove(id: string): void;
};

const readQueueItems = (filePath: string): RateLimitQueuedWrite[] => {
  if (!existsSync(filePath)) return [];
  try {
    const value: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!Array.isArray(value)) throw new Error('The queue is not an array');
    if (!value.every(isRateLimitQueuedWrite)) {
      throw new Error('The queue contains an invalid entry');
    }
    return value;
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
    typeof value.rateLimitResetAt === 'string');

const writeQueueItems = (
  filePath: string,
  items: RateLimitQueuedWrite[],
): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify(items));
  renameSync(temporaryPath, filePath);
};

export const createFileRateLimitWriteQueue = (
  filePath: string,
): RateLimitWriteQueue => ({
  append: (item) =>
    writeQueueItems(filePath, [...readQueueItems(filePath), item]),
  list: () => readQueueItems(filePath),
  remove: (id) =>
    writeQueueItems(
      filePath,
      readQueueItems(filePath).filter((item) => item.id !== id),
    ),
});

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
  graphqlRateLimitErrorTypeOf(error) !== null;

const rateLimitResetAtOf = (error: unknown): string | null =>
  error instanceof GitHubRateLimitError ? error.rateLimitResetAt : null;

export const wrapWithRateLimitWriteQueue = <T extends object>(params: {
  target: T;
  methodNames: readonly string[];
  tokenKey: string;
  queue: RateLimitWriteQueue;
  now: () => Date;
  log: (line: string) => void;
}): T => {
  const methodNames = new Set(params.methodNames);
  return new Proxy(params.target, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (
        typeof property !== 'string' ||
        !methodNames.has(property) ||
        typeof value !== 'function'
      )
        return value;
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args);
        return Promise.resolve(result).catch((error: unknown) => {
          if (!isRateLimitWriteError(error)) throw error;
          try {
            JSON.stringify(args);
          } catch {
            throw error;
          }
          const item: RateLimitQueuedWrite = {
            id: randomUUID(),
            tokenKey: params.tokenKey,
            method: property,
            args,
            enqueuedAt: params.now().toISOString(),
            rateLimitResetAt: rateLimitResetAtOf(error),
          };
          params.queue.append(item);
          params.log(
            `[console-write-queue] enqueued id=${item.id} method=${item.method} tokenKey=${item.tokenKey}`,
          );
          throw error;
        });
      };
    },
  });
};

export const resendQueuedRateLimitWrites = async (params: {
  queue: RateLimitWriteQueue;
  resolveTarget: (
    tokenKey: string,
  ) => Record<string, (...args: unknown[]) => Promise<unknown>> | undefined;
  now: () => Date;
  log: (line: string) => void;
}): Promise<{ sent: number; failed: number; waitingUntil: string | null }> => {
  let sent = 0;
  let failed = 0;
  let waitingUntil: string | null = null;
  for (const item of params.queue.list()) {
    if (
      item.rateLimitResetAt !== null &&
      new Date(item.rateLimitResetAt).getTime() > params.now().getTime()
    ) {
      waitingUntil = item.rateLimitResetAt;
      break;
    }
    const target = params.resolveTarget(item.tokenKey);
    if (target === undefined || typeof target[item.method] !== 'function') {
      params.queue.remove(item.id);
      failed += 1;
      params.log(
        `[console-write-queue] id=${item.id} method=${item.method} tokenKey=${item.tokenKey} failure target unavailable`,
      );
      continue;
    }
    try {
      await target[item.method](...item.args);
      params.queue.remove(item.id);
      sent += 1;
      params.log(
        `[console-write-queue] id=${item.id} method=${item.method} success`,
      );
    } catch (error) {
      failed += 1;
      params.log(
        `[console-write-queue] id=${item.id} method=${item.method} failure ${error instanceof Error ? error.message : String(error)}`,
      );
      if (isRateLimitWriteError(error)) {
        waitingUntil = rateLimitResetAtOf(error);
        break;
      }
      params.queue.remove(item.id);
    }
  }
  return { sent, failed, waitingUntil };
};
