export type ServerChangeStreamHandlers = {
  onPatch: () => void;
  onResync: () => void;
};
export type ServerChangeStream = {
  subscribe: (
    pjcode: string,
    handlers: ServerChangeStreamHandlers,
  ) => () => void;
};
