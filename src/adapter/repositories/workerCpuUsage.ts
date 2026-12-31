export type WorkerCpuSample = {
  userUsec: number;
  capturedAtMs: number;
  logicalCpuCount: number;
};

export type WorkerCpuMeasurement = {
  percent: number | null;
  sample: WorkerCpuSample | null;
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
