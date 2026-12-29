import {
  ComposeDashboardMachineStatus,
  ComposeDashboardRemoteMachine,
  formatMachineStatusLines,
  formatWorkerCpuCell,
} from './ComposeDashboardUseCase';

const nowMs = Date.UTC(2026, 11, 29, 9, 0);
const base: ComposeDashboardMachineStatus = {
  memPct: 64,
  cpuPct: null,
  diskPct: 88,
  disks: [{ title: 'S', pct: 91 }],
  load: [999, 999, 999],
  cycleMinutes: null,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: null,
  configuredName: '2603',
  capturedAtMs: nowMs,
  runqueue: { epochSeconds: nowMs / 1000 - 1, minPerCpu: 0, avgPerCpu: 14 },
  ioPressureSome60: 99,
  workerCpuPct: 100,
  toolCallCount60m: 120000,
};

const remote = (
  overrides: Partial<ComposeDashboardRemoteMachine>,
): ComposeDashboardRemoteMachine => ({
  name: '2610',
  reachable: false,
  memPct: 55,
  cpuPct: null,
  diskPct: 83,
  load: [680, 742, 660],
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: '2610.example.com',
  capturedAtMs: nowMs - 3 * 60_000,
  runqueue: { epochSeconds: nowMs / 1000 - 1, minPerCpu: 0, avgPerCpu: 53 },
  ioPressureSome60: 30,
  workerCpuPct: 47,
  toolCallCount60m: 10462,
  ...overrides,
});

describe('server row state and width', () => {
  it.each([
    [0, ' 0'],
    [9, ' 9'],
    [10, ' 9'],
    [999, ' 9'],
  ])(
    'caps the runqueue process cell at one digit for %p',
    (value, expected) => {
      const row = formatMachineStatusLines(
        {
          ...base,
          runqueue: {
            epochSeconds: nowMs / 1000 - 1,
            minPerCpu: value,
            avgPerCpu: 14,
          },
        },
        null,
        nowMs,
      )[1];
      expect(row).toContain(expected);
    },
  );

  it('uses the elapsed-minute lead while retaining a recent failed capture', () => {
    const row = formatMachineStatusLines(base, [remote({})], nowMs)[2];
    expect(row).toBe(' 32610 55 83  - 680 742 660 0 53 30 47 10K');
    expect(row).toHaveLength(42);
  });

  it.each([
    [null, '  ?'],
    [0, '  0'],
    [65.4, ' 65'],
    [99.9, ' 99'],
    [120, ' 99'],
  ])('formats worker CPU cells at %p', (value, expected) => {
    expect(formatWorkerCpuCell(value)).toBe(expected);
  });

  it('replaces every remote value with question marks after ten minutes', () => {
    const row = formatMachineStatusLines(
      base,
      [remote({ capturedAtMs: nowMs - 11 * 60_000 })],
      nowMs,
    )[2];
    expect(row).toBe('🔴2610  ?  ?  ?   ?   ?   ? -  -  -  ?   ?');
    expect(row.length).toBeLessThanOrEqual(42);
  });
});
