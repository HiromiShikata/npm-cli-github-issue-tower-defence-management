import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  DEFAULT_MAX_CONCURRENT_WORKERS,
  resolveScheduleMaxConcurrentWorkers,
} from './scheduleMaxConcurrentWorkers';

describe('resolveScheduleMaxConcurrentWorkers', () => {
  let tempDir: string;

  const writeFleetConfig = (content: string): string => {
    const fleetConfigFilePath = path.join(tempDir, 'fleet.config.yaml');
    fs.writeFileSync(fleetConfigFilePath, content);
    return fleetConfigFilePath;
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-max-workers-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    [
      null,
      {
        maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
        source: 'built-in default',
      },
    ],
    [
      'fleetName: example\n',
      {
        maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
        source: 'built-in default',
      },
    ],
    [
      'preparationWorker:\n  otherSetting: true\n',
      {
        maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
        source: 'built-in default',
      },
    ],
    [
      'preparationWorker:\n  maxConcurrentWorkers: null\n',
      {
        maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
        source: 'built-in default',
      },
    ],
    [
      'preparationWorker:\n  maxConcurrentWorkers: 37\n',
      { maxConcurrentWorkers: 37, source: 'fleetConfig' },
    ],
  ])('returns the contracted result for %p', (yamlText, expectedResult) => {
    const fleetConfigFilePath =
      yamlText === null ? null : writeFleetConfig(yamlText);

    expect(resolveScheduleMaxConcurrentWorkers(fleetConfigFilePath)).toEqual(
      expectedResult,
    );
  });

  it.each([['0'], ['-3'], ['2.5'], ['"abc"'], ['true']])(
    'throws when maxConcurrentWorkers is %p',
    (yamlValue) => {
      const fleetConfigFilePath = writeFleetConfig(
        `preparationWorker:\n  maxConcurrentWorkers: ${yamlValue}\n`,
      );

      expect(() =>
        resolveScheduleMaxConcurrentWorkers(fleetConfigFilePath),
      ).toThrow(
        new RegExp(
          `(?=.*${fleetConfigFilePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=.*preparationWorker\\.maxConcurrentWorkers)(?=.*integer of at least 1)`,
        ),
      );
    },
  );

  it('throws with the path when the fleet config file does not exist', () => {
    const fleetConfigFilePath = path.join(tempDir, 'missing.yaml');

    expect(() =>
      resolveScheduleMaxConcurrentWorkers(fleetConfigFilePath),
    ).toThrow(fleetConfigFilePath);
  });
});
