import { useCallback, useEffect, useRef, useState } from 'react';
import { recordClientDiagnostic } from '../lib/clientDiagnostics';
import { CONSOLE_SERVER_REACHABLE_EVENT } from '../lib/consoleApi';
import { connectivityCheckDelayMs } from '../logic/connectivityCheckSchedule';

export const CONSOLE_CONNECTIVITY_PROBE_PATH = '/api/connectivity';
export const CONSOLE_LAST_ONLINE_AT_KEY = 'console-last-online-at';

const readLastOnlineAt = (): string | null => {
  try {
    return localStorage.getItem(CONSOLE_LAST_ONLINE_AT_KEY);
  } catch {
    return null;
  }
};

const writeLastOnlineAt = (value: string): void => {
  try {
    localStorage.setItem(CONSOLE_LAST_ONLINE_AT_KEY, value);
  } catch (cause: unknown) {
    console.warn('Failed to store the last online time:', cause);
  }
};

export const CONSOLE_CONNECTIVITY_PROBE_TIMEOUT_MS = 10_000;

// Resolves on any HTTP answer, whatever its status: the console server is
// reachable as soon as it answers. Rejects only when no answer arrives (network
// failure or timeout), which is the one case that means the console is offline.
export const probeConsoleOnline = async (): Promise<void> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, CONSOLE_CONNECTIVITY_PROBE_TIMEOUT_MS);
  try {
    await fetch(CONSOLE_CONNECTIVITY_PROBE_PATH, {
      cache: 'no-store',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

export type ConsoleConnectivity = {
  isOnline: boolean;
  lastOnlineAt: string | null;
  nextCheckAt: string | null;
  lastProbeError: string | null;
  reportOffline: (cause?: unknown) => void;
  reportNetworkFailure: () => Promise<boolean>;
  reportOnline: () => void;
  checkNow: () => void;
};

export const useConsoleConnectivity = (options: {
  probeOnline?: () => Promise<void>;
  onOnline: () => void;
}): ConsoleConnectivity => {
  const probeOnline = options.probeOnline ?? probeConsoleOnline;
  const [isOnline, setIsOnline] = useState(true);
  const [lastOnlineAt, setLastOnlineAt] = useState<string | null>(
    readLastOnlineAt,
  );
  const [nextCheckAt, setNextCheckAt] = useState<string | null>(null);
  const [lastProbeError, setLastProbeError] = useState<string | null>(null);

  const isOnlineRef = useRef(true);
  const failedChecksRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const probeRef = useRef(probeOnline);
  const onOnlineRef = useRef(options.onOnline);
  const checkRef = useRef<() => Promise<void>>(async () => undefined);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleCheck = useCallback(
    (delayMs: number): void => {
      clearTimer();
      setNextCheckAt(new Date(Date.now() + delayMs).toISOString());
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void checkRef.current();
      }, delayMs);
    },
    [clearTimer],
  );

  const markOnline = useCallback((): void => {
    const wasOffline = !isOnlineRef.current;
    failedChecksRef.current = 0;
    isOnlineRef.current = true;
    clearTimer();
    setIsOnline(true);
    setLastProbeError(null);
    const onlineAt = new Date().toISOString();
    writeLastOnlineAt(onlineAt);
    setLastOnlineAt(onlineAt);
    setNextCheckAt(null);
    if (wasOffline) {
      recordClientDiagnostic({
        type: 'connectivity_changed',
        to: 'online',
        reason: 'server responded',
      });
    }
  }, [clearTimer]);

  const reportOffline = useCallback(
    (cause?: unknown): void => {
      if (!isOnlineRef.current) return;
      isOnlineRef.current = false;
      setIsOnline(false);
      failedChecksRef.current = 1;
      recordClientDiagnostic({
        type: 'connectivity_changed',
        to: 'offline',
        reason: cause instanceof Error ? cause.message : 'probe failed',
      });
      scheduleCheck(connectivityCheckDelayMs(0));
    },
    [scheduleCheck],
  );

  // A request failed with a network error. Nothing is known about the console until
  // the probe runs, so the probe decides: only a probe that gets no answer marks the
  // console offline, with the probe's own error as the reason. Resolves true when the
  // probe answered (the console is reachable; the caller re-sends later), false when
  // the console was marked offline.
  const reportNetworkFailure = useCallback(async (): Promise<boolean> => {
    try {
      await probeRef.current();
    } catch (cause: unknown) {
      if (mountedRef.current) {
        setLastProbeError(
          cause instanceof Error ? cause.message : String(cause),
        );
        reportOffline(cause);
      }
      return false;
    }
    if (!mountedRef.current) return false;
    if (!isOnlineRef.current) {
      markOnline();
      onOnlineRef.current();
    }
    return true;
  }, [markOnline, reportOffline]);

  useEffect(() => {
    probeRef.current = probeOnline;
    onOnlineRef.current = options.onOnline;
    checkRef.current = async (): Promise<void> => {
      try {
        setNextCheckAt(null);
        await probeRef.current();
      } catch (cause: unknown) {
        if (!mountedRef.current) return;
        setLastProbeError(
          cause instanceof Error ? cause.message : String(cause),
        );
        if (isOnlineRef.current) {
          recordClientDiagnostic({
            type: 'connectivity_changed',
            to: 'offline',
            reason: cause instanceof Error ? cause.message : 'probe failed',
          });
        }
        failedChecksRef.current += 1;
        isOnlineRef.current = false;
        setIsOnline(false);
        scheduleCheck(connectivityCheckDelayMs(failedChecksRef.current - 1));
        return;
      }
      if (!mountedRef.current) return;
      markOnline();
      onOnlineRef.current();
    };
  });

  useEffect(() => {
    const onServerReachable = (): void => {
      if (isOnlineRef.current) return;
      markOnline();
      onOnlineRef.current();
    };
    window.addEventListener(CONSOLE_SERVER_REACHABLE_EVENT, onServerReachable);
    return () => {
      window.removeEventListener(
        CONSOLE_SERVER_REACHABLE_EVENT,
        onServerReachable,
      );
    };
  }, [markOnline]);

  useEffect(() => {
    const checkOnResume = (): void => {
      if (!isOnlineRef.current) void checkRef.current();
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') checkOnResume();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', checkOnResume);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', checkOnResume);
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      markOnline();
    }
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer, markOnline]);

  return {
    isOnline,
    lastOnlineAt,
    nextCheckAt,
    lastProbeError,
    reportOffline,
    reportNetworkFailure,
    reportOnline: markOnline,
    checkNow: () => {
      void checkRef.current();
    },
  };
};
