export class InboundSearchRateLimitError extends Error {
  readonly resetAtEpochSeconds: number | null;

  constructor(message: string, resetAtEpochSeconds: number | null) {
    super(message);
    this.name = 'InboundSearchRateLimitError';
    this.resetAtEpochSeconds = resetAtEpochSeconds;
  }
}

const quota = /GitHub REST (?:core )?quota[\s\S]*refusing until \S+/;

export const isSearchRateLimitStderr = (stderr: string): boolean =>
  /rate limit/i.test(stderr) || /HTTP 429/.test(stderr) || quota.test(stderr);

export const rateLimitResetEpochSecondsOf = (stderr: string): number | null => {
  const match =
    /refusing until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/.exec(
      stderr,
    );
  if (match === null) return null;
  const milliseconds = Date.parse(match[1]);
  if (Number.isNaN(milliseconds)) return null;
  return Math.floor(milliseconds / 1000);
};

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
