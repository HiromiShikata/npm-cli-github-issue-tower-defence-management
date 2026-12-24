import * as fs from 'fs';
import YAML from 'yaml';

export const DEFAULT_MAX_CONCURRENT_WORKERS = 100;

export type ScheduleMaxConcurrentWorkersSource =
  | 'fleetConfig'
  | 'built-in default';

export type ScheduleMaxConcurrentWorkers = {
  maxConcurrentWorkers: number;
  source: ScheduleMaxConcurrentWorkersSource;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const resolveScheduleMaxConcurrentWorkers = (
  fleetConfigFilePath: string | null,
): ScheduleMaxConcurrentWorkers => {
  if (fleetConfigFilePath === null) {
    return {
      maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
      source: 'built-in default',
    };
  }

  const parsed: unknown = YAML.parse(
    fs.readFileSync(fleetConfigFilePath, 'utf8'),
  );
  if (!isRecord(parsed) || !isRecord(parsed['preparationWorker'])) {
    return {
      maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
      source: 'built-in default',
    };
  }

  const value = parsed['preparationWorker']['maxConcurrentWorkers'];
  if (value === undefined || value === null) {
    return {
      maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
      source: 'built-in default',
    };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(
      `preparationWorker.maxConcurrentWorkers in ${fleetConfigFilePath} must be a number integer of at least 1.`,
    );
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `preparationWorker.maxConcurrentWorkers in ${fleetConfigFilePath} must be a number integer of at least 1, but it is ${value}.`,
    );
  }
  return { maxConcurrentWorkers: value, source: 'fleetConfig' };
};
