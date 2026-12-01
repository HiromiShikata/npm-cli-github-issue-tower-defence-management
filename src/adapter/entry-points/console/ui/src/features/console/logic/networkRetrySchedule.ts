const SECOND_MS = 1000;

// Delay before re-sending a submit whose request failed with a network error while
// the connectivity probe still answered. The console is reachable, so the wait only
// spaces the re-sends; it never marks the console offline.
const NETWORK_RETRY_BACKOFF_MS: ReadonlyArray<number> = [
  30 * SECOND_MS,
  60 * SECOND_MS,
  120 * SECOND_MS,
];

export const NETWORK_RETRY_MAX_DELAY_MS = 120 * SECOND_MS;

export const networkRetryDelayMs = (retriedFailures: number): number => {
  if (!Number.isInteger(retriedFailures) || retriedFailures < 0) {
    throw new RangeError(
      `retriedFailures must be a non-negative integer, got ${retriedFailures}`,
    );
  }
  return retriedFailures < NETWORK_RETRY_BACKOFF_MS.length
    ? NETWORK_RETRY_BACKOFF_MS[retriedFailures]
    : NETWORK_RETRY_MAX_DELAY_MS;
};
