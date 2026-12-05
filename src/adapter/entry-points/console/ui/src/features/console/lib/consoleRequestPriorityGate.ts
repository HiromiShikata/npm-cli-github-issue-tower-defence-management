export type ConsoleRequestPriorityGate = {
  runForeground: <T>(task: () => Promise<T>) => Promise<T>;
  tryStartBackground: () => (() => void) | null;
  onForegroundStart: (listener: () => void) => () => void;
  onBackgroundMayStart: (listener: () => void) => () => void;
};

export const CONSOLE_BACKGROUND_REQUEST_LIMIT = 2;

export const createConsoleRequestPriorityGate = (options: {
  backgroundLimit: number;
}): ConsoleRequestPriorityGate => {
  let pendingForegroundCount = 0;
  let backgroundInFlight = 0;
  const foregroundStartListeners = new Set<() => void>();
  const backgroundMayStartListeners = new Set<() => void>();

  const notifyBackgroundMayStart = (): void => {
    backgroundMayStartListeners.forEach((listener) => {
      listener();
    });
  };

  return {
    runForeground: async <T>(task: () => Promise<T>): Promise<T> => {
      const foregroundWasIdle = pendingForegroundCount === 0;
      pendingForegroundCount += 1;
      if (foregroundWasIdle) {
        foregroundStartListeners.forEach((listener) => {
          listener();
        });
      }
      try {
        return await task();
      } finally {
        pendingForegroundCount -= 1;
        if (pendingForegroundCount === 0) {
          notifyBackgroundMayStart();
        }
      }
    },
    tryStartBackground: (): (() => void) | null => {
      if (
        pendingForegroundCount > 0 ||
        backgroundInFlight >= options.backgroundLimit
      ) {
        return null;
      }
      backgroundInFlight += 1;
      let released = false;
      return (): void => {
        if (released) return;
        released = true;
        backgroundInFlight -= 1;
        notifyBackgroundMayStart();
      };
    },
    onForegroundStart: (listener): (() => void) => {
      foregroundStartListeners.add(listener);
      return (): void => {
        foregroundStartListeners.delete(listener);
      };
    },
    onBackgroundMayStart: (listener): (() => void) => {
      backgroundMayStartListeners.add(listener);
      return (): void => {
        backgroundMayStartListeners.delete(listener);
      };
    },
  };
};

export const sharedConsoleRequestPriorityGate =
  createConsoleRequestPriorityGate({
    backgroundLimit: CONSOLE_BACKGROUND_REQUEST_LIMIT,
  });
