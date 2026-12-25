import { DEFAULT_TIMER_MINUTES } from '../../../../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';

export type TimerSettings = {
  timerMode: boolean;
  projectMinutes: Record<string, number>;
};

export const createDefaultTimerSettings = (): TimerSettings => ({
  timerMode: false,
  projectMinutes: {},
});

export const resolveProjectTimerMinutes = (
  settings: TimerSettings,
  pjcode: string,
): number => settings.projectMinutes[pjcode] ?? DEFAULT_TIMER_MINUTES;

export const setProjectTimerMinutes = (
  settings: TimerSettings,
  pjcode: string,
  minutes: number,
): TimerSettings => ({
  timerMode: settings.timerMode,
  projectMinutes: {
    ...settings.projectMinutes,
    [pjcode]:
      Number.isFinite(minutes) && minutes >= 0 ? Math.trunc(minutes) : 0,
  },
});

export const stepProjectTimerMinutes = (
  settings: TimerSettings,
  pjcode: string,
  step: 'increment' | 'decrement',
): TimerSettings => {
  const currentMinutes = resolveProjectTimerMinutes(settings, pjcode);
  const steppedMinutes =
    step === 'increment'
      ? Math.min(999, currentMinutes + 1)
      : Math.max(0, currentMinutes - 1);
  return setProjectTimerMinutes(settings, pjcode, steppedMinutes);
};
