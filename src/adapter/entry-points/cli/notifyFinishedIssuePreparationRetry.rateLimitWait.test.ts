import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  createRateLimitWaitBudget,
  createRateLimitWaitRunner,
  notifyFinishedIssuePreparationRunWithRetry,
} from './notifyFinishedIssuePreparationRetry';

const RATE_LIMIT_WAIT_CAP_MILLISECONDS = 65 * 60 * 1000;
const UNKNOWN_RESET_WAIT_MILLISECONDS = 60000;
const FIXED_NOW_MILLISECONDS = Date.parse('2027-01-01T00:00:00.000Z');

const rateLimitError = (
  rateLimitResetAt: string | null,
): GitHubRateLimitError =>
  new GitHubRateLimitError(
    'HTTP 403 GitHub API rate limit exceeded',
    rateLimitResetAt,
  );

const resetAtAfter = (offsetMilliseconds: number): string =>
  new Date(FIXED_NOW_MILLISECONDS + offsetMilliseconds).toISOString();

const runWithRecordedDependencies = (
  notifyOnce: () => Promise<void>,
  nowMilliseconds: number = FIXED_NOW_MILLISECONDS,
): {
  completion: Promise<void>;
  sleptMilliseconds: number[];
} => {
  const sleptMilliseconds: number[] = [];
  // Built as a variable, not an inline literal, so the injected clock does not
  // trip excess-property checks against the current parameter type.
  const dependencies = {
    sleep: async (milliseconds: number): Promise<void> => {
      sleptMilliseconds.push(milliseconds);
    },
    writeLine: (_line: string): void => undefined,
    writeAttemptFailure: (_error: unknown): void => undefined,
    now: (): number => nowMilliseconds,
  };
  const completion = notifyFinishedIssuePreparationRunWithRetry(
    notifyOnce,
    dependencies,
  );
  return { completion, sleptMilliseconds };
};

const sumOf = (values: number[]): number =>
  values.reduce((total, value) => total + value, 0);

describe('notifyFinishedIssuePreparationRunWithRetry waiting for a rate-limit reset', () => {
  it.each([
    {
      name: 'a reset 1 second after now',
      resetOffsetMilliseconds: 1000,
    },
    {
      name: 'a reset 5 minutes after now',
      resetOffsetMilliseconds: 5 * 60 * 1000,
    },
    {
      name: 'a reset 60 minutes after now',
      resetOffsetMilliseconds: 60 * 60 * 1000,
    },
  ])(
    'sleeps until the reset time, then succeeds on the rerun, for $name',
    async ({ resetOffsetMilliseconds }) => {
      const notifyOnce = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(
          rateLimitError(resetAtAfter(resetOffsetMilliseconds)),
        )
        .mockResolvedValueOnce();

      const run = runWithRecordedDependencies(notifyOnce);

      await expect(run.completion).resolves.toBeUndefined();
      expect(run.sleptMilliseconds).toEqual([resetOffsetMilliseconds]);
      expect(notifyOnce).toHaveBeenCalledTimes(2);
    },
  );

  it('does not count waiting attempts toward the three attempts of other errors', async () => {
    const firstOtherError = new Error('GitHub API returned 502');
    const secondOtherError = new Error('GitHub API returned 503');
    const thirdOtherError = new Error('GitHub API returned 504');
    const resetOffsetMilliseconds = 60000;
    const notifyOnce = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(
        rateLimitError(resetAtAfter(resetOffsetMilliseconds)),
      )
      .mockRejectedValueOnce(firstOtherError)
      .mockRejectedValueOnce(secondOtherError)
      .mockRejectedValueOnce(thirdOtherError);

    const run = runWithRecordedDependencies(notifyOnce);

    await expect(run.completion).rejects.toBe(thirdOtherError);
    expect(notifyOnce).toHaveBeenCalledTimes(4);
    expect(run.sleptMilliseconds).toEqual([
      resetOffsetMilliseconds,
      30000,
      60000,
    ]);
  });

  it('waits again for each consecutive rate-limit rejection before a success', async () => {
    const notifyOnce = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(rateLimitError(resetAtAfter(10000)))
      .mockRejectedValueOnce(rateLimitError(resetAtAfter(20000)))
      .mockRejectedValueOnce(rateLimitError(resetAtAfter(30000)))
      .mockResolvedValueOnce();

    const run = runWithRecordedDependencies(notifyOnce);

    await expect(run.completion).resolves.toBeUndefined();
    expect(run.sleptMilliseconds).toEqual([10000, 20000, 30000]);
    expect(notifyOnce).toHaveBeenCalledTimes(4);
  });

  it.each([
    { name: 'a null reset time', rateLimitResetAt: null },
    { name: 'an empty reset time', rateLimitResetAt: '' },
    { name: 'an unparseable reset time', rateLimitResetAt: 'not-a-timestamp' },
  ])(
    'sleeps 60 seconds per wait and repeats when the reset time is $name',
    async ({ rateLimitResetAt }) => {
      const notifyOnce = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(rateLimitError(rateLimitResetAt))
        .mockRejectedValueOnce(rateLimitError(rateLimitResetAt))
        .mockRejectedValueOnce(rateLimitError(rateLimitResetAt))
        .mockResolvedValueOnce();

      const run = runWithRecordedDependencies(notifyOnce);

      await expect(run.completion).resolves.toBeUndefined();
      expect(run.sleptMilliseconds).toEqual([
        UNKNOWN_RESET_WAIT_MILLISECONDS,
        UNKNOWN_RESET_WAIT_MILLISECONDS,
        UNKNOWN_RESET_WAIT_MILLISECONDS,
      ]);
      expect(notifyOnce).toHaveBeenCalledTimes(4);
    },
  );

  it.each([
    {
      name: 'a null reset time',
      rateLimitResetAt: null,
    },
    {
      name: 'a reset time 2 hours after now, beyond the cap',
      rateLimitResetAt: resetAtAfter(2 * 60 * 60 * 1000),
    },
  ])(
    'stops waiting within the 65 minute cap and rejects with the rate-limit error for $name',
    async ({ rateLimitResetAt }) => {
      const finalRateLimitError = rateLimitError(rateLimitResetAt);
      const notifyOnce = jest
        .fn<Promise<void>, []>()
        .mockRejectedValue(finalRateLimitError);

      const run = runWithRecordedDependencies(notifyOnce);

      await expect(run.completion).rejects.toBe(finalRateLimitError);
      expect(sumOf(run.sleptMilliseconds)).toBeLessThanOrEqual(
        RATE_LIMIT_WAIT_CAP_MILLISECONDS,
      );
      expect(notifyOnce).toHaveBeenCalledTimes(
        run.sleptMilliseconds.length + 1,
      );
    },
  );

  it('uses the whole 65 minute cap when the reset time is unknown, not less', async () => {
    const notifyOnce = jest
      .fn<Promise<void>, []>()
      .mockRejectedValue(rateLimitError(null));

    const run = runWithRecordedDependencies(notifyOnce);

    await expect(run.completion).rejects.toBeInstanceOf(GitHubRateLimitError);
    const totalWaitedMilliseconds = sumOf(run.sleptMilliseconds);
    expect(totalWaitedMilliseconds).toBeLessThanOrEqual(
      RATE_LIMIT_WAIT_CAP_MILLISECONDS,
    );
    expect(totalWaitedMilliseconds).toBeGreaterThanOrEqual(
      RATE_LIMIT_WAIT_CAP_MILLISECONDS - UNKNOWN_RESET_WAIT_MILLISECONDS,
    );
  });

  it('keeps other errors on the existing schedule of 30 and 60 seconds with three attempts', async () => {
    const firstError = new Error('GitHub API returned 502');
    const secondError = new Error('GitHub API returned 503');
    const thirdError = new Error('GitHub API returned 504');
    const notifyOnce = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError)
      .mockRejectedValueOnce(thirdError);

    const run = runWithRecordedDependencies(notifyOnce);

    await expect(run.completion).rejects.toBe(thirdError);
    expect(notifyOnce).toHaveBeenCalledTimes(3);
    expect(run.sleptMilliseconds).toEqual([30000, 60000]);
  });

  it('is still alive while waiting: does not finish before the reset time and reruns after it', async () => {
    const resetOffsetMilliseconds = 120000;
    const notifyOnce = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(
        rateLimitError(resetAtAfter(resetOffsetMilliseconds)),
      )
      .mockResolvedValueOnce();
    let releaseWait: () => void = () => undefined;
    const sleptMilliseconds: number[] = [];
    // Controllable sleep: the wait lasts until the test releases it, so the
    // test observes the run while it is waiting for the reset time.
    const dependencies = {
      sleep: (milliseconds: number): Promise<void> => {
        sleptMilliseconds.push(milliseconds);
        return new Promise<void>((resolve) => {
          releaseWait = resolve;
        });
      },
      writeLine: (_line: string): void => undefined,
      writeAttemptFailure: (_error: unknown): void => undefined,
      now: (): number => FIXED_NOW_MILLISECONDS,
    };
    let finished = false;
    const completion = notifyFinishedIssuePreparationRunWithRetry(
      notifyOnce,
      dependencies,
    ).then(() => {
      finished = true;
    });

    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(sleptMilliseconds).toEqual([resetOffsetMilliseconds]);
    expect(notifyOnce).toHaveBeenCalledTimes(1);
    expect(finished).toBe(false);

    releaseWait();
    await completion;

    expect(finished).toBe(true);
    expect(notifyOnce).toHaveBeenCalledTimes(2);
  });
});

describe('rate-limit wait for a reset time that is not in the future', () => {
  it.each([
    { name: 'a reset time equal to now', resetOffsetMilliseconds: 0 },
    {
      name: 'a reset time 1 second before now',
      resetOffsetMilliseconds: -1000,
    },
  ])(
    'waits the unknown-reset interval of 60 seconds and runs again for $name',
    async ({ resetOffsetMilliseconds }) => {
      const notifyOnce = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(
          rateLimitError(resetAtAfter(resetOffsetMilliseconds)),
        )
        .mockResolvedValueOnce(undefined);

      const { completion, sleptMilliseconds } =
        runWithRecordedDependencies(notifyOnce);
      await completion;

      expect(sleptMilliseconds).toEqual([UNKNOWN_RESET_WAIT_MILLISECONDS]);
      expect(notifyOnce).toHaveBeenCalledTimes(2);
    },
  );
});

describe('rate-limit wait budget shared by every wait site', () => {
  it('stops the second wait site when the combined wait would pass the 65 minute cap', async () => {
    const budget = createRateLimitWaitBudget();
    const sleptMilliseconds: number[] = [];
    const dependencies = {
      sleep: async (milliseconds: number): Promise<void> => {
        sleptMilliseconds.push(milliseconds);
      },
      writeLine: (_line: string): void => undefined,
      now: (): number => FIXED_NOW_MILLISECONDS,
      budget,
    };
    const firstSite = createRateLimitWaitRunner(dependencies);
    const secondSite = createRateLimitWaitRunner(dependencies);
    const firstWaitMilliseconds = 64 * 60 * 1000;
    const secondWaitMilliseconds = 2 * 60 * 1000;

    await firstSite(
      jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(
          rateLimitError(resetAtAfter(firstWaitMilliseconds)),
        )
        .mockResolvedValueOnce(undefined),
    );
    await expect(
      secondSite(
        jest
          .fn<Promise<void>, []>()
          .mockRejectedValueOnce(
            rateLimitError(resetAtAfter(secondWaitMilliseconds)),
          )
          .mockResolvedValueOnce(undefined),
      ),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);

    expect(sleptMilliseconds).toEqual([firstWaitMilliseconds]);
    expect(sumOf(sleptMilliseconds)).toBeLessThanOrEqual(
      RATE_LIMIT_WAIT_CAP_MILLISECONDS,
    );
  });
});
