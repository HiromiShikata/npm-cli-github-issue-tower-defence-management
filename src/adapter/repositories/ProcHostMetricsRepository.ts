import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { ComposeDashboardRunqueue } from '../../domain/usecases/dashboard/ComposeDashboardUseCase';
import { parseCgroupUserUsec } from './workerCpuUsage';

export type CpuSample = {
  total: number;
  idle: number;
};

export type LoadAverages = {
  oneMinute: number;
  fiveMinute: number;
  fifteenMinute: number;
};

const DEFAULT_PROC_DIRECTORY = '/proc';
const DEFAULT_ROOT_PATH = '/';
const CPU_SAMPLE_INTERVAL_MS = 400;

export const parseCpuRunqueueStateLine = (
  text: string,
): ComposeDashboardRunqueue | null => {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const fields = trimmed.split(/\s+/);
  if (fields.length < 4) return null;
  const epochSeconds = Number(fields[0]);
  const minPerCpu = Number(fields[2]);
  const avgPerCpu = Number(fields[3]);
  if (
    !Number.isInteger(epochSeconds) ||
    !Number.isInteger(minPerCpu) ||
    !Number.isFinite(avgPerCpu)
  )
    return null;
  return { epochSeconds, minPerCpu, avgPerCpu };
};

export const parseIoPressureSome60 = (text: string): number | null => {
  const match = text.match(/^some\s+.*\bavg60=([^\s]+)(?:\s|$)/m);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
};

export type DiskBlocks = {
  blocks: number;
  bfree: number;
  bavail: number;
};

export const parseMemoryUsedPercent = (meminfoText: string): number => {
  const fields = new Map<string, number>();
  for (const line of meminfoText.split('\n')) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex <= 0) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    const valuePart = line
      .slice(separatorIndex + 1)
      .trim()
      .split(/\s+/)[0];
    const value = Number(valuePart);
    if (Number.isFinite(value)) {
      fields.set(key, value);
    }
  }
  const total = fields.get('MemTotal');
  const available = fields.get('MemAvailable');
  if (total === undefined || available === undefined) {
    throw new Error('MemTotal and MemAvailable are required');
  }
  if (total <= 0) {
    throw new Error('MemTotal must be positive');
  }
  const used = total - available;
  return Math.round((used / total) * 100);
};

export const parseMemoryAvailableMiB = (meminfoText: string): number => {
  const fields = new Map<string, number>();
  for (const line of meminfoText.split('\n')) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex <= 0) continue;
    const key = line.slice(0, separatorIndex).trim();
    const value = Number(
      line
        .slice(separatorIndex + 1)
        .trim()
        .split(/\s+/)[0],
    );
    if (Number.isFinite(value)) fields.set(key, value);
  }
  const total = fields.get('MemTotal');
  const available = fields.get('MemAvailable');
  if (total === undefined || available === undefined) {
    throw new Error('MemTotal and MemAvailable are required');
  }
  if (total <= 0) {
    throw new Error('MemTotal must be positive');
  }
  return Math.floor(available / 1024);
};

export const parseDiskWaitProcessCount = (statText: string): number => {
  for (const line of statText.split('\n')) {
    if (!line.startsWith('procs_blocked ')) {
      continue;
    }
    const value = Number(line.slice('procs_blocked '.length).trim());
    if (Number.isInteger(value) && value >= 0) {
      return value;
    }
    throw new Error('procs_blocked line contains a non-numeric value');
  }
  throw new Error('procs_blocked line not found');
};

export const parseSwapUsedPercent = (meminfoText: string): number | null => {
  const fields = new Map<string, number>();
  for (const line of meminfoText.split('\n')) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex <= 0) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    const valuePart = line
      .slice(separatorIndex + 1)
      .trim()
      .split(/\s+/)[0];
    const value = Number(valuePart);
    if (key === 'SwapTotal' || key === 'SwapFree') {
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`${key} must be a non-negative number`);
      }
      fields.set(key, value);
    }
  }
  const total = fields.get('SwapTotal');
  const free = fields.get('SwapFree');
  if (total === undefined || free === undefined) {
    throw new Error('SwapTotal and SwapFree are required');
  }
  if (total === 0) {
    return null;
  }
  return Math.round(((total - free) / total) * 100);
};

export const parseCpuSample = (statText: string): CpuSample => {
  for (const line of statText.split('\n')) {
    if (line.startsWith('cpu ')) {
      const values = line
        .trim()
        .split(/\s+/)
        .slice(1)
        .map((value) => Number(value));
      if (values.some((value) => !Number.isFinite(value))) {
        throw new Error('aggregate cpu line contains non-numeric values');
      }
      const idle = values[3] + (values.length > 4 ? values[4] : 0);
      const total = values.reduce((sum, value) => sum + value, 0);
      return { total, idle };
    }
  }
  throw new Error('aggregate cpu line not found');
};

export const cpuUsedPercentFromSamples = (
  first: CpuSample,
  second: CpuSample,
): number => {
  const totalDelta = second.total - first.total;
  const idleDelta = second.idle - first.idle;
  if (totalDelta <= 0) {
    throw new Error('total delta must be positive');
  }
  const busyDelta = totalDelta - idleDelta;
  return Math.round((busyDelta / totalDelta) * 100);
};

export const parseDiskUsedPercent = (
  blocks: number,
  bfree: number,
  bavail: number,
): number => {
  const total = blocks - bfree + bavail;
  if (total <= 0) {
    throw new Error('disk total must be positive');
  }
  const used = blocks - bfree;
  return Math.round((used / total) * 100);
};

export const parseLoadAverages = (loadavgText: string): LoadAverages => {
  const parts = loadavgText.trim().split(/\s+/);
  const oneMinute = Number(parts[0]);
  const fiveMinute = Number(parts[1]);
  const fifteenMinute = Number(parts[2]);
  if (
    !Number.isFinite(oneMinute) ||
    !Number.isFinite(fiveMinute) ||
    !Number.isFinite(fifteenMinute)
  ) {
    throw new Error('loadavg must contain three numeric values');
  }
  return { oneMinute, fiveMinute, fifteenMinute };
};

export const cycleMinutesFromFetchTimestamps = (
  previousFetchedAtIso: string | null,
  currentFetchedAtIso: string | null,
): number | null => {
  if (previousFetchedAtIso === null || currentFetchedAtIso === null) {
    return null;
  }
  const previousMs = new Date(previousFetchedAtIso).getTime();
  const currentMs = new Date(currentFetchedAtIso).getTime();
  if (!Number.isFinite(previousMs) || !Number.isFinite(currentMs)) {
    return null;
  }
  return Math.round((currentMs - previousMs) / 60000);
};

export class ProcHostMetricsRepository {
  constructor(
    private readonly procDirectory: string = DEFAULT_PROC_DIRECTORY,
    private readonly sleep: (milliseconds: number) => Promise<void> = (
      milliseconds,
    ) =>
      new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
      }),
    private readonly readDiskBlocks: (rootPath: string) => DiskBlocks = (
      rootPath,
    ) => {
      const stats = fs.statfsSync(rootPath);
      return {
        blocks: Number(stats.blocks),
        bfree: Number(stats.bfree),
        bavail: Number(stats.bavail),
      };
    },
    private readonly rootPath: string = DEFAULT_ROOT_PATH,
    private readonly runqueueStateFilePath: string = path.join(
      process.env.XDG_RUNTIME_DIR && process.env.XDG_RUNTIME_DIR !== ''
        ? process.env.XDG_RUNTIME_DIR
        : `/run/user/${process.getuid ? process.getuid() : 0}`,
      'cpu-runqueue.state',
    ),
    private readonly readHostnameFn: () => string = os.hostname,
    private readonly workerCgroupCpuStatPath: string = path.join(
      '/sys/fs/cgroup/user.slice',
      `user-${process.getuid ? process.getuid() : 0}.slice`,
      `user@${process.getuid ? process.getuid() : 0}.service`,
      'aiagents.slice/cpu.stat',
    ),
    private readonly readLogicalCpuCountFn: () => number = () =>
      os.cpus().length,
  ) {}

  readMemoryUsedPercent = (): number =>
    parseMemoryUsedPercent(
      fs.readFileSync(path.join(this.procDirectory, 'meminfo'), 'utf8'),
    );

  readMemoryAvailableMiB = (): number =>
    parseMemoryAvailableMiB(
      fs.readFileSync(path.join(this.procDirectory, 'meminfo'), 'utf8'),
    );

  readDiskWaitProcessCount = (): number =>
    parseDiskWaitProcessCount(
      fs.readFileSync(path.join(this.procDirectory, 'stat'), 'utf8'),
    );

  readSwapUsedPercent = (): number | null =>
    parseSwapUsedPercent(
      fs.readFileSync(path.join(this.procDirectory, 'meminfo'), 'utf8'),
    );

  readCpuUsedPercent = async (): Promise<number> => {
    const first = parseCpuSample(
      fs.readFileSync(path.join(this.procDirectory, 'stat'), 'utf8'),
    );
    await this.sleep(CPU_SAMPLE_INTERVAL_MS);
    const second = parseCpuSample(
      fs.readFileSync(path.join(this.procDirectory, 'stat'), 'utf8'),
    );
    return cpuUsedPercentFromSamples(first, second);
  };

  readLoadAverages = (): LoadAverages =>
    parseLoadAverages(
      fs.readFileSync(path.join(this.procDirectory, 'loadavg'), 'utf8'),
    );

  readDiskUsedPercent = (): number => {
    const { blocks, bfree, bavail } = this.readDiskBlocks(this.rootPath);
    return parseDiskUsedPercent(blocks, bfree, bavail);
  };

  readDiskUsedPercentForMountpoint = (mountpoint: string): number => {
    const { blocks, bfree, bavail } = this.readDiskBlocks(mountpoint);
    return parseDiskUsedPercent(blocks, bfree, bavail);
  };

  readCpuRunqueueStateText = (): string | null => {
    try {
      return fs.readFileSync(this.runqueueStateFilePath, 'utf8');
    } catch {
      return null;
    }
  };

  readIoPressureText = (): string | null => {
    try {
      return fs.readFileSync(
        path.join(this.procDirectory, 'pressure', 'io'),
        'utf8',
      );
    } catch {
      return null;
    }
  };

  readHostname = (): string | null => {
    try {
      return this.readHostnameFn();
    } catch {
      return null;
    }
  };

  readWorkerCpuUserUsec = (): number | null => {
    try {
      return parseCgroupUserUsec(
        fs.readFileSync(this.workerCgroupCpuStatPath, 'utf8'),
      );
    } catch (error) {
      if (!(
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      )) {
        console.error(
          `Could not read worker cgroup CPU stat ${this.workerCgroupCpuStatPath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return null;
    }
  };

  readLogicalCpuCount = (): number => this.readLogicalCpuCountFn();
}
