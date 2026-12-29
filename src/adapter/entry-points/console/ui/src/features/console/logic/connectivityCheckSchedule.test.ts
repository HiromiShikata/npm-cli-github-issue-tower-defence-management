import {
  CONNECTIVITY_CHECK_MAX_DELAY_MS,
  connectivityCheckDelayMs,
  connectivityRecheckDelayMs,
} from './connectivityCheckSchedule';

const MINUTE_MS = 60 * 1000;

describe('connectivityCheckDelayMs', () => {
  it('waits 1, 2, 4, 8, 16, 32, 64 minutes and then 120 minutes for consecutive failed checks', () => {
    const cases: ReadonlyArray<readonly [number, number]> = [
      [0, 1 * MINUTE_MS],
      [1, 2 * MINUTE_MS],
      [2, 4 * MINUTE_MS],
      [3, 8 * MINUTE_MS],
      [4, 16 * MINUTE_MS],
      [5, 32 * MINUTE_MS],
      [6, 64 * MINUTE_MS],
      [7, 120 * MINUTE_MS],
      [8, 120 * MINUTE_MS],
      [1000, 120 * MINUTE_MS],
    ];
    for (const [failedChecks, expectedDelayMs] of cases) {
      expect({
        failedChecks,
        delayMs: connectivityCheckDelayMs(failedChecks),
      }).toEqual({ failedChecks, delayMs: expectedDelayMs });
    }
  });

  it('caps the delay at two hours for every count', () => {
    expect(CONNECTIVITY_CHECK_MAX_DELAY_MS).toBe(120 * MINUTE_MS);
    for (let failedChecks = 0; failedChecks <= 200; failedChecks += 1) {
      expect(connectivityCheckDelayMs(failedChecks)).toBeLessThanOrEqual(
        CONNECTIVITY_CHECK_MAX_DELAY_MS,
      );
    }
  });

  it('restarts at one minute when the failed-check count is reset to zero after online is confirmed', () => {
    const afterOnlineConfirmed = 0;
    expect(connectivityCheckDelayMs(afterOnlineConfirmed)).toBe(1 * MINUTE_MS);
  });

  it('rejects a negative or non-integer count instead of guessing a delay', () => {
    for (const invalid of [-1, 1.5, Number.NaN]) {
      expect(() => connectivityCheckDelayMs(invalid)).toThrow(RangeError);
    }
  });
});

describe('connectivityRecheckDelayMs', () => {
  it('caps re-checks with unsent actions at 30 seconds', () => {
    const cases = [
      ...Array.from({ length: 10 }, (_, consecutiveFailedChecks) => ({
        input: {
          consecutiveFailedChecks,
          msSinceBrowserOnline: 59_999,
          hasUnsentActions: true,
        },
        expected: 3_000,
      })),
      ...Array.from({ length: 10 }, (_, consecutiveFailedChecks) => ({
        input: {
          consecutiveFailedChecks,
          msSinceBrowserOnline: 60_001,
          hasUnsentActions: true,
        },
        expected: 30_000,
      })),
    ];

    for (const { input, expected } of cases) {
      expect(connectivityRecheckDelayMs(input)).toBe(expected);
      expect(connectivityRecheckDelayMs(input)).toBeLessThanOrEqual(30_000);
    }
  });

  it('keeps the normal backoff without unsent actions', () => {
    const cases = [
      { consecutiveFailedChecks: 0, expected: 1 * MINUTE_MS },
      { consecutiveFailedChecks: 1, expected: 2 * MINUTE_MS },
      { consecutiveFailedChecks: 2, expected: 4 * MINUTE_MS },
      { consecutiveFailedChecks: 3, expected: 8 * MINUTE_MS },
      { consecutiveFailedChecks: 4, expected: 16 * MINUTE_MS },
      { consecutiveFailedChecks: 5, expected: 32 * MINUTE_MS },
      { consecutiveFailedChecks: 6, expected: 64 * MINUTE_MS },
      { consecutiveFailedChecks: 7, expected: 120 * MINUTE_MS },
      { consecutiveFailedChecks: 8, expected: 120 * MINUTE_MS },
      { consecutiveFailedChecks: 9, expected: 120 * MINUTE_MS },
    ];

    for (const { consecutiveFailedChecks, expected } of cases) {
      expect(
        connectivityRecheckDelayMs({
          consecutiveFailedChecks,
          msSinceBrowserOnline: 60_001,
          hasUnsentActions: false,
        }),
      ).toBe(expected);
    }
  });
});
