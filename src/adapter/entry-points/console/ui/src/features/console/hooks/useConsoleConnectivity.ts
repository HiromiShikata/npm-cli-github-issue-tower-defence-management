import { useCallback, useEffect, useRef, useState } from 'react';
import { recordClientDiagnostic } from '../lib/clientDiagnostics';
import {
  CONSOLE_LOCAL_COPY_SERVED_EVENT,
  CONSOLE_SERVER_REACHABLE_EVENT,
  type ServerReachableDetail,
} from '../lib/consoleApi';
import {
  CONNECTIVITY_BROWSER_ONLINE_SETTLE_MS,
  connectivityRecheckDelayMs,
} from '../logic/connectivityCheckSchedule';

export const CONSOLE_CONNECTIVITY_PROBE_PATH = '/api/connectivity';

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
  hasUnsentActions?: () => boolean;
}): ConsoleConnectivity => {
  const probeOnline = options.probeOnline ?? probeConsoleOnline;
  const [isOnline, setIsOnline] = useState(true);
  const [nextCheckAt, setNextCheckAt] = useState<string | null>(null);
  const [lastProbeError, setLastProbeError] = useState<string | null>(null);

  const isOnlineRef = useRef(true);
  const failedChecksRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const probeRef = useRef(probeOnline);
  const onOnlineRef = useRef(options.onOnline);
  const hasUnsentActionsRef = useRef(options.hasUnsentActions);
  const checkRef = useRef<() => Promise<void>>(async () => undefined);
  const resumeCheckSequenceRef = useRef(0);
  const localCopyProbePendingRef = useRef(false);
  const lastOfflineObservedAtRef = useRef(-Infinity);
  const browserOnlineAtRef = useRef(Number.NEGATIVE_INFINITY);
  const browserOnlinePerformanceAtRef = useRef(Number.NEGATIVE_INFINITY);
  const browserOfflinePerformanceAtRef = useRef(Number.NEGATIVE_INFINITY);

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
      lastOfflineObservedAtRef.current = performance.now();
      if (!isOnlineRef.current) return;
      resumeCheckSequenceRef.current += 1;
      isOnlineRef.current = false;
      setIsOnline(false);
      failedChecksRef.current = 1;
      recordClientDiagnostic({
        type: 'connectivity_changed',
        to: 'offline',
        reason: cause instanceof Error ? cause.message : 'probe failed',
      });
      scheduleCheck(
        connectivityRecheckDelayMs({
          consecutiveFailedChecks: 0,
          msSinceBrowserOnline: Date.now() - browserOnlineAtRef.current,
          hasUnsentActions: hasUnsentActionsRef.current?.() ?? false,
        }),
      );
    },
    [scheduleCheck],
  );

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
    hasUnsentActionsRef.current = options.hasUnsentActions;
    checkRef.current = async (): Promise<void> => {
      const sequence = ++resumeCheckSequenceRef.current;
      try {
        setNextCheckAt(null);
        await probeRef.current();
      } catch (cause: unknown) {
        if (!mountedRef.current || sequence !== resumeCheckSequenceRef.current)
          return;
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
        const msSinceBrowserOnline = Date.now() - browserOnlineAtRef.current;
        if (msSinceBrowserOnline >= CONNECTIVITY_BROWSER_ONLINE_SETTLE_MS) {
          failedChecksRef.current += 1;
        }
        isOnlineRef.current = false;
        lastOfflineObservedAtRef.current = performance.now();
        setIsOnline(false);
        scheduleCheck(
          connectivityRecheckDelayMs({
            consecutiveFailedChecks: failedChecksRef.current - 1,
            msSinceBrowserOnline,
            hasUnsentActions: hasUnsentActionsRef.current?.() ?? false,
          }),
        );
        return;
      }
      if (!mountedRef.current || sequence !== resumeCheckSequenceRef.current)
        return;
      markOnline();
      onOnlineRef.current();
    };
  });

  useEffect(() => {
    const onServerReachable = (event: Event): void => {
      if (isOnlineRef.current) return;
      const requestStartedAt = (event as CustomEvent<ServerReachableDetail>)
        .detail?.requestStartedAt;
      if (
        typeof requestStartedAt === 'number' &&
        requestStartedAt < lastOfflineObservedAtRef.current &&
        (requestStartedAt < browserOnlinePerformanceAtRef.current ||
          browserOfflinePerformanceAtRef.current >=
            browserOnlinePerformanceAtRef.current)
      ) {
        return;
      }
      markOnline();
      onOnlineRef.current();
    };
    const onLocalCopyServed = (): void => {
      if (localCopyProbePendingRef.current) return;
      localCopyProbePendingRef.current = true;
      void reportNetworkFailure().finally(() => {
        localCopyProbePendingRef.current = false;
      });
    };
    const checkOnOnline = (): void => {
      browserOnlineAtRef.current = Date.now();
      if (!isOnlineRef.current) void checkRef.current();
    };
    const recordBrowserOnline = (): void => {
      browserOnlinePerformanceAtRef.current = performance.now();
    };
    const recordBrowserOffline = (): void => {
      browserOfflinePerformanceAtRef.current = performance.now();
    };
    const onWindowOffline = (): void => {
      lastOfflineObservedAtRef.current = performance.now();
      void checkRef.current();
    };
    window.addEventListener(CONSOLE_SERVER_REACHABLE_EVENT, onServerReachable);
    window.addEventListener(CONSOLE_LOCAL_COPY_SERVED_EVENT, onLocalCopyServed);
    window.addEventListener('online', recordBrowserOnline, true);
    window.addEventListener('offline', recordBrowserOffline, true);
    window.addEventListener('online', checkOnOnline);
    window.addEventListener('offline', onWindowOffline);
    return () => {
      window.removeEventListener(
        CONSOLE_SERVER_REACHABLE_EVENT,
        onServerReachable,
      );
      window.removeEventListener(
        CONSOLE_LOCAL_COPY_SERVED_EVENT,
        onLocalCopyServed,
      );
      window.removeEventListener('online', recordBrowserOnline, true);
      window.removeEventListener('offline', recordBrowserOffline, true);
      window.removeEventListener('online', checkOnOnline);
      window.removeEventListener('offline', onWindowOffline);
    };
  }, [markOnline, reportNetworkFailure]);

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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      void checkRef.current();
    } else if (typeof navigator !== 'undefined' && navigator.onLine) {
      markOnline();
    }
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer, markOnline]);

  return {
    isOnline,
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
