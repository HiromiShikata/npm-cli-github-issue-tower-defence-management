import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  createRateLimitWaitRunner,
  notifyFinishedIssuePreparationRunWithRetry,
} from './notifyFinishedIssuePreparationRetry';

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

  it('waits for a known reset that ends exactly at the 65 minute cap and then succeeds', async () => {
    const resetOffsetMilliseconds = 65 * 60 * 1000;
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
  });

  it('keeps rerunning through exactly 65 minutes of unknown resets until success', async () => {
    const unknownResetWaitCount = 65;
    let attempts = 0;
    const notifyOnce = jest
      .fn<Promise<void>, []>()
      .mockImplementation(async () => {
        attempts += 1;
        if (attempts <= unknownResetWaitCount) {
          throw rateLimitError(null);
        }
      });

    const run = runWithRecordedDependencies(notifyOnce);

    await expect(run.completion).resolves.toBeUndefined();
    expect(run.sleptMilliseconds).toHaveLength(unknownResetWaitCount);
    expect(
      run.sleptMilliseconds.every(
        (milliseconds) => milliseconds === UNKNOWN_RESET_WAIT_MILLISECONDS,
      ),
    ).toBe(true);
    expect(notifyOnce).toHaveBeenCalledTimes(unknownResetWaitCount + 1);
  });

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

describe('rate-limit wait runner', () => {
  it('waits for the reset of each rate-limit rejection and returns the value of the success', async () => {
    const sleptMilliseconds: number[] = [];
    const runWaiting = createRateLimitWaitRunner({
      sleep: async (milliseconds: number): Promise<void> => {
        sleptMilliseconds.push(milliseconds);
      },
      now: (): number => FIXED_NOW_MILLISECONDS,
      writeLine: (_line: string): void => undefined,
      writeWarning: (_line: string): void => undefined,
    });
    const readOnce = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(rateLimitError(resetAtAfter(65 * 60 * 1000)))
      .mockResolvedValueOnce('comments');

    await expect(runWaiting(readOnce)).resolves.toBe('comments');
    expect(sleptMilliseconds).toEqual([65 * 60 * 1000]);
    expect(readOnce).toHaveBeenCalledTimes(2);
  });
});

describe('rate-limit wait cap of 65 minutes in total', () => {
  const runnerRecording = (): {
    runWaiting: <T>(operation: () => Promise<T>) => Promise<T>;
    sleptMilliseconds: number[];
  } => {
    const sleptMilliseconds: number[] = [];
    const runWaiting = createRateLimitWaitRunner({
      sleep: async (milliseconds: number): Promise<void> => {
        sleptMilliseconds.push(milliseconds);
      },
      now: (): number => FIXED_NOW_MILLISECONDS,
      writeLine: (_line: string): void => undefined,
      writeWarning: (_line: string): void => undefined,
    });
    return { runWaiting, sleptMilliseconds };
  };

  it('waits while the cumulative wait stays within 65 minutes, then succeeds', async () => {
    const { runWaiting, sleptMilliseconds } = runnerRecording();
    const readOnce = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(rateLimitError(resetAtAfter(60 * 60 * 1000)))
      .mockRejectedValueOnce(rateLimitError(resetAtAfter(5 * 60 * 1000)))
      .mockResolvedValueOnce('comments');

    await expect(runWaiting(readOnce)).resolves.toBe('comments');
    expect(sleptMilliseconds).toEqual([60 * 60 * 1000, 5 * 60 * 1000]);
    expect(readOnce).toHaveBeenCalledTimes(3);
  });

  it('rethrows the rate-limit error without sleeping when the next wait would pass 65 minutes', async () => {
    const { runWaiting, sleptMilliseconds } = runnerRecording();
    const overCapError = rateLimitError(resetAtAfter(5 * 60 * 1000 + 1000));
    const readOnce = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(rateLimitError(resetAtAfter(60 * 60 * 1000)))
      .mockRejectedValueOnce(overCapError)
      .mockResolvedValueOnce('comments');

    await expect(runWaiting(readOnce)).rejects.toBe(overCapError);
    expect(sleptMilliseconds).toEqual([60 * 60 * 1000]);
    expect(readOnce).toHaveBeenCalledTimes(2);
  });

  it('rethrows after exactly 65 minutes of unknown-reset waits when one more would pass the cap', async () => {
    const { runWaiting, sleptMilliseconds } = runnerRecording();
    const readOnce = jest.fn<Promise<string>, []>();
    for (let rejection = 0; rejection < 66; rejection += 1) {
      readOnce.mockRejectedValueOnce(rateLimitError(null));
    }
    readOnce.mockResolvedValue('comments');

    await expect(runWaiting(readOnce)).rejects.toBeInstanceOf(
      GitHubRateLimitError,
    );
    expect(sleptMilliseconds).toHaveLength(65);
    expect(
      sleptMilliseconds.every(
        (milliseconds) => milliseconds === UNKNOWN_RESET_WAIT_MILLISECONDS,
      ),
    ).toBe(true);
    expect(readOnce).toHaveBeenCalledTimes(66);
  });
});
