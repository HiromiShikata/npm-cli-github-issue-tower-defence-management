export type WorkerCpuSample = {
  userUsec: number;
  capturedAtMs: number;
  logicalCpuCount: number;
};

export type WorkerCpuMeasurement = {
  percent: number | null;
  sample: WorkerCpuSample | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const parseWorkerCpuMeasurement = (
  value: unknown,
): WorkerCpuMeasurement => {
  if (!isRecord(value)) return { percent: null, sample: null };
  const sampleValue = value.workerCpuSample;
  const sample =
    isRecord(sampleValue) &&
    typeof sampleValue.userUsec === 'number' &&
    Number.isFinite(sampleValue.userUsec) &&
    typeof sampleValue.capturedAtMs === 'number' &&
    Number.isFinite(sampleValue.capturedAtMs) &&
    typeof sampleValue.logicalCpuCount === 'number' &&
    Number.isFinite(sampleValue.logicalCpuCount)
      ? {
          userUsec: sampleValue.userUsec,
          capturedAtMs: sampleValue.capturedAtMs,
          logicalCpuCount: sampleValue.logicalCpuCount,
        }
      : null;
  return {
    percent:
      typeof value.workerCpuPct === 'number' &&
      Number.isFinite(value.workerCpuPct)
        ? value.workerCpuPct
        : null,
    sample,
  };
};

export const parseCgroupUserUsec = (text: string): number | null => {
  const line = text.split('\n').find((entry) => entry.startsWith('user_usec '));
  if (line === undefined) return null;
  const value = Number(line.slice('user_usec '.length).trim());
  return Number.isInteger(value) && value >= 0 ? value : null;
};

export const measureWorkerCpu = (
  previous: WorkerCpuMeasurement,
  current: WorkerCpuSample | null,
): WorkerCpuMeasurement => {
  if (current === null) return { percent: null, sample: previous.sample };
  if (previous.sample === null) return { percent: null, sample: current };
  const elapsed = current.capturedAtMs - previous.sample.capturedAtMs;
  if (elapsed >= 0 && elapsed < 5000) return previous;
  if (elapsed < 0 || current.userUsec < previous.sample.userUsec) {
    return { percent: null, sample: current };
  }
  return {
    percent:
      ((current.userUsec - previous.sample.userUsec) /
        1000 /
        (elapsed * current.logicalCpuCount)) *
      100,
    sample: current,
  };
};
