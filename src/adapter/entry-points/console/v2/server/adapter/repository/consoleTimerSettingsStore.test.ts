import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  readConsoleTimerSettings,
  writeConsoleTimerSettings,
} from './consoleTimerSettingsStore';

describe('consoleTimerSettingsStore', () => {
  let baseDir: string;

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-timer-settings-'));
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it('returns null when the settings file does not exist', () => {
    expect(readConsoleTimerSettings(baseDir)).toBeNull();
  });

  it('writes and reads settings as a round trip', () => {
    const settings = {
      timerMode: true,
      projectMinutes: { alpha: 1, beta: 0 },
    };

    writeConsoleTimerSettings(baseDir, settings);

    expect(readConsoleTimerSettings(baseDir)).toEqual(settings);
  });

  it.each([
    'not-json',
    JSON.stringify(null),
    JSON.stringify([]),
    JSON.stringify({ timerMode: 'true', projectMinutes: {} }),
    JSON.stringify({ timerMode: true }),
    JSON.stringify({ timerMode: true, projectMinutes: [] }),
    JSON.stringify({ timerMode: true, projectMinutes: { alpha: -1 } }),
    JSON.stringify({ timerMode: true, projectMinutes: { alpha: 1.5 } }),
    JSON.stringify({ timerMode: true, projectMinutes: { alpha: '1' } }),
  ])('returns null for malformed content %s', (content) => {
    fs.writeFileSync(path.join(baseDir, 'timer-settings.json'), content);

    expect(readConsoleTimerSettings(baseDir)).toBeNull();
  });
});
