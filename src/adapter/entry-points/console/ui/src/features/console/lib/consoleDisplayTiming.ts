export type ConsoleDisplaySurface = 'list' | 'detail_body' | 'detail_comments';
export type ConsoleDisplayTimingOrigin = 'page_open' | 'row_press';
export type ConsoleDisplayTimingOutcome = 'shown' | 'left_before_shown';
export type ConsoleDisplayTiming = {
  surface: ConsoleDisplaySurface;
  origin: ConsoleDisplayTimingOrigin;
  outcome: ConsoleDisplayTimingOutcome;
  elapsedMs: number;
  hiddenMs: number;
  online: boolean;
};

export type ConsoleDisplayTimingRecorderInput = {
  nowMs: () => number;
  isOnline: () => boolean;
  record: (timing: ConsoleDisplayTiming) => void;
};

export type ConsoleDisplayTimingRecorder = {
  started: (
    surface: ConsoleDisplaySurface,
    origin: ConsoleDisplayTimingOrigin,
    startedAtMs: number,
  ) => void;
  shown: (surface: ConsoleDisplaySurface) => void;
  hiddenChanged: (hidden: boolean) => void;
  left: () => void;
};

type PendingConsoleDisplayTiming = {
  origin: ConsoleDisplayTimingOrigin;
  startedAtMs: number;
  hiddenMs: number;
  hiddenSinceMs: number | null;
};

export const createConsoleDisplayTimingRecorder = (
  input: ConsoleDisplayTimingRecorderInput,
): ConsoleDisplayTimingRecorder => {
  const pending = new Map<ConsoleDisplaySurface, PendingConsoleDisplayTiming>();
  let hidden = false;

  const finish = (
    surface: ConsoleDisplaySurface,
    entry: PendingConsoleDisplayTiming,
    outcome: ConsoleDisplayTimingOutcome,
  ): void => {
    const nowMs = input.nowMs();
    const hiddenUntilNowMs =
      entry.hiddenSinceMs === null ? 0 : nowMs - entry.hiddenSinceMs;
    pending.delete(surface);
    input.record({
      surface,
      origin: entry.origin,
      outcome,
      elapsedMs: Math.round(nowMs - entry.startedAtMs),
      hiddenMs: Math.round(entry.hiddenMs + hiddenUntilNowMs),
      online: input.isOnline(),
    });
  };

  return {
    started: (surface, origin, startedAtMs): void => {
      const previous = pending.get(surface);
      if (previous !== undefined) {
        finish(surface, previous, 'left_before_shown');
      }
      pending.set(surface, {
        origin,
        startedAtMs,
        hiddenMs: 0,
        hiddenSinceMs: hidden ? input.nowMs() : null,
      });
    },
    shown: (surface): void => {
      const entry = pending.get(surface);
      if (entry === undefined) return;
      finish(surface, entry, 'shown');
    },
    hiddenChanged: (isHidden): void => {
      hidden = isHidden;
      const nowMs = input.nowMs();
      for (const entry of pending.values()) {
        if (isHidden && entry.hiddenSinceMs === null) {
          entry.hiddenSinceMs = nowMs;
        } else if (!isHidden && entry.hiddenSinceMs !== null) {
          entry.hiddenMs += nowMs - entry.hiddenSinceMs;
          entry.hiddenSinceMs = null;
        }
      }
    },
    left: (): void => {
      for (const [surface, entry] of Array.from(pending.entries())) {
        finish(surface, entry, 'left_before_shown');
      }
    },
  };
};
