import { isInboundApiRateLimit } from './inboundApiRateLimit';

const AUTH_STATUSES = [401, 403];

export const isAuthFailure = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const message = 'message' in error ? String(error.message) : '';
  if (/invalid_grant|invalid_client|unauthorized_client/.test(message))
    return true;
  const status = [
    'status' in error ? error.status : undefined,
    'code' in error ? error.code : undefined,
    'response' in error &&
    typeof error.response === 'object' &&
    error.response !== null &&
    'status' in error.response
      ? error.response.status
      : undefined,
  ];
  if (status.some((value) => value === 401)) return true;
  return (
    status.some(
      (value) => typeof value === 'number' && AUTH_STATUSES.includes(value),
    ) && !isInboundApiRateLimit(error)
  );
};
export const MAX_CONSECUTIVE_AUTH_FAILURES = 5;
