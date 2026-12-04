export const CREATED_TASK_TOAST_DISPLAY_MS = 10000;

type ConsoleCreatedTaskUrlListener = (url: string) => void;

const listeners = new Set<ConsoleCreatedTaskUrlListener>();

export const publishConsoleCreatedTaskUrl = (url: string): void => {
  listeners.forEach((listener) => {
    listener(url);
  });
};

export const subscribeConsoleCreatedTaskUrl = (
  listener: ConsoleCreatedTaskUrlListener,
): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
