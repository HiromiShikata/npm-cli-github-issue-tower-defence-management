import { AsyncLocalStorage } from 'node:async_hooks';

export type ConsoleCompletedWrite = {
  method: string;
  argsJson: string;
  result?: unknown;
  attemptedAt?: string;
};

type ConsoleWriteJournal = {
  acceptedAt?: string;
  completed: ConsoleCompletedWrite[];
  onRecorded: (write: ConsoleCompletedWrite) => Promise<void>;
};

const currentWriteJournal = new AsyncLocalStorage<ConsoleWriteJournal>();

export const consoleWriteAcceptedAt = (): string | undefined =>
  currentWriteJournal.getStore()?.acceptedAt;

export const hasConsoleWriteJournal = (): boolean =>
  currentWriteJournal.getStore() !== undefined;

export const consoleWriteAttemptedAt = (
  method: string,
  args: unknown[],
): string | undefined => {
  const journal = currentWriteJournal.getStore();
  if (journal === undefined) return undefined;
  const argsJson = JSON.stringify(args);
  return journal.completed.find(
    (entry) =>
      entry.method === method &&
      entry.argsJson === argsJson &&
      entry.attemptedAt !== undefined,
  )?.attemptedAt;
};

export const runWithWriteJournal = <T>(
  journal: ConsoleWriteJournal,
  task: () => Promise<T>,
): Promise<T> => currentWriteJournal.run(journal, task);

export const recordConsoleWrite = async (
  method: string,
  args: unknown[],
  write: () => Promise<unknown>,
  attemptedAt?: string,
): Promise<unknown> => {
  const journal = currentWriteJournal.getStore();
  if (journal === undefined) return write();

  const argsJson = JSON.stringify(args);
  const recorded = journal.completed.find(
    (entry) => entry.method === method && entry.argsJson === argsJson,
  );
  if (recorded !== undefined && Object.hasOwn(recorded, 'result')) {
    return recorded.result;
  }
  if (recorded !== undefined) {
    const result = await write();
    recorded.result = result;
    delete recorded.attemptedAt;
    await journal.onRecorded(recorded);
    return result;
  }
  if (attemptedAt !== undefined) {
    const attempted: ConsoleCompletedWrite = { method, argsJson, attemptedAt };
    journal.completed.push(attempted);
    const result = await write();
    attempted.result = result;
    delete attempted.attemptedAt;
    await journal.onRecorded(attempted);
    return result;
  }
  const result = await write();
  const completed = { method, argsJson, result };
  journal.completed.push(completed);
  await journal.onRecorded(completed);
  return result;
};
