import fs from 'fs';
import os from 'os';
import path from 'path';
import { writeRemoteMachineStatus } from './remoteMachineStatusWriter';

const metricsOutput = [
  'MemTotal: 1000 kB\nMemAvailable: 750 kB\nSwapTotal: 1000 kB\nSwapFree: 750 kB',
  'cpu  100 0 100 800 0 0 0 0 0 0\ncpu  130 0 130 840 0 0 0 0 0 0',
  '3.5 2.5 1.5 1/100 200',
  '1000 200 200',
  'procs_blocked 7',
  '1798455643 12 0 30.41 1156 3 0 0 24.13 21 1798455622 1 33681776640 1000000 0.40 78',
  'some avg10=41.73 avg60=32.95 avg300=33.76 total=17568765422',
  'user_usec 12345\nlogical_cpus 4',
  '202603.example.com',
].join('\n#TDPM-SEP\n');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const readStatusMachines = (filePath: string): Record<string, unknown>[] => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed.machines)) {
    throw new Error(`invalid remote machine status file: ${filePath}`);
  }
  return parsed.machines.filter(isRecord);
};

describe('remote measurement failure state', () => {
  let dashboardDataDir: string;
  let workerHostsPath: string;

  beforeEach(() => {
    dashboardDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-data-'));
    workerHostsPath = path.join(dashboardDataDir, 'worker-hosts.yml');
    fs.writeFileSync(
      workerHostsPath,
      'hosts:\n  - name: worker-a\n    address: example.com\n    port: 2222\n    user: worker-user\n',
    );
  });

  afterEach(() => {
    fs.rmSync(dashboardDataDir, { recursive: true, force: true });
  });

  it('keeps the hostname, values, and capture time after a failed attempt', async () => {
    const successTime = new Date('2026-12-29T09:00:00.000Z');
    const runner = jest.fn().mockResolvedValue(metricsOutput);
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      runRemoteCommand: runner,
      now: successTime,
    });
    const firstMachine = readStatusMachines(
      path.join(dashboardDataDir, 'remote-machine-status.json'),
    )[0];

    runner.mockRejectedValue(new Error('example timeout'));
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      runRemoteCommand: runner,
      now: new Date('2026-12-29T09:03:00.000Z'),
    });
    const secondMachine = readStatusMachines(
      path.join(dashboardDataDir, 'remote-machine-status.json'),
    )[0];
    expect(secondMachine).toMatchObject({
      name: 'worker-a',
      reachable: false,
      hostname: firstMachine?.hostname,
      memPct: firstMachine?.memPct,
      diskPct: firstMachine?.diskPct,
      load: firstMachine?.load,
      capturedAt: firstMachine?.capturedAt,
    });
  });

  it('leaves the existing output byte-for-byte unchanged when hosts cannot be read', async () => {
    const outputPath = path.join(
      dashboardDataDir,
      'remote-machine-status.json',
    );
    fs.writeFileSync(outputPath, '{"existing":true}\n');
    const before = fs.readFileSync(outputPath);
    const reportError = jest.fn();
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      readFile: () => {
        throw new Error('example hosts unavailable');
      },
      reportError,
    });
    expect(fs.readFileSync(outputPath)).toEqual(before);
    expect(reportError).toHaveBeenCalled();
  });

  it('does not replace a newer entry written by another process during a failing call', async () => {
    const outputPath = path.join(
      dashboardDataDir,
      'remote-machine-status.json',
    );
    const newerSuccessFile = JSON.stringify({
      capturedAt: '2026-12-29T09:05:00.000Z',
      machines: [
        {
          name: 'worker-a',
          reachable: true,
          hostname: '202603.example.com',
          memPct: 20,
          cpuPct: 1,
          diskPct: 2,
          diskWaitProcessCount: 3,
          swapUsedPercent: 4,
          load: [1, 2, 3],
          capturedAt: '2026-12-29T09:05:00.000Z',
        },
      ],
    });
    const runner = jest.fn().mockImplementation(() => {
      fs.writeFileSync(outputPath, newerSuccessFile);
      return Promise.reject(new Error('example timeout'));
    });
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      runRemoteCommand: runner,
      now: new Date('2026-12-29T09:04:00.000Z'),
    });
    const finalMachine = readStatusMachines(outputPath)[0];
    expect(finalMachine).toMatchObject({
      reachable: true,
      capturedAt: '2026-12-29T09:05:00.000Z',
      memPct: 20,
    });
  });
});
