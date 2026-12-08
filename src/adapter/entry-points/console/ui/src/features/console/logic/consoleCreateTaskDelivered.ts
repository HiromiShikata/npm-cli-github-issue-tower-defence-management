type ConsoleCreateTaskDeliveredListener = (issueUrl: string) => void;

const listeners = new Set<ConsoleCreateTaskDeliveredListener>();

export const publishConsoleCreateTaskDelivered = (issueUrl: string): void => {
  listeners.forEach((listener) => {
    listener(issueUrl);
  });
};

export const subscribeConsoleCreateTaskDelivered = (
  listener: ConsoleCreateTaskDeliveredListener,
): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
