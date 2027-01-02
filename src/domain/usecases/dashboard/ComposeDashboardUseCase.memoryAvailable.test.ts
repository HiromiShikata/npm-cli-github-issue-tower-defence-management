import {
  formatMachineStatusLines,
  type ComposeDashboardMachineStatus,
} from './ComposeDashboardUseCase';

const capturedAtMs = Date.parse('2026-12-28T08:38:00.000Z');

const machineStatus = (
  overrides: Record<string, unknown> = {},
): ComposeDashboardMachineStatus =>
  ({
    memPct: 88,
    cpuPct: 0,
    diskPct: 0,
    load: [0, 0, 0],
    cycleMinutes: null,
    diskWaitProcessCount: null,
    swapUsedPercent: null,
    capturedAtMs,
    runqueue: {
      epochSeconds: capturedAtMs / 1000 - 1,
      minPerCpu: 0,
      avgPerCpu: 1,
    },
    ioPressureSome60: 1,
    ...overrides,
  }) as ComposeDashboardMachineStatus;

const rowLine = (status: ComposeDashboardMachineStatus): string =>
  formatMachineStatusLines(status, null, capturedAtMs)[1];

describe('formatMachineStatusLines memory available colour', () => {
  it.each([
    { availableMiB: 10240, expected: '🟢' },
    { availableMiB: 10239, expected: '🟡' },
    { availableMiB: 5120, expected: '🟡' },
    { availableMiB: 5119, expected: '🔴' },
  ])(
    'uses $expected when available memory is $availableMiB MiB',
    ({ availableMiB, expected }) => {
      expect(
        rowLine(
          machineStatus({
            memAvailableMiB: availableMiB,
          }),
        ).slice(0, 2),
      ).toBe(expected);
    },
  );

  it('keeps the used memory percentage display unchanged', () => {
    expect(
      rowLine(
        machineStatus({
          memAvailableMiB: 14975,
          memPct: 88,
        }),
      ).slice(2),
    ).toBe('-    88  0  -   0   0   0  0  1  1');
  });

  it.each([
    { name: 'root disk at yellow boundary', diskPct: 80, expected: '🟡' },
    {
      name: 'storage disk at yellow boundary',
      disks: [{ title: 'S', pct: 80 }],
      expected: '🟡',
    },
    { name: 'root disk at red boundary', diskPct: 90, expected: '🔴' },
    {
      name: 'storage disk at red boundary',
      disks: [{ title: 'S', pct: 90 }],
      expected: '🔴',
    },
    {
      name: 'run queue at yellow drain boundary',
      runqueue: {
        epochSeconds: capturedAtMs / 1000 - 1,
        minPerCpu: 0,
        avgPerCpu: 1786,
      },
      expected: '🟡',
    },
    {
      name: 'run queue at red drain boundary',
      runqueue: {
        epochSeconds: capturedAtMs / 1000 - 1,
        minPerCpu: 0,
        avgPerCpu: 3572,
      },
      expected: '🔴',
    },
  ])('$name remains $expected', ({ expected, ...overrides }) => {
    expect(rowLine(machineStatus(overrides)).slice(0, 2)).toBe(expected);
  });

  it.each([
    { memPct: 80, memAvailableMiB: null, expected: '🟡' },
    { memPct: 90, memAvailableMiB: null, expected: '🔴' },
  ])(
    'uses the percentage rule when available memory is absent at $memPct percent',
    ({ memPct, memAvailableMiB, expected }) => {
      expect(
        rowLine(machineStatus({ memPct, memAvailableMiB })).slice(0, 2),
      ).toBe(expected);
    },
  );
});
