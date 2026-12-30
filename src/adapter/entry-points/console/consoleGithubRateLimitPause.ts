import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';

export type ConsoleGithubRateLimitPause = {
  isPaused: (pjcode: string) => boolean;
  recordFailure: (pjcode: string, error: unknown) => void;
};

const resetFromError = (error: unknown, now: number): number | null => {
  if (error instanceof GitHubRateLimitError && error.rateLimitResetAt !== null)
    return new Date(error.rateLimitResetAt).getTime();
  if (error instanceof Error) {
    const retryAfter = error.message.match(/retry[- ]after\s*:?\s*(\d+)/i);
    if (retryAfter !== null) return now + Number(retryAfter[1]) * 1000;
  }
  if (typeof error !== 'object' || error === null) return null;
  const response: unknown =
    error instanceof Response
      ? error
      : 'response' in error
        ? error.response
        : null;
  let headers: Headers;
  let status: number | null;
  if (response instanceof Response) {
    headers = response.headers;
    status = response.status;
  } else {
    if (
      typeof response !== 'object' ||
      response === null ||
      !('headers' in response) ||
      !(response.headers instanceof Headers)
    )
      return null;
    headers = response.headers;
    status =
      'status' in response && typeof response.status === 'number'
        ? response.status
        : null;
  }
  if (
    status !== 429 &&
    !(
      status === 403 &&
      (headers.get('retry-after') !== null ||
        headers.get('x-ratelimit-remaining') === '0')
    )
  )
    return null;
  const retryAfter = headers.get('retry-after');
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return now + Math.max(0, seconds) * 1000;
  }
  const reset = headers.get('x-ratelimit-reset');
  const epoch = reset === null ? NaN : Number(reset);
  return Number.isFinite(epoch) ? epoch * 1000 : null;
};

export const createConsoleGithubRateLimitPause = (
  now: () => number,
): ConsoleGithubRateLimitPause => {
  const pausedUntil = new Map<string, number>();
  return {
    isPaused: (pjcode) => (pausedUntil.get(pjcode) ?? 0) > now(),
    recordFailure: (pjcode, error) => {
      const reset = resetFromError(error, now());
      if (reset !== null) pausedUntil.set(pjcode, reset);
    },
  };
};
