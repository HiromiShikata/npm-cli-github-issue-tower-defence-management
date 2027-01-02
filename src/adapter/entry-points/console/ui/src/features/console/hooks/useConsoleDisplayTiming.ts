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

export const startConsoleDisplayTimingAtRowPress = (): void => {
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
  requestAnimationFrame(() => {
    consoleDisplayTimingRecorder.shown(surface);
  });
};

export const useConsoleDisplayTimingPageOpen = (opensItem: boolean): void => {
  const startedRef = useRef(false);
  const opensItemRef = useRef(opensItem);
  useEffect(() => {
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
