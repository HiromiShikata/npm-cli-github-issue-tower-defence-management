import { describe, expect, it } from 'vitest';
import {
  parseProjectTimerStart,
  resumeOrStartProjectTimer,
  startProjectTimerFresh,
} from './consoleProjectTimerStart';

describe('parseProjectTimerStart', () => {
  it.each([
    { raw: null, expected: null },
    { raw: 'not JSON', expected: null },
    {
      raw: JSON.stringify({
        pjcode: 'project-a',
        startedAtMs: 1_700_000_000_000,
      }),
      expected: { pjcode: 'project-a', startedAtMs: 1_700_000_000_000 },
    },
    { raw: JSON.stringify({ startedAtMs: 1_700_000_000_000 }), expected: null },
    {
      raw: JSON.stringify({ pjcode: 'project-a', startedAtMs: 'now' }),
      expected: null,
    },
  ])('parses $raw', ({ raw, expected }) => {
    expect(parseProjectTimerStart(raw)).toEqual(expected);
  });
});

describe('resumeOrStartProjectTimer', () => {
  it.each([
    {
      stored: null,
      pjcode: 'project-a',
      nowMs: 1_700_000_000_000,
      expected: { pjcode: 'project-a', startedAtMs: 1_700_000_000_000 },
    },
    {
      stored: { pjcode: 'project-a', startedAtMs: 1_699_999_000_000 },
      pjcode: 'project-a',
      nowMs: 1_700_000_000_000,
      expected: { pjcode: 'project-a', startedAtMs: 1_699_999_000_000 },
    },
    {
      stored: { pjcode: 'project-b', startedAtMs: 1_699_999_000_000 },
      pjcode: 'project-a',
      nowMs: 1_700_000_000_000,
      expected: { pjcode: 'project-a', startedAtMs: 1_700_000_000_000 },
    },
  ])('resumes or starts for $pjcode', ({ stored, pjcode, nowMs, expected }) => {
    expect(resumeOrStartProjectTimer(stored, pjcode, nowMs)).toEqual(expected);
  });
});

describe('startProjectTimerFresh', () => {
  it.each([
    {
      pjcode: 'project-a',
      nowMs: 1_700_000_000_000,
      expected: { pjcode: 'project-a', startedAtMs: 1_700_000_000_000 },
    },
  ])('starts a fresh timer at $nowMs', ({ pjcode, nowMs, expected }) => {
    expect(startProjectTimerFresh(pjcode, nowMs)).toEqual(expected);
  });
});
