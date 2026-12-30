import { CONSOLE_DETAIL_READ_TIMEOUT_MS } from './consoleTimings';

export type ConsoleBackgroundRequestPriority = 'visible' | 'speculative';
export type ConsoleBackgroundRequestLane = 'detail' | 'image';

export type ConsoleRequestPriorityGate = {
  runForeground: <T>(task: () => Promise<T>) => Promise<T>;
  runForegroundWrite: <T>(task: () => Promise<T>) => Promise<T>;
  beginForegroundMedia: () => () => void;
  tryStartBackground: (
    priority?: ConsoleBackgroundRequestPriority,
    lane?: ConsoleBackgroundRequestLane,
  ) => (() => void) | null;
  isForegroundPending: () => boolean;
  isWritePending: () => boolean;
  onWriteStart: (listener: () => void) => () => void;
  onWriteIdle: (listener: () => void) => () => void;
  onForegroundStart: (listener: () => void) => () => void;
  onBackgroundMayStart: (
    listener: () => void,
    priority?: ConsoleBackgroundRequestPriority,
  ) => () => void;
};

export const CONSOLE_BACKGROUND_REQUEST_LIMIT = 2;
export const CONSOLE_DETAIL_BACKGROUND_REQUEST_LIMIT = 4;
export const CONSOLE_IMAGE_BACKGROUND_REQUEST_LIMIT = 8;
export const CONSOLE_VISIBLE_BACKGROUND_REQUEST_LIMIT = 6;
export const CONSOLE_FOREGROUND_PRIORITY_MS = 2000;
export const CONSOLE_FOREGROUND_MEDIA_HOLD_MS = 30000;
export const CONSOLE_FOREGROUND_READ_LIMIT_MS =
  CONSOLE_DETAIL_READ_TIMEOUT_MS + 5000;

export const createConsoleRequestPriorityGate = (options: {
  backgroundLimit: number;
  imageBackgroundLimit?: number;
  visibleBackgroundLimit?: number;
  foregroundPriorityMs?: number;
}): ConsoleRequestPriorityGate => {
  let pendingForegroundCount = 0;
  let pendingWriteCount = 0;
  let pendingMediaCount = 0;
  let detailInFlight = 0;
  let imageInFlight = 0;
  let visibleInFlight = 0;
  const foregroundStartListeners = new Set<() => void>();
  const writeStartListeners = new Set<() => void>();
  const writeIdleListeners = new Set<() => void>();
  const visibleBackgroundMayStartListeners = new Set<() => void>();
  const speculativeBackgroundMayStartListeners = new Set<() => void>();
  const isSpeculativeLaneFull = (
    lane: ConsoleBackgroundRequestLane,
  ): boolean => {
    if (lane === 'image' && options.imageBackgroundLimit !== undefined) {
      return imageInFlight >= options.imageBackgroundLimit;
    }
    const sharedInFlight =
      detailInFlight +
      (options.imageBackgroundLimit === undefined ? imageInFlight : 0);
    return sharedInFlight >= options.backgroundLimit;
  };
  const notifyBackgroundMayStart = (): void => {
    visibleBackgroundMayStartListeners.forEach((listener) => {
      listener();
    });
    // Each notification starts with the next listener in turn, so two waiting
    // speculative consumers (image prefetch and detail prefetch) share freed
    // slots instead of the one registered first taking every slot.
    const listeners = [...speculativeBackgroundMayStartListeners];
    const [firstListener] = listeners;
    if (firstListener !== undefined) {
      speculativeBackgroundMayStartListeners.delete(firstListener);
      speculativeBackgroundMayStartListeners.add(firstListener);
    }
    listeners.forEach((listener) => {
      listener();
    });
  };
  const notifyBackgroundMayStartWhenIdle = (): void => {
    if (
      pendingForegroundCount === 0 &&
      pendingMediaCount === 0 &&
      pendingWriteCount === 0
    ) {
      notifyBackgroundMayStart();
    }
  };
  const notifyWriteIdle = (): void => {
    if (pendingWriteCount !== 0) return;
    writeIdleListeners.forEach((listener) => {
      listener();
    });
  };
  return {
    beginForegroundMedia: (): (() => void) => {
      const mediaWasIdle =
        pendingForegroundCount === 0 && pendingMediaCount === 0;
      pendingMediaCount += 1;
      if (mediaWasIdle) {
        foregroundStartListeners.forEach((listener) => {
          listener();
        });
      }
      let mediaHoldEnded = false;
      const endMediaHold = (): void => {
        if (mediaHoldEnded) return;
        mediaHoldEnded = true;
        clearTimeout(mediaHoldTimer);
        pendingMediaCount -= 1;
        if (pendingMediaCount === 0 && pendingForegroundCount === 0) {
          notifyBackgroundMayStart();
        }
      };
      const mediaHoldTimer = setTimeout(
        endMediaHold,
        CONSOLE_FOREGROUND_MEDIA_HOLD_MS,
      );
      return endMediaHold;
    },
    runForeground: async <T>(task: () => Promise<T>): Promise<T> => {
      const foregroundWasIdle = pendingForegroundCount === 0;
      pendingForegroundCount += 1;
      if (foregroundWasIdle) {
        foregroundStartListeners.forEach((listener) => {
          listener();
        });
      }
      let foregroundExpired = false;
      const foregroundTimer = setTimeout(() => {
        foregroundExpired = true;
        pendingForegroundCount -= 1;
        if (pendingForegroundCount === 0) notifyBackgroundMayStart();
      }, options.foregroundPriorityMs ?? CONSOLE_FOREGROUND_PRIORITY_MS);
      try {
        return await task();
      } finally {
        clearTimeout(foregroundTimer);
        if (!foregroundExpired) {
          pendingForegroundCount -= 1;
          if (pendingForegroundCount === 0) notifyBackgroundMayStart();
        }
      }
    },
    runForegroundWrite: async <T>(task: () => Promise<T>): Promise<T> => {
      const writeWasIdle =
        pendingForegroundCount === 0 &&
        pendingMediaCount === 0 &&
        pendingWriteCount === 0;
      pendingWriteCount += 1;
      if (writeWasIdle) {
        foregroundStartListeners.forEach((listener) => {
          listener();
        });
      }
      writeStartListeners.forEach((listener) => {
        listener();
      });
      let writePriorityExpired = false;
      const writePriorityTimer = setTimeout(() => {
        writePriorityExpired = true;
        pendingWriteCount -= 1;
        notifyWriteIdle();
        notifyBackgroundMayStartWhenIdle();
      }, options.foregroundPriorityMs ?? CONSOLE_FOREGROUND_PRIORITY_MS);
      try {
        return await task();
      } finally {
        clearTimeout(writePriorityTimer);
        if (!writePriorityExpired) {
          pendingWriteCount -= 1;
          notifyWriteIdle();
          notifyBackgroundMayStartWhenIdle();
        }
      }
    },
    tryStartBackground: (
      priority: ConsoleBackgroundRequestPriority = 'speculative',
      lane: ConsoleBackgroundRequestLane = 'detail',
    ): (() => void) | null => {
      if (
        pendingForegroundCount > 0 ||
        pendingMediaCount > 0 ||
        (priority === 'speculative' && pendingWriteCount > 0)
      ) {
        return null;
      }
      if (
        priority === 'visible' &&
        visibleInFlight >=
          (options.visibleBackgroundLimit ??
            CONSOLE_VISIBLE_BACKGROUND_REQUEST_LIMIT)
      ) {
        return null;
      }
      if (
        priority === 'speculative' &&
        (visibleInFlight > 0 ||
          visibleBackgroundMayStartListeners.size > 0 ||
          isSpeculativeLaneFull(lane))
      ) {
        return null;
      }
      if (priority === 'visible') {
        if (pendingWriteCount > 0) {
          return () => undefined;
        }
        visibleInFlight += 1;
      } else {
        if (lane === 'image') imageInFlight += 1;
        else detailInFlight += 1;
      }
      let released = false;
      return (): void => {
        if (released) return;
        released = true;
        if (priority === 'visible') {
          visibleInFlight -= 1;
        } else {
          if (lane === 'image') imageInFlight -= 1;
          else detailInFlight -= 1;
        }
        notifyBackgroundMayStart();
      };
    },
    isForegroundPending: (): boolean =>
      pendingForegroundCount > 0 || pendingMediaCount > 0,
    isWritePending: (): boolean => pendingWriteCount > 0,
    onWriteStart: (listener): (() => void) => {
      writeStartListeners.add(listener);
      return () => writeStartListeners.delete(listener);
    },
    onWriteIdle: (listener): (() => void) => {
      writeIdleListeners.add(listener);
      return () => writeIdleListeners.delete(listener);
    },
    onForegroundStart: (listener): (() => void) => {
      foregroundStartListeners.add(listener);
      return () => foregroundStartListeners.delete(listener);
    },
    onBackgroundMayStart: (
      listener,
      priority: ConsoleBackgroundRequestPriority = 'speculative',
    ): (() => void) => {
      const listeners =
        priority === 'visible'
          ? visibleBackgroundMayStartListeners
          : speculativeBackgroundMayStartListeners;
      listeners.add(listener);
      return () => {
        const removed = listeners.delete(listener);
        if (
          removed &&
          priority === 'visible' &&
          visibleBackgroundMayStartListeners.size === 0
        ) {
          speculativeBackgroundMayStartListeners.forEach((listener) => {
            listener();
          });
        }
      };
    },
  };
};

export const sharedConsoleRequestPriorityGate =
  createConsoleRequestPriorityGate({
    backgroundLimit: CONSOLE_DETAIL_BACKGROUND_REQUEST_LIMIT,
    imageBackgroundLimit: CONSOLE_IMAGE_BACKGROUND_REQUEST_LIMIT,
    visibleBackgroundLimit: CONSOLE_VISIBLE_BACKGROUND_REQUEST_LIMIT,
    foregroundPriorityMs: CONSOLE_FOREGROUND_READ_LIMIT_MS,
  });

export const runWhenConsoleForegroundIdle = (
  task: () => void,
  gate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
): (() => void) => {
  if (!gate.isForegroundPending()) {
    task();
    return () => undefined;
  }
  const unsubscribe = gate.onBackgroundMayStart(() => {
    if (gate.isForegroundPending()) return;
    unsubscribe();
    task();
  });
  return unsubscribe;
};
export const waitForConsoleForegroundIdle = (
  gate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
): Promise<void> =>
  new Promise((resolve) => {
    runWhenConsoleForegroundIdle(resolve, gate);
  });
