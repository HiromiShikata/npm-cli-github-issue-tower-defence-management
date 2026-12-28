import { describe, expect, it } from 'vitest';
import {
  computeTimerRemaining,
  formatRemaining,
  formatSnapshotAge,
  isTimerExpired,
} from './consoleHeaderTime';

describe('formatRemaining', () => {
  it.each([
    { milliseconds: 1_800_000, expected: '30:00' },
    { milliseconds: 1, expected: '00:01' },
    { milliseconds: 0, expected: '00:00' },
    { milliseconds: 61_000, expected: '01:01' },
  ])(
    'formats $milliseconds milliseconds as $expected',
    ({ milliseconds, expected }) => {
      expect(formatRemaining(milliseconds)).toBe(expected);
    },
  );
});

describe('formatSnapshotAge', () => {
  it.each([
    {
      generatedAt: '2026-12-27T09:59:30.000Z',
      now: Date.parse('2026-12-27T10:00:00.000Z'),
      expected: '30s ago',
    },
    {
      generatedAt: '2026-12-27T09:59:00.001Z',
      now: Date.parse('2026-12-27T10:00:00.000Z'),
      expected: '59s ago',
    },
    {
      generatedAt: '2026-12-27T09:59:00.000Z',
      now: Date.parse('2026-12-27T10:00:00.000Z'),
      expected: '1m ago',
    },
    {
      generatedAt: '2026-12-27T09:56:55.000Z',
      now: Date.parse('2026-12-27T10:00:00.000Z'),
      expected: '3m ago',
    },
    {
      generatedAt: '2026-12-27T10:00:01.000Z',
      now: Date.parse('2026-12-27T10:00:00.000Z'),
      expected: '0s ago',
    },
    {
      generatedAt: 'not-a-date',
      now: Date.parse('2026-12-27T10:00:00.000Z'),
      expected: null,
    },
  ])(
    'formats snapshot age for $generatedAt',
    ({ generatedAt, now, expected }) => {
      expect(formatSnapshotAge(generatedAt, now)).toBe(expected);
    },
  );
});

describe('computeTimerRemaining', () => {
  it.each([
    {
      timerProjectMinutes: 30,
      timerStart: null,
      timerNow: 1_000,
      expected: null,
    },
    {
      timerProjectMinutes: 30,
      timerStart: 1_000,
      timerNow: 1_000,
      expected: 1_800_000,
    },
    {
      timerProjectMinutes: 30,
      timerStart: 1_000,
      timerNow: 1_801_000,
      expected: 0,
    },
    {
      timerProjectMinutes: 30,
      timerStart: 1_000,
      timerNow: 1_801_001,
      expected: 0,
    },
  ])('computes remaining time from $timerStart and $timerNow', (input) => {
    expect(
      computeTimerRemaining(
        input.timerProjectMinutes,
        input.timerStart,
        input.timerNow,
      ),
    ).toBe(input.expected);
  });
});

describe('isTimerExpired', () => {
  it.each([
    { timerRemaining: 0, timerStart: 1_000, expected: true },
    { timerRemaining: 0, timerStart: null, expected: false },
    { timerRemaining: 5_000, timerStart: 1_000, expected: false },
    { timerRemaining: null, timerStart: 1_000, expected: false },
  ])(
    'returns $expected for remaining $timerRemaining',
    ({ timerRemaining, timerStart, expected }) => {
      expect(isTimerExpired(timerRemaining, timerStart)).toBe(expected);
    },
  );
});
