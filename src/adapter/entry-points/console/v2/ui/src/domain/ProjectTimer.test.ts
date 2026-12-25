import { describe, expect, it } from 'vitest';
import {
  continueProjectTimer,
  deriveProjectTimerDisplay,
  findNextTimerPjcode,
  isProjectTimerElapsed,
} from './ProjectTimer';
import type { TimerSettings } from './TimerSettings';

const now = new Date('2026-12-24T02:00:00Z');
const startedAt = new Date('2026-12-24T01:30:00Z');

const settings = (projectMinutes: Record<string, number>): TimerSettings => ({
  timerMode: true,
  projectMinutes,
});

describe('ProjectTimer', () => {
  it('continues only the stored timer for the same project', () => {
    const cases: Array<{
      stored: { pjcode: string; startedAt: Date } | null;
      pjcode: string;
      timerModeTurnedOn: boolean;
      expected: { pjcode: string; startedAt: Date };
    }> = [
      {
        stored: { pjcode: 'alpha', startedAt },
        pjcode: 'alpha',
        timerModeTurnedOn: false,
        expected: { pjcode: 'alpha', startedAt },
      },
      {
        stored: { pjcode: 'alpha', startedAt },
        pjcode: 'beta',
        timerModeTurnedOn: false,
        expected: { pjcode: 'beta', startedAt: now },
      },
      {
        stored: null,
        pjcode: 'alpha',
        timerModeTurnedOn: false,
        expected: { pjcode: 'alpha', startedAt: now },
      },
      {
        stored: { pjcode: 'alpha', startedAt },
        pjcode: 'alpha',
        timerModeTurnedOn: true,
        expected: { pjcode: 'alpha', startedAt: now },
      },
    ];

    for (const testCase of cases) {
      expect(
        continueProjectTimer({
          stored: testCase.stored,
          pjcode: testCase.pjcode,
          now,
          timerModeTurnedOn: testCase.timerModeTurnedOn,
        }),
      ).toEqual(testCase.expected);
    }
  });

  it('reports elapsed only at or after a positive configured duration', () => {
    const timer = { pjcode: 'alpha', startedAt };
    const cases: Array<{ minutes: number; now: Date; expected: boolean }> = [
      { minutes: 0, now, expected: false },
      { minutes: -1, now, expected: false },
      {
        minutes: 30,
        now: new Date('2026-12-24T01:59:59.999Z'),
        expected: false,
      },
      { minutes: 30, now, expected: true },
      { minutes: 30, now: new Date('2026-12-24T02:00:01Z'), expected: true },
    ];

    for (const testCase of cases) {
      expect(isProjectTimerElapsed(timer, testCase.minutes, testCase.now)).toBe(
        testCase.expected,
      );
    }
  });

  it('derives the V1 timer display, including muted and urgency tones', () => {
    const cases: Array<{
      minutes: number;
      nextPjcode: string | null;
      now: Date;
      expected: {
        tone: 'normal' | 'warning' | 'danger' | 'muted';
        timeText: string;
        nextText: string;
      } | null;
    }> = [
      {
        minutes: 0,
        nextPjcode: 'beta',
        now,
        expected: null,
      },
      {
        minutes: 30,
        nextPjcode: null,
        now: new Date('2026-12-24T01:30:00Z'),
        expected: { tone: 'muted', timeText: '30:00', nextText: 'none' },
      },
      {
        minutes: 30,
        nextPjcode: 'beta',
        now: new Date('2026-12-24T01:59:30.001Z'),
        expected: { tone: 'warning', timeText: '00:30', nextText: 'beta' },
      },
      {
        minutes: 30,
        nextPjcode: 'beta',
        now,
        expected: { tone: 'danger', timeText: 'next submit', nextText: 'beta' },
      },
      {
        minutes: 30,
        nextPjcode: null,
        now,
        expected: { tone: 'muted', timeText: '00:00', nextText: 'none' },
      },
    ];

    for (const testCase of cases) {
      expect(
        deriveProjectTimerDisplay({
          timer: { pjcode: 'alpha', startedAt },
          minutes: testCase.minutes,
          nextPjcode: testCase.nextPjcode,
          now: testCase.now,
        }),
      ).toEqual(testCase.expected);
    }
  });

  it('finds the next eligible project in board order', () => {
    const cases: Array<{
      pjcodes: string[];
      currentPjcode: string;
      settings: TimerSettings;
      todoByHumanCounts: Record<string, number>;
      awaitingOwnerCounts: Record<string, number>;
      projectErrors: Record<string, string>;
      expected: string | null;
    }> = [
      {
        pjcodes: ['alpha', 'beta', 'gamma'],
        currentPjcode: 'alpha',
        settings: settings({}),
        todoByHumanCounts: { beta: 1 },
        awaitingOwnerCounts: {},
        projectErrors: {},
        expected: 'beta',
      },
      {
        pjcodes: ['alpha', 'beta', 'gamma'],
        currentPjcode: 'alpha',
        settings: settings({ beta: 0, gamma: 20 }),
        todoByHumanCounts: { beta: 1, gamma: 0 },
        awaitingOwnerCounts: { gamma: 1 },
        projectErrors: {},
        expected: 'gamma',
      },
      {
        pjcodes: ['alpha', 'beta'],
        currentPjcode: 'alpha',
        settings: settings({ beta: 20 }),
        todoByHumanCounts: {},
        awaitingOwnerCounts: {},
        projectErrors: {},
        expected: null,
      },
      {
        pjcodes: ['alpha', 'beta'],
        currentPjcode: 'alpha',
        settings: settings({ alpha: 20 }),
        todoByHumanCounts: { alpha: 1 },
        awaitingOwnerCounts: {},
        projectErrors: {},
        expected: null,
      },
      {
        pjcodes: ['alpha', 'beta', 'gamma'],
        currentPjcode: 'missing',
        settings: settings({}),
        todoByHumanCounts: { alpha: 1 },
        awaitingOwnerCounts: {},
        projectErrors: {},
        expected: 'alpha',
      },
      {
        pjcodes: ['alpha', 'beta', 'gamma'],
        currentPjcode: 'alpha',
        settings: settings({}),
        todoByHumanCounts: { beta: 1, gamma: 1 },
        awaitingOwnerCounts: {},
        projectErrors: { beta: 'failed to load' },
        expected: 'gamma',
      },
    ];

    for (const testCase of cases) {
      expect(findNextTimerPjcode(testCase)).toBe(testCase.expected);
    }
  });
});
