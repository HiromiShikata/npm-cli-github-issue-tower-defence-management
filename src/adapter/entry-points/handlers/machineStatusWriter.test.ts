import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProcHostMetricsRepository } from '../../repositories/ProcHostMetricsRepository';
import { MachineStatusFile, writeMachineStatus } from './machineStatusWriter';

const readJson = (filePath: string): unknown =>
  JSON.parse(fs.readFileSync(filePath, 'utf8'));

const buildHostMetricsRepository = (
  procDirectory: string,
): {
  repository: ProcHostMetricsRepository;
} => {
  fs.writeFileSync(
    path.join(procDirectory, 'meminfo'),
    'MemTotal: 1000 kB\nMemAvailable: 450 kB\nSwapTotal: 1000 kB\nSwapFree: 375 kB\n',
  );
  fs.writeFileSync(
    path.join(procDirectory, 'loadavg'),
    '1.50 0.80 0.40 1/100 200\n',
  );
  const statPath = path.join(procDirectory, 'stat');
  fs.writeFileSync(statPath, 'cpu  600 0 0 400 0 0 0 0 0 0\nprocs_blocked 7\n');
  let sampleIndex = 0;
  const sleep = async (): Promise<void> => {
    sampleIndex += 1;
    fs.writeFileSync(
      statPath,
      `cpu  ${600 + sampleIndex * 60} 0 0 ${400 + sampleIndex * 40} 0 0 0 0 0 0\nprocs_blocked 7\n`,
    );
  };
  const readDiskBlocks = (): {
    blocks: number;
    bfree: number;
    bavail: number;
  } => ({ blocks: 1100, bfree: 200, bavail: 100 });
  return {
    repository: new ProcHostMetricsRepository(
      procDirectory,
      sleep,
      readDiskBlocks,
      '/',
      path.join(procDirectory, 'runqueue.state'),
      () => '202601.example',
      path.join(procDirectory, 'cpu.stat'),
      () => 1,
    ),
  };
};

describe('writeMachineStatus', () => {
  let dir: string;
  let procDirectory: string;
  let workerLogDirectory: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-status-'));
    procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-proc-'));
    workerLogDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'machine-worker-logs-'),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(procDirectory, { recursive: true, force: true });
    fs.rmSync(workerLogDirectory, { recursive: true, force: true });
  });

  it('writes machine-status.json with mem, cpu, disk, load and cycle minutes derived from lastFetchedAt', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);
    Object.assign(repository, {
      readHostname: jest.fn(() => '202603.example.com'),
      readCpuRunqueueStateText: jest.fn(
        () =>
          '1798455643 12 0 30.41 1156 3 0 0 24.13 21 1798455622 1 33681776640 1000000 0.40 78',
      ),
      readIoPressureText: jest.fn(
        () => 'some avg10=41.73 avg60=32.95 avg300=33.76 total=17568765422',
      ),
    });
    const cacheDir = path.join(dir, 'allIssues-PVT');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, 'latest.json'),
      JSON.stringify({
        lastFetchedAt: '2026-06-26T12:00:00.000Z',
        lastFullFetchAt: '2026-06-26T11:00:00.000Z',
        project: {},
        issues: [],
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'machine-status.json'),
      JSON.stringify({ lastFetchedAt: '2026-06-26T11:45:00.000Z' }),
    );

    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: cacheDir,
      hostMetricsRepository: repository,
      workerLogDirectory,
      now: new Date('2026-06-26T12:00:00.000Z'),
    });

    const written = readJson(path.join(dir, 'machine-status.json'));
    const expected: MachineStatusFile = {
      memPct: 55,
      memAvailableMiB: 0,
      cpuPct: 60,
      diskPct: 90,
      load: [1.5, 0.8, 0.4],
      cycleMinutes: 15,
      diskWaitProcessCount: 7,
      swapUsedPercent: 63,
      lastFetchedAt: '2026-06-26T12:00:00.000Z',
      capturedAt: '2026-06-26T12:00:00.000Z',
      hostname: '202603.example.com',
      configuredName: null,
      runqueue: { epochSeconds: 1798455643, minPerCpu: 0, avgPerCpu: 30.41 },
      ioPressureSome60: 32.95,
      workerCpuPct: null,
      workerCpuSample: null,
      workerToolCallCount: 0,
    };
    expect(written).toEqual(expected);
  });

  it('writes available memory MiB from the host metrics repository', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);

    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      workerLogDirectory,
      now: new Date('2026-06-26T12:00:00.000Z'),
    });

    expect(readJson(path.join(dir, 'machine-status.json'))).toMatchObject({
      memAvailableMiB: 0,
    });
  });

  it('writes worker CPU and tool call metrics using the supplied log directory', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);
    fs.writeFileSync(
      path.join(workerLogDirectory, 'worker.log'),
      'aw phase log-opened run 202601.example\n' +
        JSON.stringify({
          written_at: '2026-12-30T11:30:00.000Z',
          tool_result: true,
        }) +
        '\n',
    );
    Object.assign(repository, {
      readHostname: jest.fn(() => '202601.example'),
      readWorkerCpuUserUsec: jest
        .fn()
        .mockReturnValueOnce(1000)
        .mockReturnValueOnce(3000),
      readLogicalCpuCount: jest.fn(() => 2),
    });

    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      workerLogDirectory,
      now: new Date('2026-12-30T11:30:00.000Z'),
    });
    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      workerLogDirectory,
      now: new Date('2026-12-30T11:30:10.000Z'),
    });

    expect(readJson(path.join(dir, 'machine-status.json'))).toMatchObject({
      workerCpuPct: 0.01,
      workerToolCallCount: 1,
      workerCpuSample: {
        userUsec: 3000,
        capturedAtMs: Date.parse('2026-12-30T11:30:10.000Z'),
        logicalCpuCount: 2,
      },
    });
  });

  it('writes the configured local host name', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);

    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: null,
      configuredName: 'local.example.test',
      hostMetricsRepository: repository,
      workerLogDirectory,
      now: new Date('2026-06-26T12:00:00.000Z'),
    });

    expect(readJson(path.join(dir, 'machine-status.json'))).toMatchObject({
      configuredName: 'local.example.test',
    });
  });

  it('writes a per-mountpoint disks array when a disks list is configured', async () => {
    fs.writeFileSync(
      path.join(procDirectory, 'meminfo'),
      'MemTotal: 1000 kB\nMemAvailable: 450 kB\nSwapTotal: 1000 kB\nSwapFree: 375 kB\n',
    );
    fs.writeFileSync(
      path.join(procDirectory, 'loadavg'),
      '1.50 0.80 0.40 1/100 200\n',
    );
    const statPath = path.join(procDirectory, 'stat');
    fs.writeFileSync(
      statPath,
      'cpu  600 0 0 400 0 0 0 0 0 0\nprocs_blocked 7\n',
    );
    const sleep = async (): Promise<void> => {
      fs.writeFileSync(
        statPath,
        'cpu  660 0 0 440 0 0 0 0 0 0\nprocs_blocked 7\n',
      );
    };
    const blocksByMountpoint: Record<
      string,
      { blocks: number; bfree: number; bavail: number }
    > = {
      '/': { blocks: 1100, bfree: 200, bavail: 100 },
      '/mountpoint-secondary': { blocks: 1000, bfree: 700, bavail: 700 },
    };
    const repository = new ProcHostMetricsRepository(
      procDirectory,
      sleep,
      (mountpoint) => blocksByMountpoint[mountpoint],
      '/',
      path.join(procDirectory, 'runqueue.state'),
      () => '202601.example',
      path.join(procDirectory, 'cpu.stat'),
      () => 1,
    );

    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: null,
      disks: [
        { title: 'D', mountpoint: '/' },
        { title: 'S', mountpoint: '/mountpoint-secondary' },
      ],
      hostMetricsRepository: repository,
      workerLogDirectory,
      now: new Date('2026-06-26T12:00:00.000Z'),
    });

    const written = readJson(path.join(dir, 'machine-status.json'));
    expect(written).toMatchObject({
      diskPct: 90,
      disks: [
        { title: 'D', pct: 90 },
        { title: 'S', pct: 30 },
      ],
    });
  });

  it('omits the disks array when no disks list is configured', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);
    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      workerLogDirectory,
      now: new Date('2026-06-26T12:00:00.000Z'),
    });
    const written = readJson(path.join(dir, 'machine-status.json'));
    expect(written).toMatchObject({ diskPct: 90 });
    expect(written).not.toHaveProperty('disks');
  });

  it('writes cycleMinutes null when there is no previous machine-status', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);
    const cacheDir = path.join(dir, 'allIssues-PVT');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, 'latest.json'),
      JSON.stringify({
        lastFetchedAt: '2026-06-26T12:00:00.000Z',
        lastFullFetchAt: '2026-06-26T11:00:00.000Z',
        project: {},
        issues: [],
      }),
    );

    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: cacheDir,
      hostMetricsRepository: repository,
      workerLogDirectory,
    });

    const written = readJson(path.join(dir, 'machine-status.json'));
    expect(written).toMatchObject({
      cycleMinutes: null,
      lastFetchedAt: '2026-06-26T12:00:00.000Z',
    });
  });

  it('is a no-op when dashboardDataDir is unset', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);
    await writeMachineStatus({
      dashboardDataDir: null,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      workerLogDirectory,
    });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('reports a corrupt previous worker sample and leaves the worker measurement unavailable', async () => {
    const { repository } = buildHostMetricsRepository(procDirectory);
    const machineStatusPath = path.join(dir, 'machine-status.json');
    fs.writeFileSync(machineStatusPath, '{not-json');
    const reportError = jest.fn<void, [string]>();

    await writeMachineStatus({
      dashboardDataDir: dir,
      allIssuesCacheDir: null,
      hostMetricsRepository: repository,
      workerLogDirectory,
      reportError,
      now: new Date('2026-06-26T12:00:00.000Z'),
    });

    expect(reportError).toHaveBeenCalledWith(
      expect.stringContaining(machineStatusPath),
    );
    expect(readJson(machineStatusPath)).toMatchObject({
      workerCpuPct: null,
      workerCpuSample: null,
    });
  });
});
