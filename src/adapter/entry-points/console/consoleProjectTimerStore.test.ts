import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ConsoleTimeTrackingSettings } from '../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';
import {
  readConsoleTimerSettings,
  deleteProjectTimer,
  readProjectTimer,
  writeConsoleTimerSettings,
  writeProjectTimer,
} from './consoleProjectTimerStore';
import { readConsoleTimerSettings as readCliConsoleTimerSettings } from '../cli/consoleTimerSettingsStore';

describe('consoleProjectTimerStore', () => {
  let baseDir: string;

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-timer-'));
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  describe('readProjectTimer', () => {
    it('returns null when timer file does not exist', () => {
      expect(readProjectTimer(baseDir, 'acme')).toBeNull();
    });

    it('returns null when file content is invalid JSON', () => {
      const dir = path.join(baseDir, 'acme');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'timer.json'), 'not-json');
      expect(readProjectTimer(baseDir, 'acme')).toBeNull();
    });

    it('returns null when startedAt is missing', () => {
      const dir = path.join(baseDir, 'acme');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'timer.json'),
        JSON.stringify({ durationSeconds: 1800 }),
      );
      expect(readProjectTimer(baseDir, 'acme')).toBeNull();
    });

    it('returns null when durationSeconds is not a positive number', () => {
      const dir = path.join(baseDir, 'acme');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'timer.json'),
        JSON.stringify({
          startedAt: '2026-08-30T00:00:00.000Z',
          durationSeconds: 0,
        }),
      );
      expect(readProjectTimer(baseDir, 'acme')).toBeNull();
    });

    it('returns valid timer data when file is well-formed', () => {
      const timer = {
        startedAt: '2026-08-30T00:00:00.000Z',
        durationSeconds: 1800,
      };
      writeProjectTimer(baseDir, 'acme', timer);
      expect(readProjectTimer(baseDir, 'acme')).toEqual(timer);
    });
  });

  describe('writeProjectTimer', () => {
    it('creates the directory and writes timer atomically', () => {
      const timer = {
        startedAt: '2026-08-30T10:00:00.000Z',
        durationSeconds: 3600,
      };
      writeProjectTimer(baseDir, 'acme', timer);
      const filePath = path.join(baseDir, 'acme', 'timer.json');
      expect(fs.existsSync(filePath)).toBe(true);
      expect(JSON.parse(fs.readFileSync(filePath, 'utf-8'))).toEqual(timer);
    });

    it('overwrites an existing timer file', () => {
      const first = {
        startedAt: '2026-08-30T10:00:00.000Z',
        durationSeconds: 1800,
      };
      const second = {
        startedAt: '2026-08-30T11:00:00.000Z',
        durationSeconds: 3600,
      };
      writeProjectTimer(baseDir, 'acme', first);
      writeProjectTimer(baseDir, 'acme', second);
      expect(readProjectTimer(baseDir, 'acme')).toEqual(second);
    });
  });

  describe('deleteProjectTimer', () => {
    it('removes an existing timer file', () => {
      const timer = {
        startedAt: '2026-08-30T10:00:00.000Z',
        durationSeconds: 1800,
      };
      writeProjectTimer(baseDir, 'acme', timer);
      deleteProjectTimer(baseDir, 'acme');
      expect(readProjectTimer(baseDir, 'acme')).toBeNull();
    });

    it('does not throw when timer file does not exist', () => {
      expect(() => deleteProjectTimer(baseDir, 'acme')).not.toThrow();
    });
  });

  describe('console timer settings', () => {
    it('returns null before settings have been saved', () => {
      expect(readConsoleTimerSettings(baseDir)).toBeNull();
    });

    it('persists timer mode and project minutes under the console data directory', () => {
      const settings = {
        timerMode: true,
        projectMinutes: { alpha: 1, beta: 0 },
      };

      writeConsoleTimerSettings(baseDir, settings);

      expect(readConsoleTimerSettings(baseDir)).toEqual(settings);
    });

    const settingsCases: ConsoleTimeTrackingSettings[] = [
      {
        timerMode: true,
        projectMinutes: { alpha: 15, beta: 0 },
      },
      {
        timerMode: false,
        projectMinutes: { gamma: 90 },
      },
    ];

    it.each(settingsCases)(
      'round-trips settings through the console module: $timerMode',
      (settings) => {
        writeConsoleTimerSettings(baseDir, settings);

        expect(readConsoleTimerSettings(baseDir)).toEqual(settings);
      },
    );

    it('writes timer-settings.json directly under the console data directory', () => {
      const settings = { timerMode: true, projectMinutes: { alpha: 30 } };

      writeConsoleTimerSettings(baseDir, settings);

      expect(fs.existsSync(path.join(baseDir, 'timer-settings.json'))).toBe(
        true,
      );
      expect(
        fs.existsSync(path.join(baseDir, 'console', 'timer-settings.json')),
      ).toBe(false);
    });

    it('lets the cli module read the file written through the console module', () => {
      const settings = { timerMode: false, projectMinutes: { alpha: 45 } };

      writeConsoleTimerSettings(baseDir, settings);

      expect(readCliConsoleTimerSettings(baseDir)).toEqual(settings);
    });

    it.each([
      {
        name: 'timerMode is not boolean',
        value: { timerMode: 'true', projectMinutes: { alpha: 1 } },
      },
      {
        name: 'projectMinutes is not an object',
        value: { timerMode: true, projectMinutes: [] },
      },
      {
        name: 'project minutes are negative',
        value: { timerMode: true, projectMinutes: { alpha: -1 } },
      },
      {
        name: 'project minutes are fractional',
        value: { timerMode: true, projectMinutes: { alpha: 1.5 } },
      },
      {
        name: 'project minutes are not numeric',
        value: { timerMode: true, projectMinutes: { alpha: '1' } },
      },
    ])('returns null when $name', ({ value }) => {
      const settingsPath = path.join(baseDir, 'timer-settings.json');
      fs.writeFileSync(settingsPath, JSON.stringify(value));

      expect(readConsoleTimerSettings(baseDir)).toBeNull();
    });

    it('replaces settings atomically without leaving a temporary file', () => {
      const settings = {
        timerMode: false,
        projectMinutes: { alpha: 0, beta: 4 },
      };

      writeConsoleTimerSettings(baseDir, settings);

      expect(readConsoleTimerSettings(baseDir)).toEqual(settings);
      expect(
        fs.readdirSync(baseDir).filter((entry) => entry.endsWith('.tmp')),
      ).toEqual([]);
    });
  });
});
