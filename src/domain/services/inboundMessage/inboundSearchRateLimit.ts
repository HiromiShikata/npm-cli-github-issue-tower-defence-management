export class InboundSearchRateLimitError extends Error {
  readonly resetAtEpochSeconds: number | null;

  constructor(message: string, resetAtEpochSeconds: number | null) {
    super(message);
    this.name = 'InboundSearchRateLimitError';
    this.resetAtEpochSeconds = resetAtEpochSeconds;
  }
}

export const isSearchRateLimitStderr = (stderr: string): boolean =>
  /rate limit/i.test(stderr) || /HTTP 429/.test(stderr);

export const SEARCH_RATE_LIMIT_MINIMUM_WAIT_MILLISECONDS = 60000;

export const searchRateLimitWaitMillisecondsOf = (input: {
  resetAtEpochSeconds: number | null;
  nowMilliseconds: number;
}): number =>
  input.resetAtEpochSeconds === null
    ? SEARCH_RATE_LIMIT_MINIMUM_WAIT_MILLISECONDS
    : Math.max(
        SEARCH_RATE_LIMIT_MINIMUM_WAIT_MILLISECONDS,
        input.resetAtEpochSeconds * 1000 - input.nowMilliseconds,
      );
