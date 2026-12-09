import { useCallback, useRef } from 'react';
import { consoleTimerModeTurnedOnDetect } from '../../../../../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';

export type ConsoleProjectTimerState = {
  isTimerExpired: (minutes: number) => boolean;
  timerStartedAtMs: number;
};

type ProjectTimerStart = {
  pjcode: string | null;
  startedAtMs: number;
};

const TIMER_START_STORAGE_KEY = 'consoleProjectTimerStart';

const isStoredProjectTimerStart = (
  value: unknown,
): value is { pjcode: string; startedAtMs: number } =>
  typeof value === 'object' &&
  value !== null &&
  'pjcode' in value &&
  typeof value.pjcode === 'string' &&
  'startedAtMs' in value &&
  typeof value.startedAtMs === 'number';

const readStoredProjectTimerStart = (): {
  pjcode: string;
  startedAtMs: number;
} | null => {
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(TIMER_START_STORAGE_KEY);
  } catch (error) {
    console.warn('Failed to read console project timer start:', error);
    return null;
  }
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isStoredProjectTimerStart(parsed) ? parsed : null;
  } catch (error) {
    console.warn('Ignoring unreadable console project timer start', error);
    return null;
  }
};

const startProjectTimerFresh = (pjcode: string): ProjectTimerStart => {
  const start: ProjectTimerStart = { pjcode, startedAtMs: Date.now() };
  try {
    window.sessionStorage.setItem(
      TIMER_START_STORAGE_KEY,
      JSON.stringify(start),
    );
  } catch (error) {
    console.warn('Failed to store console project timer start:', error);
  }
  return start;
};

const resumeOrStartProjectTimer = (pjcode: string): ProjectTimerStart => {
  const stored = readStoredProjectTimerStart();
  if (stored !== null && stored.pjcode === pjcode) {
    return stored;
  }
  return startProjectTimerFresh(pjcode);
};

export const useConsoleProjectTimer = (
  pjcode: string | null,
  timerMode: boolean,
): ConsoleProjectTimerState => {
  const startRef = useRef<ProjectTimerStart | null>(null);
  const previousTimerModeRef = useRef(timerMode);
  const timerModeJustTurnedOn = consoleTimerModeTurnedOnDetect(
    previousTimerModeRef.current,
    timerMode,
  );
  previousTimerModeRef.current = timerMode;

  let current = startRef.current;
  if (current === null) {
    current =
      pjcode === null
        ? { pjcode: null, startedAtMs: Date.now() }
        : resumeOrStartProjectTimer(pjcode);
  } else if (
    pjcode !== null &&
    (pjcode !== current.pjcode || timerModeJustTurnedOn)
  ) {
    current = startProjectTimerFresh(pjcode);
  }
  startRef.current = current;

  const isTimerExpired = useCallback((minutes: number): boolean => {
    if (minutes <= 0) {
      return false;
    }
    const start = startRef.current;
    if (start === null) {
      return false;
    }
    return Date.now() - start.startedAtMs >= minutes * 60 * 1000;
  }, []);

  return { isTimerExpired, timerStartedAtMs: current.startedAtMs };
};
