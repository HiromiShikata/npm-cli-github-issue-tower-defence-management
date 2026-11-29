const MINUTE_MS = 60 * 1000;

export const CONNECTIVITY_CHECK_MAX_DELAY_MS = 120 * MINUTE_MS;

// Delay before the next connectivity check, given how many checks in a row
// have failed. Index 0 (no failure yet) waits 1 minute, index 6 waits 64
// minutes, and every later index is capped at two hours.
const CONNECTIVITY_CHECK_BACKOFF_MS: ReadonlyArray<number> = [
  1 * MINUTE_MS,
  2 * MINUTE_MS,
  4 * MINUTE_MS,
  8 * MINUTE_MS,
  16 * MINUTE_MS,
  32 * MINUTE_MS,
  64 * MINUTE_MS,
];

export const connectivityCheckDelayMs = (consecutiveFailedChecks: number): number => {
  if (!Number.isInteger(consecutiveFailedChecks) || consecutiveFailedChecks < 0) {
    throw new RangeError(
      `consecutiveFailedChecks must be a non-negative integer, got ${consecutiveFailedChecks}`,
    );
  }
  return consecutiveFailedChecks < CONNECTIVITY_CHECK_BACKOFF_MS.length
    ? CONNECTIVITY_CHECK_BACKOFF_MS[consecutiveFailedChecks]
    : CONNECTIVITY_CHECK_MAX_DELAY_MS;
};
