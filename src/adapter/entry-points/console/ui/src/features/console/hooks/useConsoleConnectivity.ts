import { useCallback, useEffect, useRef, useState } from 'react';
import { connectivityCheckDelayMs } from '../logic/connectivityCheckSchedule';

export const CONSOLE_CONNECTIVITY_PROBE_PATH = '/api/features';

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
  const [lastOnlineAt, setLastOnlineAt] = useState<string | null>(null);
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
    setLastOnlineAt(new Date().toISOString());
    setNextCheckAt(null);
  }, [clearTimer]);

  const reportOffline = useCallback((): void => {
    if (!isOnlineRef.current && timerRef.current !== null) return;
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
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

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
