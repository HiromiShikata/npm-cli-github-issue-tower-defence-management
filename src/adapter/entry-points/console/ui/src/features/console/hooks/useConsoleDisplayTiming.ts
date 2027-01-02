import { useEffect, useRef } from 'react';
import { recordClientDiagnostic } from '../lib/clientDiagnostics';
import {
  type ConsoleDisplaySurface,
  createConsoleDisplayTimingRecorder,
} from '../lib/consoleDisplayTiming';

const consoleDisplayTimingRecorder = createConsoleDisplayTimingRecorder({
  nowMs: () => performance.now(),
  isOnline: () => navigator.onLine,
  record: (timing) => {
    recordClientDiagnostic({ type: 'page_display_timing', ...timing });
  },
});

const isCachedFirstNavigationEnabled = (): boolean => {
  const element = document.querySelector('meta[name="console-feature-flags"]');
  if (element === null) return false;
  try {
    const value: unknown = JSON.parse(element.getAttribute('content') ?? '');
    return (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (value as { consoleCachedFirstNavigation?: boolean })
        .consoleCachedFirstNavigation === true
    );
  } catch {
    return false;
  }
};

export const startConsoleDisplayTimingAtRowPress = (): void => {
  if (!isCachedFirstNavigationEnabled()) return;
  const startedAtMs = performance.now();
  consoleDisplayTimingRecorder.started('detail_body', 'row_press', startedAtMs);
  consoleDisplayTimingRecorder.started(
    'detail_comments',
    'row_press',
    startedAtMs,
  );
};

export const showConsoleDisplayTimingAfterPaint = (
  surface: ConsoleDisplaySurface,
): void => {
  if (!isCachedFirstNavigationEnabled()) return;
  requestAnimationFrame(() => {
    consoleDisplayTimingRecorder.shown(surface);
  });
};

export const useConsoleDisplayTimingPageOpen = (opensItem: boolean): void => {
  const startedRef = useRef(false);
  const opensItemRef = useRef(opensItem);
  useEffect(() => {
    if (!isCachedFirstNavigationEnabled()) return;
    if (!startedRef.current) {
      startedRef.current = true;
      if (opensItemRef.current) {
        consoleDisplayTimingRecorder.started('detail_body', 'page_open', 0);
        consoleDisplayTimingRecorder.started('detail_comments', 'page_open', 0);
      } else {
        consoleDisplayTimingRecorder.started('list', 'page_open', 0);
      }
    }
    const onVisibilityChange = (): void => {
      consoleDisplayTimingRecorder.hiddenChanged(
        document.visibilityState === 'hidden',
      );
    };
    const onPageHide = (): void => {
      consoleDisplayTimingRecorder.left();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);
};
