import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProcHostMetricsRepository } from '../../repositories/ProcHostMetricsRepository';
import { writeMachineStatus } from './machineStatusWriter';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const readStatus = (dashboardDataDir: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(
    fs.readFileSync(path.join(dashboardDataDir, 'machine-status.json'), 'utf8'),
  );
  if (!isRecord(parsed)) {
    throw new Error('machine status file is not an object');
  }
  return parsed;
};

describe('machine status worker CPU persistence', () => {
  let dashboardDataDir: string;
  let procDirectory: string;
  let workerUsec: number | null;

  beforeEach(() => {
    dashboardDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-data-'));
    procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-proc-'));
    fs.writeFileSync(
      path.join(procDirectory, 'meminfo'),
      'MemTotal: 1000 kB\nMemAvailable: 450 kB\nSwapTotal: 1000 kB\nSwapFree: 375 kB\n',
    );
    fs.writeFileSync(
      path.join(procDirectory, 'loadavg'),
      '1.50 0.80 0.40 1/100 200\n',
    );
    fs.writeFileSync(
      path.join(procDirectory, 'stat'),
      'cpu  600 0 0 400 0 0 0 0 0 0\nprocs_blocked 7\n',
    );
    workerUsec = 1_000_000;
  });

  afterEach(() => {
    fs.rmSync(dashboardDataDir, { recursive: true, force: true });
    fs.rmSync(procDirectory, { recursive: true, force: true });
  });

  const makeRepository = (): ProcHostMetricsRepository => {
    const repository = new ProcHostMetricsRepository(
      procDirectory,
      async () => undefined,
      () => ({ blocks: 1100, bfree: 200, bavail: 100 }),
    );
    Object.assign(repository, {
      readHostname: () => '202603.example.com',
      readCpuRunqueueStateText: () =>
        '1798455643 12 0 30.41 1156 3 0 0 24.13 21 1798455622 1 33681776640 1000000 0.40 78',
      readIoPressureText: () => 'some avg10=1 avg60=2 avg300=3 total=4',
      readCpuUsedPercent: async () => 20,
      readWorkerCpuUserUsec: () => workerUsec,
      readLogicalCpuCount: () => 2,
    });
    return repository;
  };

  it('stores the first sample, then computes wk from that persisted sample', async () => {
    const repository = makeRepository();
    await writeMachineStatus({
      dashboardDataDir,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      now: new Date('2026-12-29T09:00:00.000Z'),
    });
    const first = readStatus(dashboardDataDir);
    expect(first.workerCpuPct).toBeNull();
    expect(first.workerCpuSample).toEqual({
      userUsec: 1_000_000,
      capturedAtMs: Date.parse('2026-12-29T09:00:00.000Z'),
      logicalCpuCount: 2,
    });

    workerUsec = 2_000_000;
    await writeMachineStatus({
      dashboardDataDir,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      now: new Date('2026-12-29T09:00:10.000Z'),
    });
    const second = readStatus(dashboardDataDir);
    expect(second.workerCpuPct).toBe(5);
    expect(second.workerCpuSample).toEqual({
      userUsec: 2_000_000,
      capturedAtMs: Date.parse('2026-12-29T09:00:10.000Z'),
      logicalCpuCount: 2,
    });
  });

  it('writes a null worker percentage when the cgroup is unavailable', async () => {
    workerUsec = null;
    await writeMachineStatus({
      dashboardDataDir,
      allIssuesCacheDir: null,
      hostMetricsRepository: makeRepository(),
      now: new Date('2026-12-29T09:00:00.000Z'),
    });
    expect(readStatus(dashboardDataDir).workerCpuPct).toBeNull();
  });
});
