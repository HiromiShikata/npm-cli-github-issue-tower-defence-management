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
  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'close-events-'));
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  describe('countCloseEvents', () => {
    test.each([
      {
        name: 'only events older than the retention window',
        eventTimestamps: (nowMs: number) =>
          Array.from({ length: 50 }, () => nowMs - 15 * 60 * 60 * 1000 - 1),
        expected: { h1: 0, h3: 0, h5: 0 },
      },
      {
        name: 'events older than the retention window plus one recent event',
        eventTimestamps: (nowMs: number) => [
          ...Array.from(
            { length: 50 },
            () => nowMs - 15 * 60 * 60 * 1000 - 1,
          ),
          nowMs - 60 * 60 * 1000,
        ],
        expected: { h1: 0, h3: 0, h5: 0 },
      },
    ])(
      'ignores $name',
      ({ eventTimestamps, expected }) => {
        const nowMs = 1_000_000_000_000;
        const eventDirectory = path.join(baseDir, 'acme');
        fs.mkdirSync(eventDirectory, { recursive: true });
        fs.writeFileSync(
          path.join(eventDirectory, '.close-events.json'),
          JSON.stringify(eventTimestamps(nowMs)),
        );

        expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual(expected);
      },
    );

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
          h5: 13,
        });
      });

      test.each([
        { closesPerHour: 1, expected: { h1: 1, h3: 1, h5: 1 } },
        { closesPerHour: 10, expected: { h1: 10, h3: 10, h5: 10 } },
        { closesPerHour: 12, expected: { h1: 12, h3: 12, h5: 12 } },
        { closesPerHour: 15, expected: { h1: 15, h3: 15, h5: 15 } },
        { closesPerHour: 20, expected: { h1: 20, h3: 20, h5: 20 } },
      ])(
        'returns the same rate in all three columns for a steady stream of $closesPerHour closes per hour over fifteen hours',
        ({ closesPerHour, expected }) => {
          const nowMs = 1_000_000_000_000;
          const eventAgesMs = Array.from(
            { length: 15 * closesPerHour },
            (_, slot) => (slot + 0.5) * (60 / closesPerHour) * 60 * 1000,
          );
          eventAgesMs.forEach((ageMs) =>
            appendCloseEvent(baseDir, 'acme', nowMs - ageMs),
          );

          expect(countCloseEvents(baseDir, 'acme', nowMs)).toEqual(expected);
        },
      );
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
