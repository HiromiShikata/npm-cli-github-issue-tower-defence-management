import { AsyncLocalStorage } from 'node:async_hooks';
import { isGitHubRateLimitError } from './githubRateLimitRetry';

export class UnknownConsoleWriteOutcomeError extends Error {}

export type ConsoleCompletedWrite = {
  method: string;
  argsJson: string;
  result: unknown;
};

export type ConsoleAttemptedWrite = {
  method: string;
  argsJson: string;
  attemptedAt: string;
};

type ConsoleWriteJournal = {
  acceptedAt?: string;
  pressedAt?: string;
  completed: ConsoleCompletedWrite[];
  attempted: ConsoleAttemptedWrite[];
  now: () => Date;
  onRecorded: (write: ConsoleCompletedWrite) => Promise<void>;
  onAttempted: (write: ConsoleAttemptedWrite) => Promise<void>;
};

const currentWriteJournal = new AsyncLocalStorage<ConsoleWriteJournal>();

export const consoleWriteAcceptedAt = (): string | undefined =>
  currentWriteJournal.getStore()?.acceptedAt;

export const consoleWritePressedAt = (): string | undefined =>
  currentWriteJournal.getStore()?.pressedAt;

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
  confirmAccepted?: (
    attempt: ConsoleAttemptedWrite,
  ) => Promise<{ accepted: true; result: unknown } | null>,
): Promise<unknown> => {
  const journal = currentWriteJournal.getStore();
  if (journal === undefined) return write();

  const argsJson = JSON.stringify(args);
  const recorded = journal.completed.find(
    (entry) => entry.method === method && entry.argsJson === argsJson,
  );
  if (recorded !== undefined) return recorded.result;
  const previousAttempt = journal.attempted.find(
    (entry) => entry.method === method && entry.argsJson === argsJson,
  );
  if (previousAttempt !== undefined && confirmAccepted === undefined) {
    throw new UnknownConsoleWriteOutcomeError(`Unknown outcome for ${method}`);
  }
  if (previousAttempt !== undefined && confirmAccepted !== undefined) {
    let confirmed: { accepted: true; result: unknown } | null;
    try {
      confirmed = await confirmAccepted(previousAttempt);
    } catch (error) {
      if (isGitHubRateLimitError(error)) throw error;
      throw new UnknownConsoleWriteOutcomeError(
        `Unknown outcome for ${method}`,
        {
          cause: error,
        },
      );
    }
    if (confirmed !== null) {
      const completed = {
        method,
        argsJson,
        result: confirmed.result,
      };
      journal.completed.push(completed);
      await journal.onRecorded(completed);
      return confirmed.result;
    }
  }
  const attempted = {
    method,
    argsJson,
    attemptedAt: journal.now().toISOString(),
  };
  const attemptedIndex = journal.attempted.findIndex(
    (entry) => entry.method === method && entry.argsJson === argsJson,
  );
  if (attemptedIndex < 0) {
    journal.attempted.push(attempted);
  } else {
    journal.attempted[attemptedIndex] = attempted;
  }
  await journal.onAttempted(attempted);
  let result: unknown;
  try {
    result = await write();
  } catch (error) {
    if (isGitHubRateLimitError(error)) {
      const index = journal.attempted.indexOf(attempted);
      if (index >= 0) journal.attempted.splice(index, 1);
      await journal.onAttempted(attempted);
    }
    throw error;
  }
  const completed = { method, argsJson, result };
  journal.completed.push(completed);
  await journal.onRecorded(completed);
  return result;
};
