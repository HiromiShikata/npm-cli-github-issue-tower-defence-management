import fs from 'fs';
import path from 'path';
import { DiskConfig } from '../cli/projectConfig';
import {
  ProcHostMetricsRepository,
  cycleMinutesFromFetchTimestamps,
  parseCpuRunqueueStateLine,
  parseIoPressureSome60,
} from '../../repositories/ProcHostMetricsRepository';
import {
  generateWorkerCpuUsage,
  WorkerCpuUsageSample,
} from '../../../domain/usecases/dashboard/GenerateWorkerCpuUsageUseCase';

export type MachineStatusWriterParams = {
  dashboardDataDir: string | null | undefined;
  allIssuesCacheDir: string | null | undefined;
  disks?: DiskConfig[] | null;
  configuredName?: string | null;
  hostMetricsRepository?: ProcHostMetricsRepository;
  now?: Date;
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
  workerCpuSample?: WorkerCpuUsageSample | null;
};

const writeJsonAtomic = (filePath: string, data: unknown): void => {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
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

const readWorkerCpuSample = (filePath: string): WorkerCpuUsageSample | null => {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (typeof value !== 'object' || value === null) return null;
    if (!isRecord(value)) return null;
    const sample = value.workerCpuSample;
    if (typeof sample !== 'object' || sample === null) return null;
    if (!isRecord(sample)) return null;
    const data = sample;
    return typeof data.userUsec === 'number' &&
      typeof data.capturedAtMs === 'number' &&
      typeof data.logicalCpuCount === 'number'
      ? {
          userUsec: data.userUsec,
          capturedAtMs: data.capturedAtMs,
          logicalCpuCount: data.logicalCpuCount,
        }
      : null;
  } catch {
    return null;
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
  const machineStatusPath = path.join(dashboardDataDir, 'machine-status.json');

  const memPct = hostMetricsRepository.readMemoryUsedPercent();
  const cpuPct = await hostMetricsRepository.readCpuUsedPercent();
  const diskPct = hostMetricsRepository.readDiskUsedPercent();
  const load = hostMetricsRepository.readLoadAverages();
  const diskWaitProcessCount = hostMetricsRepository.readDiskWaitProcessCount();
  const swapUsedPercent = hostMetricsRepository.readSwapUsedPercent();
  const hostname = hostMetricsRepository.readHostname();
  const runqueue = parseCpuRunqueueStateLine(
    hostMetricsRepository.readCpuRunqueueStateText() ?? '',
  );
  const ioPressureSome60 = parseIoPressureSome60(
    hostMetricsRepository.readIoPressureText() ?? '',
  );
  const now = params.now ?? new Date();
  const workerCpu = generateWorkerCpuUsage(
    readWorkerCpuSample(machineStatusPath),
    {
      userUsec: hostMetricsRepository.readWorkerCpuUserUsec(),
      capturedAtMs: now.getTime(),
      logicalCpuCount: hostMetricsRepository.readLogicalCpuCount(),
    },
  );

  const configuredDisks = params.disks ?? [];
  const disks: MachineStatusDisk[] = configuredDisks.map((disk) => ({
    title: disk.title,
    pct: hostMetricsRepository.readDiskUsedPercentForMountpoint(
      disk.mountpoint,
    ),
  }));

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
    capturedAt: now.toISOString(),
    hostname,
    configuredName: params.configuredName ?? null,
    runqueue,
    ioPressureSome60,
    workerCpuPct: workerCpu.percent,
    workerCpuSample: workerCpu.sample,
  };

  writeJsonAtomic(machineStatusPath, file);
};
