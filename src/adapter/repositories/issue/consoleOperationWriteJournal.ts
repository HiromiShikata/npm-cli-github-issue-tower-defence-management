import { AsyncLocalStorage } from 'node:async_hooks';

export type ConsoleCompletedWrite = {
  method: string;
  argsJson: string;
  result: unknown;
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

export const runWithWriteJournal = <T>(
  journal: ConsoleWriteJournal,
  task: () => Promise<T>,
): Promise<T> => currentWriteJournal.run(journal, task);

export const recordConsoleWrite = async (
  method: string,
  args: unknown[],
  write: () => Promise<unknown>,
): Promise<unknown> => {
  const journal = currentWriteJournal.getStore();
  if (journal === undefined) return write();

  const argsJson = JSON.stringify(args);
  const recorded = journal.completed.find(
    (entry) => entry.method === method && entry.argsJson === argsJson,
  );
  if (recorded !== undefined) return recorded.result;
  const result = await write();
  const completed = { method, argsJson, result };
  journal.completed.push(completed);
  await journal.onRecorded(completed);
  return result;
};
