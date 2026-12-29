export const WORKER_LAUNCH_REFUSAL_REASONS = [
  'unreachable',
  'paused',
  'tdpmVersion',
  'cpu',
  'memory',
  'disk',
] as const;

export type WorkerLaunchRefusalReason =
  (typeof WORKER_LAUNCH_REFUSAL_REASONS)[number];

export type WorkerLaunchSettings = {
  maximumMeanWaitingTasksPerCpu: number;
  minimumAvailableMemoryMib: number;
  minimumRootAvailableBytes: number;
  minimumRemoteHomeAvailableBytes: number;
  reservedMemoryMibPerLiveSession: number;
  maximumReservedMemoryMib: number;
};

export const DEFAULT_WORKER_LAUNCH_SETTINGS: WorkerLaunchSettings = {
  maximumMeanWaitingTasksPerCpu: 600,
  minimumAvailableMemoryMib: 36864,
  minimumRootAvailableBytes: 5 * 1024 * 1024 * 1024,
  minimumRemoteHomeAvailableBytes: 1024 * 1024 * 1024,
  reservedMemoryMibPerLiveSession: 5120,
  maximumReservedMemoryMib: 10240,
};

export const RUN_QUEUE_STATE_STALE_AFTER_SECONDS = 5;
const RUN_QUEUE_STATE_FIELD_COUNT = 16;
const RUN_QUEUE_STATE_EPOCH_FIELD_INDEX = 0;
const RUN_QUEUE_STATE_MEAN_FIELD_INDEX = 8;
const KIB_PER_MIB = 1024;

export type WorkerHostStateReading = {
  reachable: boolean;
  availableMemoryKib: number | null;
  rootAvailableKib: number | null;
  homeAvailableKib: number | null;
  runQueueStateLine: string | null;
  liveSessionCount: number | null;
  bootId?: string | null;
  tdpmVersion?: string | null;
};

export type RunQueueSample = {
  epochSeconds: number;
  meanWaitingTasksPerCpu: number;
};

export const parseRunQueueStateLine = (
  line: string | null,
): RunQueueSample | null => {
  if (line === null) return null;
  const fields = line.trim().split(/\s+/);
  if (fields.length !== RUN_QUEUE_STATE_FIELD_COUNT) return null;
  const epochSeconds = Number(fields[RUN_QUEUE_STATE_EPOCH_FIELD_INDEX]);
  const meanWaitingTasksPerCpu = Number(
    fields[RUN_QUEUE_STATE_MEAN_FIELD_INDEX],
  );
  if (
    !Number.isFinite(epochSeconds) ||
    !Number.isFinite(meanWaitingTasksPerCpu)
  ) {
    return null;
  }
  return { epochSeconds, meanWaitingTasksPerCpu };
};

export const memoryFloorMibOf = (params: {
  isLocal: boolean;
  liveSessionCount: number | null;
  settings: WorkerLaunchSettings;
}): number => {
  if (!params.isLocal) return params.settings.minimumAvailableMemoryMib;
  const reservedMib = Math.min(
    (params.liveSessionCount ?? 0) *
      params.settings.reservedMemoryMibPerLiveSession,
    params.settings.maximumReservedMemoryMib,
  );
  return params.settings.minimumAvailableMemoryMib + reservedMib;
};

export const evaluateWorkerLaunchHost = (params: {
  isLocal: boolean;
  reading: WorkerHostStateReading;
  nowEpochSeconds: number;
  settings: WorkerLaunchSettings;
  priorityDispatch: boolean;
}): WorkerLaunchRefusalReason[] => {
  const { isLocal, reading, nowEpochSeconds, settings, priorityDispatch } =
    params;
  if (!reading.reachable) return ['unreachable'];
  const reasons: WorkerLaunchRefusalReason[] = [];
  if (!priorityDispatch) {
    const runQueue = parseRunQueueStateLine(reading.runQueueStateLine);
    const isFresh =
      runQueue !== null &&
      nowEpochSeconds - runQueue.epochSeconds <=
        RUN_QUEUE_STATE_STALE_AFTER_SECONDS;
    if (
      runQueue !== null &&
      isFresh &&
      runQueue.meanWaitingTasksPerCpu > settings.maximumMeanWaitingTasksPerCpu
    ) {
      reasons.push('cpu');
    }
  }
  const memoryFloorKib =
    memoryFloorMibOf({
      isLocal,
      liveSessionCount: reading.liveSessionCount,
      settings,
    }) * KIB_PER_MIB;
  if (
    reading.availableMemoryKib === null ||
    reading.availableMemoryKib < memoryFloorKib
  ) {
    reasons.push('memory');
  }
  const diskOk =
    reading.rootAvailableKib !== null &&
    reading.rootAvailableKib * 1024 >= settings.minimumRootAvailableBytes &&
    (isLocal ||
      (reading.homeAvailableKib !== null &&
        reading.homeAvailableKib * 1024 >=
          settings.minimumRemoteHomeAvailableBytes));
  if (!diskOk) reasons.push('disk');
  return reasons;
};
