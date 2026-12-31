export type ClientDisconnectRequestState = {
  readableEnded: boolean;
  aborted: boolean;
};

const errorCodeOf = (error: unknown): string | undefined =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  typeof error.code === 'string'
    ? error.code
    : undefined;

const isLegacyAbortedError = (error: unknown): boolean =>
  error instanceof Error && error.message === 'aborted';

export const isClientDisconnect = (
  error: unknown,
  request: ClientDisconnectRequestState,
): boolean => {
  if (request.readableEnded) {
    return false;
  }
  if (isLegacyAbortedError(error)) {
    return true;
  }
  const code = errorCodeOf(error);
  return (
    request.aborted &&
    (code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE')
  );
};

export const logClientDisconnect = (
  error: unknown,
  url: string | undefined,
): void => {
  console.info(
    `console request: client disconnected (${errorCodeOf(error) ?? 'aborted'})`,
    url,
  );
};
