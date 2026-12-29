export type WorkerCpuUsageSample = {
  userUsec: number;
  capturedAtMs: number;
  logicalCpuCount: number;
};

export type WorkerCpuUsageReading = {
  userUsec: number | null;
  capturedAtMs: number;
  logicalCpuCount: number | null;
};

export type WorkerCpuUsageResult = {
  percent: number | null;
  sample: WorkerCpuUsageSample | null;
};

export const generateWorkerCpuUsage = (
  previous: WorkerCpuUsageSample | null,
  current: WorkerCpuUsageReading,
): WorkerCpuUsageResult => {
  if (current.userUsec === null) return { percent: null, sample: previous };
  const sample = {
    userUsec: current.userUsec,
    capturedAtMs: current.capturedAtMs,
    logicalCpuCount: current.logicalCpuCount ?? 0,
  };
  if (previous === null) {
    return current.logicalCpuCount === null
      ? { percent: null, sample: previous }
      : { percent: null, sample };
  }
  if (
    current.logicalCpuCount === null ||
    current.capturedAtMs <= previous.capturedAtMs
  ) {
    return { percent: null, sample: previous };
  }
  if (current.userUsec < previous.userUsec) return { percent: null, sample };
  const elapsedSeconds = (current.capturedAtMs - previous.capturedAtMs) / 1000;
  const percent =
    ((current.userUsec - previous.userUsec) /
      1e6 /
      (elapsedSeconds * current.logicalCpuCount)) *
    100;
  return { percent, sample };
};
