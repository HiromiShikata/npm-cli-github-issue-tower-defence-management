import { useCallback, useEffect, useRef, useState } from 'react';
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

export const probeConsoleOnline = async (): Promise<void> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, CONSOLE_CONNECTIVITY_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(CONSOLE_CONNECTIVITY_PROBE_PATH, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Console server responded HTTP ${response.status}`);
    }
  } finally {
    clearTimeout(timer);
  }
};

export type ConsoleConnectivity = {
  isOnline: boolean;
  lastOnlineAt: string | null;
  nextCheckAt: string | null;
  lastProbeError: string | null;
  reportOffline: () => void;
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
    failedChecksRef.current = 0;
    isOnlineRef.current = true;
    clearTimer();
    setIsOnline(true);
    setLastProbeError(null);
    const onlineAt = new Date().toISOString();
    writeLastOnlineAt(onlineAt);
    setLastOnlineAt(onlineAt);
    setNextCheckAt(null);
  }, [clearTimer]);

  const reportOffline = useCallback((): void => {
    if (!isOnlineRef.current) return;
    isOnlineRef.current = false;
    setIsOnline(false);
    failedChecksRef.current = 1;
    scheduleCheck(connectivityCheckDelayMs(0));
  }, [scheduleCheck]);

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
    reportOnline: markOnline,
    checkNow: () => {
      void checkRef.current();
    },
  };
};
