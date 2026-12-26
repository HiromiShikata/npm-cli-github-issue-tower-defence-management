import { describe, expect, it } from 'vitest';
import type { TimerSettings } from './TimerSettings';
import {
  createDefaultTimerSettings,
  resolveProjectTimerMinutes,
  setProjectTimerMinutes,
  stepProjectTimerMinutes,
} from './TimerSettings';

const settings = (projectMinutes: Record<string, number>): TimerSettings => ({
  timerMode: true,
  projectMinutes,
});

describe('TimerSettings', () => {
  it('creates timer mode off with no project minutes', () => {
    expect(createDefaultTimerSettings()).toEqual({
      timerMode: false,
      projectMinutes: {},
    });
  });

  it('resolves configured minutes and the V1 default', () => {
    const cases: Array<{
      settings: TimerSettings;
      pjcode: string;
      expected: number;
    }> = [
      { settings: settings({ alpha: 30 }), pjcode: 'alpha', expected: 30 },
      { settings: settings({ alpha: 0 }), pjcode: 'alpha', expected: 0 },
      { settings: settings({ alpha: 30 }), pjcode: 'beta', expected: 15 },
    ];

    for (const testCase of cases) {
      expect(
        resolveProjectTimerMinutes(testCase.settings, testCase.pjcode),
      ).toBe(testCase.expected);
    }
  });

  it('normalizes typed minutes and returns a new settings object', () => {
    const original = settings({ alpha: 30, beta: 45 });
    const cases: Array<{
      minutes: number;
      expected: number;
    }> = [
      { minutes: 12.9, expected: 12 },
      { minutes: 0, expected: 0 },
      { minutes: -1, expected: 0 },
      { minutes: Number.NaN, expected: 0 },
      { minutes: Number.POSITIVE_INFINITY, expected: 0 },
    ];

    for (const testCase of cases) {
      const result = setProjectTimerMinutes(
        original,
        'alpha',
        testCase.minutes,
      );
      expect(result).toEqual({
        timerMode: true,
        projectMinutes: { alpha: testCase.expected, beta: 45 },
      });
      expect(result).not.toBe(original);
      expect(original).toEqual(settings({ alpha: 30, beta: 45 }));
    }
  });

  it('does not cap typed minutes', () => {
    expect(setProjectTimerMinutes(settings({}), 'alpha', 1000)).toEqual({
      timerMode: true,
      projectMinutes: { alpha: 1000 },
    });
  });

  it('steps from the displayed value with a zero floor and 999 cap', () => {
    const cases: Array<{
      settings: TimerSettings;
      pjcode: string;
      step: 'increment' | 'decrement';
      expected: TimerSettings;
    }> = [
      {
        settings: settings({}),
        pjcode: 'alpha',
        step: 'increment',
        expected: settings({ alpha: 16 }),
      },
      {
        settings: settings({}),
        pjcode: 'alpha',
        step: 'decrement',
        expected: settings({ alpha: 14 }),
      },
      {
        settings: settings({ alpha: 0 }),
        pjcode: 'alpha',
        step: 'decrement',
        expected: settings({ alpha: 0 }),
      },
      {
        settings: settings({ alpha: 998 }),
        pjcode: 'alpha',
        step: 'increment',
        expected: settings({ alpha: 999 }),
      },
      {
        settings: settings({ alpha: 999 }),
        pjcode: 'alpha',
        step: 'increment',
        expected: settings({ alpha: 999 }),
      },
      {
        settings: settings({ alpha: 1000 }),
        pjcode: 'alpha',
        step: 'increment',
        expected: settings({ alpha: 999 }),
      },
    ];

    for (const testCase of cases) {
      expect(
        stepProjectTimerMinutes(
          testCase.settings,
          testCase.pjcode,
          testCase.step,
        ),
      ).toEqual(testCase.expected);
    }
  });
});
