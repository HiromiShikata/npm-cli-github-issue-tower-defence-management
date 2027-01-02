import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let mockRenameFails = false;

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs');
  return {
    ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      if (mockRenameFails) throw new Error('rename failed');
      return actual.renameSync(...args);
    },
  };
});
import {
  createConsoleV2TimerSettingsStore,
  readConsoleV2TimerSettings,
  writeConsoleV2TimerSettings,
} from './consoleV2TimerSettingsStore';

const settingsFileName = 'timer-settings.json';
const sampleSettings = {
  timerMode: true,
  projectMinutes: { acme: 15, beta: 0 },
};

describe('consoleV2TimerSettingsStore', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-timer-settings-'));
  });

  afterEach(() => {
    mockRenameFails = false;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('returns null when the settings file does not exist', () => {
    expect(readConsoleV2TimerSettings(directory)).toBeNull();
  });

  it('reads back the settings it wrote to the same file name', () => {
    writeConsoleV2TimerSettings(directory, sampleSettings);

    expect(readConsoleV2TimerSettings(directory)).toEqual(sampleSettings);
    expect(
      JSON.parse(
        fs.readFileSync(path.join(directory, settingsFileName), 'utf-8'),
      ),
    ).toEqual(sampleSettings);
  });

  it('leaves no temporary file after a successful write', () => {
    writeConsoleV2TimerSettings(directory, sampleSettings);

    expect(fs.readdirSync(directory)).toEqual([settingsFileName]);
  });

  it('keeps the old settings file intact when the rename fails', () => {
    const previous = { timerMode: false, projectMinutes: { acme: 3 } };
    writeConsoleV2TimerSettings(directory, previous);
    mockRenameFails = true;

    expect(() =>
      writeConsoleV2TimerSettings(directory, sampleSettings),
    ).toThrow('rename failed');

    expect(readConsoleV2TimerSettings(directory)).toEqual(previous);
    expect(fs.readdirSync(directory)).toEqual([settingsFileName]);
  });

  it('wraps the store with read and write bound to the directory', () => {
    const store = createConsoleV2TimerSettingsStore(directory);
    store?.write(sampleSettings);

    expect(store?.read()).toEqual(sampleSettings);
    expect(createConsoleV2TimerSettingsStore(null)).toBeUndefined();
    expect(createConsoleV2TimerSettingsStore(undefined)).toBeUndefined();
  });

  it('writes the same file text that the V1 writer produces for the same settings', () => {
    writeConsoleV2TimerSettings(directory, sampleSettings);

    expect(
      fs.readFileSync(path.join(directory, settingsFileName), 'utf-8'),
    ).toBe('{"timerMode":true,"projectMinutes":{"acme":15,"beta":0}}');
  });

  it('reads the file text that the V1 writer produces', () => {
    fs.writeFileSync(
      path.join(directory, settingsFileName),
      '{"timerMode":true,"projectMinutes":{"acme":15,"beta":0}}',
    );

    expect(readConsoleV2TimerSettings(directory)).toEqual(sampleSettings);
  });

  it.each([
    {
      name: 'valid settings',
      raw: '{"timerMode":true,"projectMinutes":{"acme":15,"beta":0}}',
      expected: sampleSettings,
    },
    { name: 'invalid JSON', raw: '{', expected: null },
    {
      name: 'timerMode not a boolean',
      raw: '{"timerMode":"yes","projectMinutes":{}}',
      expected: null,
    },
    {
      name: 'projectMinutes missing',
      raw: '{"timerMode":true}',
      expected: null,
    },
    {
      name: 'projectMinutes is an array',
      raw: '{"timerMode":true,"projectMinutes":[]}',
      expected: null,
    },
    {
      name: 'negative minutes',
      raw: '{"timerMode":true,"projectMinutes":{"a":-1}}',
      expected: null,
    },
    {
      name: 'fractional minutes',
      raw: '{"timerMode":true,"projectMinutes":{"a":1.5}}',
      expected: null,
    },
    {
      name: 'string minutes',
      raw: '{"timerMode":true,"projectMinutes":{"a":"3"}}',
      expected: null,
    },
    { name: 'JSON null', raw: 'null', expected: null },
  ])('returns the expected settings for $name', ({ raw, expected }) => {
    fs.writeFileSync(path.join(directory, settingsFileName), raw);

    expect(readConsoleV2TimerSettings(directory)).toEqual(expected);
  });
});
