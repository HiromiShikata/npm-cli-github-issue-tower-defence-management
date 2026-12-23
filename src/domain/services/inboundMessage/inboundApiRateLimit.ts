const RATE_LIMIT_STATUS_CODES = [403, 429];
const RATE_LIMIT_MESSAGE =
  /(?:quota|(?:user[ -]?)?rate[ -]?limit)\s+exceeded|too many requests|(?:rateLimitExceeded|userRateLimitExceeded|RATE_LIMIT_EXCEEDED|quotaExceeded|dailyLimitExceeded|RESOURCE_EXHAUSTED)/i;

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null;

const responseOf = (error: UnknownRecord): UnknownRecord | null => {
  const response = error.response;
  return isRecord(response) ? response : null;
};

const responseErrorOf = (error: UnknownRecord): UnknownRecord | null => {
  const response = responseOf(error);
  const data = response?.data;
  const responseData = isRecord(data) ? data : null;
  const responseError = responseData?.error;
  return isRecord(responseError) ? responseError : null;
};

const statusCodesOf = (error: UnknownRecord): number[] => {
  const response = responseOf(error);
  const values = [error.status, error.code, response?.status];
  return values.filter(
    (value): value is number =>
      typeof value === 'number' && RATE_LIMIT_STATUS_CODES.includes(value),
  );
};

const reasonValuesOf = (error: UnknownRecord): unknown[] => {
  const responseError = responseErrorOf(error);
  if (responseError === null) return [];
  const errors = responseError.errors;
  const details = responseError.details;
  const nestedReasons = [errors, details].flatMap((value) =>
    Array.isArray(value)
      ? value.flatMap((item) => (isRecord(item) ? [item.reason] : []))
      : [],
  );
  return [responseError.reason, responseError.status, ...nestedReasons];
};

export const isInboundApiRateLimit = (error: unknown): boolean => {
  if (!isRecord(error)) return false;
  const statusCodes = statusCodesOf(error);
  if (statusCodes.length === 0) return false;
  if (statusCodes.includes(429)) return true;
  const message = typeof error.message === 'string' ? error.message : '';
  return (
    RATE_LIMIT_MESSAGE.test(message) ||
    reasonValuesOf(error).some(
      (reason) => typeof reason === 'string' && RATE_LIMIT_MESSAGE.test(reason),
    )
  );
};

export const INBOUND_API_RATE_LIMIT_MINIMUM_WAIT_MILLISECONDS = 60000;
