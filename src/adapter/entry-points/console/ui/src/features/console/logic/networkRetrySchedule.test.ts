import { networkRetryDelayMs } from './networkRetrySchedule';

describe('networkRetryDelayMs', () => {
  it.each([
    { retriedFailures: 0, expectedMs: 30_000 },
    { retriedFailures: 1, expectedMs: 60_000 },
    { retriedFailures: 2, expectedMs: 120_000 },
    { retriedFailures: 3, expectedMs: 120_000 },
    { retriedFailures: 50, expectedMs: 120_000 },
  ])(
    'waits $expectedMs ms after $retriedFailures retried failures',
    ({ retriedFailures, expectedMs }) => {
      expect(networkRetryDelayMs(retriedFailures)).toBe(expectedMs);
    },
  );

  it.each([-1, 1.5, Number.NaN])(
    'rejects the invalid failure count %s',
    (retriedFailures) => {
      expect(() => networkRetryDelayMs(retriedFailures)).toThrow(RangeError);
    },
  );
});
