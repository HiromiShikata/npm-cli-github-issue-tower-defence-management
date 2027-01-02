import fs from 'fs';
import path from 'path';

export const DEFERRED_CONSOLE_WRITE_RETRY_INTERVAL_MS = 100;
export const DEFERRED_CONSOLE_WRITE_STILL_LOCKED_NOTICE_INTERVAL_MS = 5000;
const consoleWriteLockStaleTimeoutMs = 30 * 1000;

export type DeferredConsoleWriteOutcome = 'written' | 'deferred';

export type DeferConsoleWriteInput = {
  queueKey: string;
  lockPath: string;
  write: () => void;
  coalesceKey?: string;
  onError: (error: unknown) => void;
  onLockUnavailable?: () => void;
  onStillLocked?: () => void;
  onLockAcquired?: () => void;
  onLockReleased?: () => void;
};

type DeferredConsoleWrite = Omit<
  DeferConsoleWriteInput,
  'queueKey' | 'lockPath'
>;

const deferredConsoleWritesByQueueKey = new Map<
  string,
  {
    lockPath: string;
    writes: DeferredConsoleWrite[];
    lockBusyAttempts: number;
    timer: ReturnType<typeof setTimeout>;
  }
>();

const pendingWaiters: Array<() => void> = [];

const errorCode = (error: unknown): string | null => {
  if (error === null || typeof error !== 'object') return null;
  if (!('code' in error)) return null;
  const code = error.code;
  return typeof code === 'string' ? code : null;
};

const tryCreateLock = (lockPath: string): boolean => {
  try {
    const fileDescriptor = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    );
    fs.closeSync(fileDescriptor);
    return true;
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false;
    throw error;
  }
};

const acquireLock = (lockPath: string): boolean => {
  if (tryCreateLock(lockPath)) return true;
  try {
    const stats = fs.statSync(lockPath);
    if (Date.now() - stats.mtimeMs < consoleWriteLockStaleTimeoutMs) {
      return false;
    }
    fs.unlinkSync(lockPath);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  return tryCreateLock(lockPath);
};

const releaseLock = (lockPath: string): void => {
  try {
    fs.unlinkSync(lockPath);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
};

const notifyWaitersIfEmpty = (): void => {
  if (deferredConsoleWritesByQueueKey.size !== 0) return;
  while (pendingWaiters.length > 0) pendingWaiters.shift()?.();
};

const runWrite = (
  lockPath: string,
  deferredWrite: DeferredConsoleWrite,
): void => {
  try {
    deferredWrite.onLockAcquired?.();
    deferredWrite.write();
  } catch (error) {
    deferredWrite.onError(error);
  } finally {
    deferredWrite.onLockReleased?.();
    releaseLock(lockPath);
  }
};

const drainQueue = (queueKey: string): void => {
  const queue = deferredConsoleWritesByQueueKey.get(queueKey);
  if (queue === undefined) return;
  const deferredWrite = queue.writes[0];
  if (deferredWrite === undefined) {
    clearTimeout(queue.timer);
    deferredConsoleWritesByQueueKey.delete(queueKey);
    notifyWaitersIfEmpty();
    return;
  }
  let lockAcquired: boolean;
  try {
    lockAcquired = acquireLock(queue.lockPath);
  } catch (error) {
    deferredWrite.onError(error);
    queue.writes.shift();
    drainQueue(queueKey);
    return;
  }
  if (!lockAcquired) {
    queue.lockBusyAttempts += 1;
    const attemptsPerNotice =
      DEFERRED_CONSOLE_WRITE_STILL_LOCKED_NOTICE_INTERVAL_MS /
      DEFERRED_CONSOLE_WRITE_RETRY_INTERVAL_MS;
    if (queue.lockBusyAttempts % attemptsPerNotice === 0) {
      deferredWrite.onStillLocked?.();
    }
    queue.timer = setTimeout(
      () => drainQueue(queueKey),
      DEFERRED_CONSOLE_WRITE_RETRY_INTERVAL_MS,
    );
    return;
  }
  queue.writes.shift();
  runWrite(queue.lockPath, deferredWrite);
  drainQueue(queueKey);
};

const enqueueWrite = (input: DeferConsoleWriteInput): void => {
  const existingQueue = deferredConsoleWritesByQueueKey.get(input.queueKey);
  const deferredWrite: DeferredConsoleWrite = {
    write: input.write,
    coalesceKey: input.coalesceKey,
    onError: input.onError,
    onLockUnavailable: input.onLockUnavailable,
    onStillLocked: input.onStillLocked,
    onLockAcquired: input.onLockAcquired,
    onLockReleased: input.onLockReleased,
  };
  if (existingQueue !== undefined) {
    if (input.coalesceKey !== undefined) {
      const existingIndex = existingQueue.writes.findIndex(
        ({ coalesceKey }) => coalesceKey === input.coalesceKey,
      );
      if (existingIndex !== -1) {
        existingQueue.writes[existingIndex] = deferredWrite;
        return;
      }
    }
    existingQueue.writes.push(deferredWrite);
    return;
  }
  const queue = {
    lockPath: input.lockPath,
    writes: [deferredWrite],
    lockBusyAttempts: 0,
    timer: setTimeout(
      () => drainQueue(input.queueKey),
      DEFERRED_CONSOLE_WRITE_RETRY_INTERVAL_MS,
    ),
  };
  deferredConsoleWritesByQueueKey.set(input.queueKey, queue);
};

export const deferConsoleWriteUntilLockIsFree = (
  input: DeferConsoleWriteInput,
): DeferredConsoleWriteOutcome => {
  fs.mkdirSync(path.dirname(input.lockPath), { recursive: true });
  if (deferredConsoleWritesByQueueKey.has(input.queueKey)) {
    enqueueWrite(input);
    return 'deferred';
  }
  if (!acquireLock(input.lockPath)) {
    input.onLockUnavailable?.();
    enqueueWrite(input);
    return 'deferred';
  }
  runWrite(input.lockPath, input);
  return 'written';
};

export const hasPendingDeferredConsoleWrites = (): boolean =>
  deferredConsoleWritesByQueueKey.size > 0;

export const hasPendingDeferredConsoleWritesFor = (queueKey: string): boolean =>
  deferredConsoleWritesByQueueKey.has(queueKey);

export const waitForDeferredConsoleWrites = (): Promise<void> => {
  if (!hasPendingDeferredConsoleWrites()) return Promise.resolve();
  return new Promise((resolve) => pendingWaiters.push(resolve));
};
