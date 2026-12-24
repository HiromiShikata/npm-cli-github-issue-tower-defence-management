import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  appendCloseEvent,
  appendCloseEventCount,
  countCloseEvents,
} from './consoleCloseEventStore';

describe('consoleCloseEventStore', () => {
  let baseDir: string;
  const hourMs = 60 * 60 * 1000;
  const rateWindows = [
    { key: 'h1', tauHours: 1 },
    { key: 'h3', tauHours: 3 },
    { key: 'h5', tauHours: 5 },
  ] as const;

  const normalizedRates = (eventAgesMs: number[]) =>
    Object.fromEntries(
      rateWindows.map(({ key, tauHours }) => [
        key,
        Math.round(
          eventAgesMs.reduce(
            (sum, ageMs) => sum + Math.exp(-ageMs / (tauHours * hourMs)),
            0,
          ) / tauHours,
        ),
      ]),
    );

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'close-events-'));
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  describe('countCloseEvents', () => {
    it('returns zero counts when no events have been recorded', () => {
      const nowMs = 1_000_000_000_000;
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 0,
        h3: 0,
        h5: 0,
      });
    });

    it('normalizes a recent event at 30 min decay', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 30 * 60 * 1000);
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 1,
        h3: 0,
        h5: 0,
      });
    });

    it('normalizes an event at 90 min decay', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 90 * 60 * 1000);
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 0,
        h3: 0,
        h5: 0,
      });
    });

    it('event aged 4h contributes 0 to all windows', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 4 * 60 * 60 * 1000);
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 0,
        h3: 0,
        h5: 0,
      });
    });

    it('event at exactly 1h decays to 0 in h1 window', () => {
      const nowMs = 1_000_000_000_000;
      const oneHourMs = 60 * 60 * 1000;
      appendCloseEvent(baseDir, 'acme', nowMs - oneHourMs);
      const counts = countCloseEvents(baseDir, 'acme', nowMs);
      expect(counts.h1).toBe(0);
      expect(counts.h3).toBe(0);
      expect(counts.h5).toBe(0);
    });

    it('sums EMA contributions from events spread across windows', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 20 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 90 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 4 * 60 * 60 * 1000);
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 1,
        h3: 1,
        h5: 0,
      });
    });

    it('keeps events per project isolated', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 10 * 60 * 1000);
      expect(countCloseEvents(baseDir, 'acme', nowMs).h1).toBe(1);
      expect(countCloseEvents(baseDir, 'initech', nowMs).h1).toBe(0);
    });

    it('normalizes longer time constants to the same per-hour rate', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 20 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 20 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 20 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 2 * 60 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 2 * 60 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 2 * 60 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 4 * 60 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 4 * 60 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 4 * 60 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 4 * 60 * 60 * 1000);
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 3,
        h3: 2,
        h5: 1,
      });
    });

    describe('EMA computation', () => {
      it('normalizes a single event at nowMs', () => {
        const nowMs = 1_000_000_000_000;
        appendCloseEvent(baseDir, 'acme', nowMs);
        expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
          h1: 1,
          h3: 0,
          h5: 0,
        });
      });

      it('normalizes an event aged 2h', () => {
        const nowMs = 1_000_000_000_000;
        appendCloseEvent(baseDir, 'acme', nowMs - 2 * 60 * 60 * 1000);
        const counts = countCloseEvents(baseDir, 'acme', nowMs);
        expect(counts.h1).toBe(0);
        expect(counts.h3).toBe(0);
        expect(counts.h5).toBe(0);
      });

      it('returns normalized rates for a burst at the current time', () => {
        const nowMs = 1_000_000_000_000;
        appendCloseEventCount(baseDir, 'acme', 60, nowMs);
        expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
          h1: 60,
          h3: 20,
          h5: 12,
        });
      });

      it('returns normalized rates for a steady fifteen-hour stream', () => {
        const nowMs = 1_000_000_000_000;
        const eventAgesMs = Array.from(
          { length: 150 },
          (_, slot) => (slot + 0.5) * 6 * 60 * 1000,
        );
        eventAgesMs.forEach((ageMs) =>
          appendCloseEvent(baseDir, 'acme', nowMs - ageMs),
        );

        // The 5h kernel loses e^-3 of its mass beyond the 15-hour window, so its rounded steady value is 9 for 10 closes per hour.
        const expectedRates = { ...normalizedRates(eventAgesMs), h5: 9 };
        expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual(expectedRates);
      });
    });
  });

  describe('appendCloseEvent', () => {
    it('creates the project directory when it does not exist', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'new-project', nowMs);
      expect(countCloseEvents(baseDir, 'new-project', nowMs).h1).toBe(1);
    });

    it('prunes events older than 15 hours on append', () => {
      const baseMs = 1_000_000_000_000;
      const fifteenHoursMs = 15 * 60 * 60 * 1000;
      appendCloseEvent(baseDir, 'acme', baseMs - fifteenHoursMs - 1);
      appendCloseEvent(baseDir, 'acme', baseMs);
      expect(countCloseEvents(baseDir, 'acme', baseMs).h1).toBe(1);
    });

    it('does not leave a tmp file behind after writing', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs);
      const dir = path.join(baseDir, 'acme');
      const entries = fs.readdirSync(dir);
      expect(entries.some((e) => e.endsWith('.tmp'))).toBe(false);
    });

    it('accumulates multiple events with EMA decay applied per event age', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 30 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 10 * 60 * 1000);
      appendCloseEvent(baseDir, 'acme', nowMs - 5 * 60 * 1000);
      expect(countCloseEvents(baseDir, 'acme', nowMs).h1).toBe(2);
    });
  });

  describe('appendCloseEventCount', () => {
    it('adds the specified number of events at nowMs', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEventCount(baseDir, 'acme', 3, nowMs);
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 3,
        h3: 1,
        h5: 1,
      });
    });

    it('is a no-op when count is zero', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEventCount(baseDir, 'acme', 0, nowMs);
      expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual({
        h1: 0,
        h3: 0,
        h5: 0,
      });
    });

    it('prunes events older than 15 hours before adding new ones', () => {
      const baseMs = 1_000_000_000_000;
      const fifteenHoursMs = 15 * 60 * 60 * 1000;
      appendCloseEvent(baseDir, 'acme', baseMs - fifteenHoursMs - 1);
      appendCloseEventCount(baseDir, 'acme', 2, baseMs);
      expect(countCloseEvents(baseDir, 'acme', baseMs).h1).toBe(2);
    });

    it('accumulates with existing events', () => {
      const nowMs = 1_000_000_000_000;
      appendCloseEvent(baseDir, 'acme', nowMs - 90 * 60 * 1000);
      appendCloseEventCount(baseDir, 'acme', 2, nowMs);
      expect(countCloseEvents(baseDir, 'acme', nowMs).h1).toBe(2);
      expect(countCloseEvents(baseDir, 'acme', nowMs).h3).toBe(1);
    });
  });
});
