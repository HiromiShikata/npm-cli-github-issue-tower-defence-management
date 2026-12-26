import { findNextPjcodeWithMinutes } from '../../../../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';
import type { TimerSettings } from './TimerSettings';

const MILLISECONDS_PER_MINUTE = 60000;

export type ProjectTimer = {
  pjcode: string;
  startedAt: Date;
};

export const continueProjectTimer = (input: {
  stored: ProjectTimer | null;
  pjcode: string;
  now: Date;
  timerModeTurnedOn: boolean;
}): ProjectTimer => {
  if (
    input.stored !== null &&
    input.stored.pjcode === input.pjcode &&
    !input.timerModeTurnedOn
  ) {
    return input.stored;
  }
  return { pjcode: input.pjcode, startedAt: input.now };
};

export const isProjectTimerElapsed = (
  timer: ProjectTimer,
  minutes: number,
  now: Date,
): boolean =>
  minutes > 0 &&
  now.getTime() - timer.startedAt.getTime() >=
    minutes * MILLISECONDS_PER_MINUTE;

export type ProjectTimerDisplay = {
  tone: 'normal' | 'warning' | 'danger' | 'muted';
  timeText: string;
  nextText: string;
};

const formatTimerRemaining = (remainingSeconds: number): string => {
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

export const deriveProjectTimerDisplay = (input: {
  timer: ProjectTimer;
  minutes: number;
  nextPjcode: string | null;
  now: Date;
}): ProjectTimerDisplay | null => {
  if (input.minutes <= 0) {
    return null;
  }
  const remainingMilliseconds =
    input.minutes * MILLISECONDS_PER_MINUTE -
    (input.now.getTime() - input.timer.startedAt.getTime());
  const remainingSeconds = Math.max(0, Math.ceil(remainingMilliseconds / 1000));
  if (input.nextPjcode === null) {
    return {
      tone: 'muted',
      timeText: formatTimerRemaining(remainingSeconds),
      nextText: 'none',
    };
  }
  if (remainingMilliseconds <= 0) {
    return {
      tone: 'danger',
      timeText: 'next submit',
      nextText: input.nextPjcode,
    };
  }
  return {
    tone:
      remainingMilliseconds < MILLISECONDS_PER_MINUTE ? 'warning' : 'normal',
    timeText: formatTimerRemaining(remainingSeconds),
    nextText: input.nextPjcode,
  };
};

export const findNextTimerPjcode = (input: {
  pjcodes: string[];
  currentPjcode: string;
  settings: TimerSettings;
  todoByHumanCounts: Record<string, number>;
  awaitingOwnerCounts: Record<string, number>;
  projectErrors: Record<string, string>;
}): string | null =>
  findNextPjcodeWithMinutes(
    input.pjcodes,
    input.currentPjcode,
    input.settings.projectMinutes,
    input.todoByHumanCounts,
    input.awaitingOwnerCounts,
    input.projectErrors,
  );
