import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildComposeDashboardInput,
  readRemoteMachineStatus,
} from './dashboardComposeService';
import { formatMachineStatusLines } from '../../../domain/usecases/dashboard/ComposeDashboardUseCase';

describe('readRemoteMachineStatus', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'remote-machine-dashboard-'),
    );
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it.each([
    { name: 'missing', value: undefined },
    { name: 'non-numeric', value: 'unavailable' },
  ])('normalizes $name memAvailableMiB to null', ({ value }) => {
    fs.writeFileSync(
      path.join(dataDir, 'remote-machine-status.json'),
      JSON.stringify({
        machines: [
          {
            name: 'worker-a',
            reachable: true,
            memPct: 1,
            cpuPct: 2,
            diskPct: 3,
            load: [4, 5, 6],
            memAvailableMiB: value,
          },
        ],
      }),
    );

    expect(readRemoteMachineStatus(dataDir)).toMatchObject([
      { name: 'worker-a', memAvailableMiB: null },
    ]);
  });

  it('returns null for a missing or malformed status file', () => {
    expect(readRemoteMachineStatus(dataDir)).toBeNull();
    fs.writeFileSync(
      path.join(dataDir, 'remote-machine-status.json'),
      JSON.stringify({ machines: {} }),
    );
    expect(readRemoteMachineStatus(dataDir)).toBeNull();
  });

  it('keeps valid entries in order, skips nameless entries, and normalizes fields', () => {
    fs.writeFileSync(
      path.join(dataDir, 'remote-machine-status.json'),
      JSON.stringify({
        capturedAt: '2026-11-25T00:00:00.000Z',
        machines: [
          {
            name: 'worker-a',
            reachable: true,
            memPct: 23,
            cpuPct: 61,
            diskPct: 69,
            diskWaitProcessCount: 7,
            swapUsedPercent: 25,
            load: [33, 78, 75],
          },
          { reachable: true },
          {
            name: 'worker-b',
            reachable: 1,
            memPct: 'bad',
            cpuPct: 0,
            diskPct: null,
            load: [1, 2, 3],
          },
        ],
      }),
    );
    expect(readRemoteMachineStatus(dataDir)).toEqual([
      {
        name: 'worker-a',
        reachable: true,
        memPct: 23,
        memAvailableMiB: null,
        cpuPct: 61,
        diskPct: 69,
        diskWaitProcessCount: 7,
        swapUsedPercent: 25,
        load: [33, 78, 75],
        hostname: null,
        capturedAtMs: null,
        runqueue: null,
        ioPressureSome60: null,
      },
      {
        name: 'worker-b',
        reachable: false,
        memPct: null,
        memAvailableMiB: null,
        cpuPct: 0,
        diskPct: null,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
        load: [1, 2, 3],
        hostname: null,
        capturedAtMs: null,
        runqueue: null,
        ioPressureSome60: null,
      },
    ]);
  });

  it('passes the read remote machines into the dashboard input', () => {
    fs.writeFileSync(
      path.join(dataDir, 'remote-machine-status.json'),
      JSON.stringify({
        machines: [
          {
            name: 'worker-a',
            reachable: true,
            memPct: 1,
            cpuPct: 2,
            diskPct: 3,
            diskWaitProcessCount: 4,
            swapUsedPercent: 5,
            load: [4, 5, 6],
          },
        ],
      }),
    );
    expect(
      buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      }).remoteMachines,
    ).toEqual([
      {
        name: 'worker-a',
        reachable: true,
        memPct: 1,
        memAvailableMiB: null,
        cpuPct: 2,
        diskPct: 3,
        diskWaitProcessCount: 4,
        swapUsedPercent: 5,
        load: [4, 5, 6],
        hostname: null,
        capturedAtMs: null,
        runqueue: null,
        ioPressureSome60: null,
      },
    ]);
  });

  it('reads worker metrics while preserving absent-key semantics', () => {
    fs.writeFileSync(
      path.join(dataDir, 'remote-machine-status.json'),
      JSON.stringify({
        machines: [
          {
            name: 'worker-a',
            reachable: true,
            memPct: 1,
            cpuPct: 2,
            diskPct: 3,
            load: [4, 5, 6],
            workerCpuPct: 1.25,
            workerToolCallCount: 2001,
          },
        ],
      }),
    );

    expect(readRemoteMachineStatus(dataDir)?.[0]).toMatchObject({
      workerCpuPct: 1.25,
      workerToolCallCount: 2001,
    });
    fs.writeFileSync(
      path.join(dataDir, 'remote-machine-status.json'),
      JSON.stringify({
        machines: [{ name: 'worker-a', reachable: true, memPct: 1 }],
      }),
    );
    expect(readRemoteMachineStatus(dataDir)?.[0]).not.toHaveProperty(
      'workerCpuPct',
    );
  });

  it.each([
    { minutes: 3, marker: ' 3', value: '  1', toolCalls: '  2K' },
    { minutes: 11, marker: '🔴', value: '  ?', toolCalls: '  ?' },
  ])(
    'renders remote worker staleness at $minutes minutes',
    ({ minutes, marker, value, toolCalls }) => {
      const capturedAtMs = Date.parse('2026-12-28T08:00:00.000Z');
      const rendered = formatMachineStatusLines(
        {
          memPct: 1,
          cpuPct: 1,
          diskPct: 1,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
          disks: [],
          load: [1, 1, 1],
          cycleMinutes: null,
          hostname: null,
          configuredName: 'main',
          capturedAtMs,
          runqueue: null,
          ioPressureSome60: null,
          workerCpuPct: 1,
          workerToolCallCount: 2001,
        },
        [
          {
            name: 'worker-a',
            reachable: false,
            memPct: 1,
            cpuPct: 1,
            diskPct: 1,
            diskWaitProcessCount: null,
            swapUsedPercent: null,
            load: [1, 1, 1],
            hostname: '202601.example',
            capturedAtMs,
            runqueue: null,
            ioPressureSome60: null,
            workerCpuPct: 1,
            workerToolCallCount: 2001,
          },
        ],
        capturedAtMs + minutes * 60000,
      );

      expect(rendered[2]).toContain(marker);
      expect(rendered[2]).toContain(minutes === 3 ? value : '  ?');
      expect(rendered[2]).toContain(minutes === 3 ? toolCalls : '  ?');
    },
  );
});
