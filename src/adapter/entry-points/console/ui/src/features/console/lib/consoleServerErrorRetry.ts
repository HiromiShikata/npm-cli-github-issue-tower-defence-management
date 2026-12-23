export const SERVER_ERROR_RETRY_MAX_MS = 60000;

export const isServerErrorStatus = (status: number): boolean =>
  Number.isInteger(status) && status >= 500 && status <= 599;

export const serverErrorRetryDelayMs = (failureCount: number): number =>
  Math.min(SERVER_ERROR_RETRY_MAX_MS, 1000 * 2 ** (failureCount - 1));
