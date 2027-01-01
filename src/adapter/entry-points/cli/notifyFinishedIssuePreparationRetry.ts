import {
  GitHubRateLimitError,
  Sleep,
} from '../../repositories/issue/githubRateLimitRetry';

export const NOTIFY_FINISHED_ISSUE_PREPARATION_RETRY_DELAYS_MILLISECONDS: readonly number[] =
  [30000, 60000];

export const RATE_LIMIT_WAIT_CAP_MILLISECONDS = 65 * 60 * 1000;
export const RATE_LIMIT_UNKNOWN_RESET_WAIT_MILLISECONDS = 60000;

const MILLISECONDS_PER_SECOND = 1000;

export type RateLimitWaitBudget = {
  waitedMilliseconds: number;
};

export const createRateLimitWaitBudget = (): RateLimitWaitBudget => ({
  waitedMilliseconds: 0,
});

export type RateLimitWaitDependencies = {
  sleep: Sleep;
  now?: () => number;
  writeLine: (line: string) => void;
  budget?: RateLimitWaitBudget;
};

const rateLimitWaitMilliseconds = (
  error: GitHubRateLimitError,
  nowMilliseconds: number,
): number => {
  if (error.rateLimitResetAt === null) {
    return RATE_LIMIT_UNKNOWN_RESET_WAIT_MILLISECONDS;
  }
  const resetMilliseconds = Date.parse(error.rateLimitResetAt);
  if (Number.isNaN(resetMilliseconds)) {
    return RATE_LIMIT_UNKNOWN_RESET_WAIT_MILLISECONDS;
  }
  const untilResetMilliseconds = resetMilliseconds - nowMilliseconds;
  if (untilResetMilliseconds <= 0) {
    return RATE_LIMIT_UNKNOWN_RESET_WAIT_MILLISECONDS;
  }
  return untilResetMilliseconds;
};

export const createRateLimitWaitRunner = (
  dependencies: RateLimitWaitDependencies,
): (<T>(operation: () => Promise<T>) => Promise<T>) => {
  const now = dependencies.now ?? (() => Date.now());
  const budget = dependencies.budget ?? createRateLimitWaitBudget();
  return async <T>(operation: () => Promise<T>): Promise<T> => {
    for (;;) {
      try {
        return await operation();
      } catch (error) {
        if (!(error instanceof GitHubRateLimitError)) {
          throw error;
        }
        const waitMilliseconds = rateLimitWaitMilliseconds(error, now());
        if (
          budget.waitedMilliseconds + waitMilliseconds >
          RATE_LIMIT_WAIT_CAP_MILLISECONDS
        ) {
          throw error;
        }
        budget.waitedMilliseconds += waitMilliseconds;
        dependencies.writeLine(
          `notifyFinishedIssuePreparation rate-limited, waiting ${waitMilliseconds / MILLISECONDS_PER_SECOND} seconds before running it again...`,
        );
        await dependencies.sleep(waitMilliseconds);
      }
    }
  };
};

export const notifyFinishedIssuePreparationRunWithRetry = async (
  notifyOnce: () => Promise<void>,
  dependencies: RateLimitWaitDependencies & {
    writeAttemptFailure: (error: unknown) => void;
  },
): Promise<void> => {
  const runWithRateLimitWait = createRateLimitWaitRunner(dependencies);
  const attemptCount =
    NOTIFY_FINISHED_ISSUE_PREPARATION_RETRY_DELAYS_MILLISECONDS.length + 1;
  for (let attemptNumber = 1; ; attemptNumber += 1) {
    dependencies.writeLine(
      `Calling notifyFinishedIssuePreparation (attempt ${attemptNumber}/${attemptCount})...`,
    );
    const retryDelayMilliseconds =
      NOTIFY_FINISHED_ISSUE_PREPARATION_RETRY_DELAYS_MILLISECONDS.at(
        attemptNumber - 1,
      ) ?? null;
    try {
      await runWithRateLimitWait(notifyOnce);
      return;
    } catch (error) {
      if (error instanceof GitHubRateLimitError) {
        throw error;
      }
      if (retryDelayMilliseconds === null) {
        dependencies.writeLine(
          `notifyFinishedIssuePreparation failed after ${attemptCount} attempts, orphaned-preparation detection will handle cleanup.`,
        );
        throw error;
      }
      dependencies.writeAttemptFailure(error);
      dependencies.writeLine(
        `notifyFinishedIssuePreparation failed, retrying in ${retryDelayMilliseconds / MILLISECONDS_PER_SECOND} seconds...`,
      );
    }
    await dependencies.sleep(retryDelayMilliseconds);
  }
};
