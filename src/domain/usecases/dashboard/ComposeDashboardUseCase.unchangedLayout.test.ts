import {
  ComposeDashboardMachineStatus,
  ComposeDashboardProject,
  formatMachineStatusLines,
  formatProjectHeaderLine,
  formatProjectRowLine,
  formatProjectTotalLine,
} from './ComposeDashboardUseCase';
import { DashboardRow } from './GenerateDashboardRowUseCase';

const composedAtMs = Date.UTC(2026, 11, 29, 9, 0);

const row = (overrides: Partial<DashboardRow>): DashboardRow => ({
  todo: 0,
  qc: 0,
  fail: 0,
  pr: 0,
  ws: 0,
  dep: 0,
  blocker: 0,
  humanPendingRed: 0,
  humanPendingYellow: 0,
  consoleTodoByHumanCount: 0,
  consoleAwaitingOwnerCount: 0,
  ...overrides,
});

const machineStatus: ComposeDashboardMachineStatus = {
  memPct: 10,
  cpuPct: null,
  diskPct: 10,
  disks: [{ title: 'S', pct: 10 }],
  load: [1, 1, 1],
  cycleMinutes: null,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: '202603.example.com',
  capturedAtMs: composedAtMs,
  runqueue: { epochSeconds: composedAtMs / 1000, minPerCpu: 0, avgPerCpu: 1 },
  ioPressureSome60: 1,
};

describe('unchanged dashboard layouts', () => {
  it('keeps project header, row, and total layout', () => {
    const project: ComposeDashboardProject = {
      code: 'example',
      row: row({ pr: 123 }),
      closeEventCounts: { h1: 0, h3: 0, h5: 0 },
    };
    expect(formatProjectHeaderLine()).toBe(
      '  pj td ao fl  pp ws dp 🔴 🟡 1h 3h 5h',
    );
    expect(formatProjectRowLine(project)).toBe(
      '🟢example  0  0  0 123  0  0  0  0  0  0  0',
    );
    expect(formatProjectTotalLine([project])).toBe(
      '      0  0  0 123  0  0  0  0  0  0  0',
    );
  });

  it.each([
    [79, '🟢'],
    [80, '🟡'],
    [90, '🔴'],
  ])('keeps memory status colour at %p percent', (memPct, expected) => {
    expect(
      formatMachineStatusLines(
        { ...machineStatus, memPct },
        null,
        composedAtMs,
      )[1].startsWith(expected),
    ).toBe(true);
  });

  it('keeps capped project values', () => {
    const project: ComposeDashboardProject = {
      code: 'example',
      row: row({ pr: 1000 }),
      closeEventCounts: { h1: 0, h3: 0, h5: 0 },
    };
    expect(formatProjectRowLine(project)).toContain('999');
    expect(formatProjectTotalLine([project])).toContain('999');
  });
});
