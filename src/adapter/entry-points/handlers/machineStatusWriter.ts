import fs from 'fs';
import path from 'path';
import os from 'os';
import { randomUUID } from 'crypto';
import { DiskConfig } from '../cli/projectConfig';
import {
  ProcHostMetricsRepository,
  cycleMinutesFromFetchTimestamps,
  parseCpuRunqueueStateLine,
  parseIoPressureSome60,
} from '../../repositories/ProcHostMetricsRepository';
import {
  measureWorkerCpu,
  type WorkerCpuSample,
} from '../../repositories/workerCpuUsage';
import { FileSystemWorkerToolCallRepository } from '../../repositories/FileSystemWorkerToolCallRepository';

export type MachineStatusWriterParams = {
  dashboardDataDir: string | null | undefined;
  allIssuesCacheDir: string | null | undefined;
  disks?: DiskConfig[] | null;
  configuredName?: string | null;
  hostMetricsRepository?: ProcHostMetricsRepository;
  now?: Date;
  workerLogDirectory?: string;
};

export type MachineStatusDisk = {
  title: string;
  pct: number;
};

export type MachineStatusFile = {
  memPct: number;
  cpuPct: number;
  diskPct: number;
  disks?: MachineStatusDisk[];
  load: [number, number, number];
  cycleMinutes: number | null;
  diskWaitProcessCount: number;
  swapUsedPercent: number | null;
  lastFetchedAt: string | null;
  capturedAt: string;
  hostname?: string | null;
  configuredName?: string | null;
  runqueue?: ReturnType<typeof parseCpuRunqueueStateLine>;
  ioPressureSome60?: number | null;
  workerCpuPct?: number | null;
  workerCpuSample?: WorkerCpuSample | null;
  workerToolCallCount?: number | null;
};

const writeJsonAtomic = (filePath: string, data: unknown): void => {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data));
  fs.renameSync(tmpPath, filePath);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const readLastFetchedAtFromJsonFile = (filePath: string): string | null => {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (isRecord(parsed) && typeof parsed.lastFetchedAt === 'string') {
    return parsed.lastFetchedAt;
  }
  return null;
};

const readPreviousWorkerMeasurement = (
  filePath: string,
): { percent: number | null; sample: WorkerCpuSample | null } => {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!isRecord(value)) return { percent: null, sample: null };
    const sampleValue = value.workerCpuSample;
    const sample =
      isRecord(sampleValue) &&
      typeof sampleValue.userUsec === 'number' &&
      typeof sampleValue.capturedAtMs === 'number' &&
      typeof sampleValue.logicalCpuCount === 'number'
        ? {
            userUsec: sampleValue.userUsec,
            capturedAtMs: sampleValue.capturedAtMs,
            logicalCpuCount: sampleValue.logicalCpuCount,
          }
        : null;
    return {
      percent:
        typeof value.workerCpuPct === 'number' ? value.workerCpuPct : null,
      sample,
    };
  } catch {
    return { percent: null, sample: null };
  }
};

export const writeMachineStatus = async (
  params: MachineStatusWriterParams,
): Promise<void> => {
  const { dashboardDataDir, allIssuesCacheDir } = params;
  if (!dashboardDataDir) {
    return;
  }

  const hostMetricsRepository =
    params.hostMetricsRepository ?? new ProcHostMetricsRepository();

  const memPct = hostMetricsRepository.readMemoryUsedPercent();
  const cpuPct = await hostMetricsRepository.readCpuUsedPercent();
  const diskPct = hostMetricsRepository.readDiskUsedPercent();
  const load = hostMetricsRepository.readLoadAverages();
  const diskWaitProcessCount = hostMetricsRepository.readDiskWaitProcessCount();
  const swapUsedPercent = hostMetricsRepository.readSwapUsedPercent();
  const hostname = hostMetricsRepository.readHostname();
  const capturedAt = params.now ?? new Date();
  const previousWorkerMeasurement = readPreviousWorkerMeasurement(
    path.join(dashboardDataDir, 'machine-status.json'),
  );
  const currentWorkerSample = (() => {
    const userUsec = hostMetricsRepository.readWorkerCpuUserUsec();
    return userUsec === null
      ? null
      : {
          userUsec,
          capturedAtMs: capturedAt.getTime(),
          logicalCpuCount: hostMetricsRepository.readLogicalCpuCount(),
        };
  })();
  const workerCpu = measureWorkerCpu(
    previousWorkerMeasurement,
    currentWorkerSample,
  );
  let workerToolCallCount: number | null = null;
  try {
    if (hostname !== null) {
      workerToolCallCount =
        (
          await new FileSystemWorkerToolCallRepository({
            logDirectory:
              params.workerLogDirectory ?? path.join(os.homedir(), 'logs-aw'),
            stateFilePath: path.join(
              dashboardDataDir,
              'worker-tool-call-state.json',
            ),
          }).countByHostname(capturedAt.getTime())
        ).get(hostname) ?? 0;
    }
  } catch {
    workerToolCallCount = null;
  }
  const runqueue = parseCpuRunqueueStateLine(
    hostMetricsRepository.readCpuRunqueueStateText() ?? '',
  );
  const ioPressureSome60 = parseIoPressureSome60(
    hostMetricsRepository.readIoPressureText() ?? '',
  );

  const configuredDisks = params.disks ?? [];
  const disks: MachineStatusDisk[] = configuredDisks.map((disk) => ({
    title: disk.title,
    pct: hostMetricsRepository.readDiskUsedPercentForMountpoint(
      disk.mountpoint,
    ),
  }));

  const machineStatusPath = path.join(dashboardDataDir, 'machine-status.json');
  const previousLastFetchedAt =
    readLastFetchedAtFromJsonFile(machineStatusPath);
  const currentLastFetchedAt = allIssuesCacheDir
    ? readLastFetchedAtFromJsonFile(path.join(allIssuesCacheDir, 'latest.json'))
    : null;
  const cycleMinutes = cycleMinutesFromFetchTimestamps(
    previousLastFetchedAt,
    currentLastFetchedAt,
  );

  const file: MachineStatusFile = {
    memPct,
    cpuPct,
    diskPct,
    ...(disks.length > 0 ? { disks } : {}),
    load: [load.oneMinute, load.fiveMinute, load.fifteenMinute],
    cycleMinutes,
    diskWaitProcessCount,
    swapUsedPercent,
    lastFetchedAt: currentLastFetchedAt,
    capturedAt: capturedAt.toISOString(),
    hostname,
    configuredName: params.configuredName ?? null,
    runqueue,
    ioPressureSome60,
    workerCpuPct: workerCpu.percent,
    workerCpuSample: workerCpu.sample,
    workerToolCallCount,
  };

  writeJsonAtomic(machineStatusPath, file);
};
