import {
  ComposeDashboardMachineStatus,
  ComposeDashboardRemoteMachine,
  formatMachineStatusLines,
  formatProjectRowLine,
} from './ComposeDashboardUseCase';

const composedAtMs = Date.UTC(2026, 11, 29, 9, 0);

const mainMachine: ComposeDashboardMachineStatus = {
  memPct: 64,
  cpuPct: null,
  diskPct: 88,
  disks: [{ title: 'S', pct: 91 }],
  load: [199, 191, 205],
  cycleMinutes: null,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: null,
  configuredName: '2603',
  capturedAtMs: composedAtMs,
  runqueue: {
    epochSeconds: composedAtMs / 1000 - 1,
    minPerCpu: 0,
    avgPerCpu: 14,
  },
  ioPressureSome60: 43,
  workerCpuPct: 65,
  toolCallCount60m: 5062,
};

const remoteMachine: ComposeDashboardRemoteMachine = {
  name: '2610',
  reachable: true,
  memPct: 55,
  cpuPct: null,
  diskPct: 83,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  load: [680, 742, 660],
  hostname: null,
  capturedAtMs: composedAtMs,
  runqueue: {
    epochSeconds: composedAtMs / 1000 - 1,
    minPerCpu: 0,
    avgPerCpu: 53,
  },
  ioPressureSome60: 30,
  workerCpuPct: 47,
  toolCallCount60m: 10462,
};

describe('dashboard sample layout', () => {
  it('renders the approved server sample character for character', () => {
    expect(
      formatMachineStatusLines(mainMachine, [remoteMachine], composedAtMs),
    ).toEqual([
      '09:00   M  D  S  LA        rn ra io wk  tl',
      '🔴2603 64 88 91 199 191 205 0 14 43 65  5K',
      '🟡2610 55 83  - 680 742 660 0 53 30 47 10K',
    ]);
  });

  it('keeps project rows within the narrow layout after ten minutes', () => {
    const project = {
      code: 'example',
      row: {
        todo: 999,
        qc: 999,
        fail: 999,
        pr: 999,
        ws: 999,
        dep: 999,
        blocker: 999,
        humanPendingRed: 999,
        humanPendingYellow: 999,
        consoleTodoByHumanCount: 999,
        consoleAwaitingOwnerCount: 999,
      },
      closeEventCounts: { h1: 999, h3: 999, h5: 999 },
    };
    expect(
      Array.from(formatProjectRowLine(project)).length,
    ).toBeLessThanOrEqual(42);
  });
});
