export type ClientDisconnectRequestState = {
  readableEnded: boolean;
  aborted: boolean;
};

export const isClientDisconnect = (
  _error: unknown,
  _request: ClientDisconnectRequestState,
): boolean => false;
