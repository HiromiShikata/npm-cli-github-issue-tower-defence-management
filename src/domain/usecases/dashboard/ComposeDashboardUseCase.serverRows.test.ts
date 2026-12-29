import {
  ComposeDashboardMachineStatus,
  ComposeDashboardProject,
  ComposeDashboardRemoteMachine,
  deriveServerRowLabel,
  formatMachineStatusLines,
  formatProjectHeaderLine,
  formatProjectRowLine,
  formatProjectTotalLine,
} from './ComposeDashboardUseCase';
import { DashboardRow } from './GenerateDashboardRowUseCase';

const composedAtMs = Date.parse('2026-12-28T08:38:00.000Z');

const machineStatus = (
  overrides: Partial<ComposeDashboardMachineStatus> = {},
): ComposeDashboardMachineStatus => ({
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
  runqueue: {
    epochSeconds: Math.floor(composedAtMs / 1000) - 1,
    minPerCpu: 0,
    avgPerCpu: 1,
  },
  ioPressureSome60: 1,
  ...overrides,
});

const remoteMachine = (
  overrides: Partial<ComposeDashboardRemoteMachine> = {},
): ComposeDashboardRemoteMachine => ({
  name: 'worker',
  reachable: true,
  memPct: 10,
  cpuPct: null,
  diskPct: 10,
  load: [1, 1, 1],
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: '202610.example.com',
  capturedAtMs: composedAtMs,
  runqueue: {
    epochSeconds: Math.floor(composedAtMs / 1000) - 1,
    minPerCpu: 0,
    avgPerCpu: 1,
  },
  ioPressureSome60: 1,
  ...overrides,
});

const projectRow = (overrides: Partial<DashboardRow>): DashboardRow => ({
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

describe('server row layout', () => {
  it('renders the approved machine block character for character', () => {
    const lines = formatMachineStatusLines(
      machineStatus({
        memPct: 66,
        diskPct: 86,
        disks: [{ title: 'S', pct: 90 }],
        load: [181.4, 151.2, 144.4],
        runqueue: {
          epochSeconds: Math.floor(composedAtMs / 1000) - 1,
          minPerCpu: 0,
          avgPerCpu: 14.4,
        },
        ioPressureSome60: 9.4,
      }),
      [
        remoteMachine({
          memPct: 26,
          diskPct: 95,
          load: [100.4, 80.4, 74.4],
          runqueue: {
            epochSeconds: Math.floor(composedAtMs / 1000) - 1,
            minPerCpu: 0,
            avgPerCpu: 7.4,
          },
          ioPressureSome60: 12.4,
        }),
      ],
      composedAtMs,
    );

    expect(lines).toEqual([
      '08:38   M  D  S  LA        rn ra io wk  tl',
      '🔴2603 66 86 90 181 151 144 0 14  9  ?   ?',
      '🔴2610 26 95  - 100  80  74 0  7 12  ?   ?',
    ]);
  });

  it('uses a three-character pp cell for project and total rows', () => {
    const project: ComposeDashboardProject = {
      code: 'example',
      row: projectRow({ pr: 123 }),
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

  it('renders the sample project values with a three-digit pp cell in the current project layout', () => {
    const project: ComposeDashboardProject = {
      code: 'um',
      row: projectRow({
        todo: 29,
        qc: 99,
        fail: 12,
        pr: 43,
        ws: 1,
        dep: 53,
        humanPendingRed: 94,
        humanPendingYellow: 89,
      }),
      closeEventCounts: { h1: 9, h3: 9, h5: 9 },
    };

    expect(formatProjectHeaderLine()).toBe(
      '  pj td ao fl  pp ws dp 🔴 🟡 1h 3h 5h',
    );
    expect(formatProjectRowLine(project)).toBe(
      '🟠um 29 99 12  43  1 53 94 89  9  9  9',
    );
    expect(formatProjectTotalLine([project])).toBe(
      '     29 99 12  43  1 53 94 89  9  9  9',
    );
  });

  it('caps pp at 999 in project rows and totals', () => {
    const project: ComposeDashboardProject = {
      code: 'um',
      row: projectRow({ pr: 1000 }),
      closeEventCounts: { h1: 0, h3: 0, h5: 0 },
    };

    expect(formatProjectRowLine(project)).toBe(
      '🟢um  0  0  0 999  0  0  0  0  0  0  0',
    );
    expect(formatProjectTotalLine([project])).toBe(
      '      0  0  0 999  0  0  0  0  0  0  0',
    );
  });
});

describe('server row colours and freshness', () => {
  it.each([
    [4999.9 / 2.8, '🟢'],
    [5000 / 2.8, '🟡'],
    [9999.9 / 2.8, '🟡'],
    [10000 / 2.8, '🔴'],
  ])('colours queue clearance time at %p ms as %s', (avgPerCpu, dot) => {
    const [row] = formatMachineStatusLines(
      machineStatus({
        runqueue: {
          epochSeconds: composedAtMs / 1000,
          minPerCpu: 0,
          avgPerCpu,
        },
      }),
      null,
      composedAtMs,
    ).slice(1);
    expect(row.startsWith(dot)).toBe(true);
  });

  it.each([
    ['memPct', 79, '🟢'],
    ['memPct', 80, '🟡'],
    ['memPct', 89, '🟡'],
    ['memPct', 90, '🔴'],
    ['diskPct', 79, '🟢'],
    ['diskPct', 80, '🟡'],
    ['diskPct', 89, '🟡'],
    ['diskPct', 90, '🔴'],
    ['disk', 79, '🟢'],
    ['disk', 80, '🟡'],
    ['disk', 89, '🟡'],
    ['disk', 90, '🔴'],
  ])('colours %s=%p as %s', (field, value, dot) => {
    const status =
      field === 'disk'
        ? machineStatus({ disks: [{ title: 'S', pct: value }] })
        : machineStatus({ [field]: value });
    const [row] = formatMachineStatusLines(status, null, composedAtMs).slice(1);
    expect(row.startsWith(dot)).toBe(true);
  });

  it.each([
    ['memPct', 79, '🟢2603 79 10 10   1   1   1 0  1  1  ?   ?'],
    ['memPct', 80, '🟡2603 80 10 10   1   1   1 0  1  1  ?   ?'],
    ['memPct', 89, '🟡2603 89 10 10   1   1   1 0  1  1  ?   ?'],
    ['memPct', 90, '🔴2603 90 10 10   1   1   1 0  1  1  ?   ?'],
    ['diskPct', 79, '🟢2603 10 79 10   1   1   1 0  1  1  ?   ?'],
    ['diskPct', 80, '🟡2603 10 80 10   1   1   1 0  1  1  ?   ?'],
    ['diskPct', 89, '🟡2603 10 89 10   1   1   1 0  1  1  ?   ?'],
    ['diskPct', 90, '🔴2603 10 90 10   1   1   1 0  1  1  ?   ?'],
    ['disk', 79, '🟢2603 10 10 79   1   1   1 0  1  1  ?   ?'],
    ['disk', 80, '🟡2603 10 10 80   1   1   1 0  1  1  ?   ?'],
    ['disk', 89, '🟡2603 10 10 89   1   1   1 0  1  1  ?   ?'],
    ['disk', 90, '🔴2603 10 10 90   1   1   1 0  1  1  ?   ?'],
  ])('renders exact %s=%p boundary row', (field, value, expected) => {
    const status =
      field === 'disk'
        ? machineStatus({ disks: [{ title: 'S', pct: value }] })
        : machineStatus({ [field]: value });
    expect(formatMachineStatusLines(status, null, composedAtMs)[1]).toBe(
      expected,
    );
  });

  it('caps display values without capping colour inputs and never colours rn or io', () => {
    const [redRow] = formatMachineStatusLines(
      machineStatus({
        runqueue: {
          epochSeconds: composedAtMs / 1000,
          minPerCpu: 3600,
          avgPerCpu: 3600,
        },
        load: [1234, 1234, 1234],
        ioPressureSome60: 1234,
      }),
      null,
      composedAtMs,
    ).slice(1);
    expect(redRow).toBe('🔴2603 10 10 10 999 999 999 9 99 99  ?   ?');
  });

  it('rounds LA half to even and never colours a high LA', () => {
    expect(
      formatMachineStatusLines(
        machineStatus({ load: [4.5, 5.5, 6.5] }),
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2603 10 10 10   4   6   6 0  1  1  ?   ?');
    expect(
      formatMachineStatusLines(
        machineStatus({
          load: [999, 999, 999],
          runqueue: {
            epochSeconds: composedAtMs / 1000,
            minPerCpu: 0,
            avgPerCpu: 0,
          },
          ioPressureSome60: 0,
        }),
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2603 10 10 10 999 999 999 0  0  0  ?   ?');
  });

  it('keeps high rn and io green and colours only an uncapped high average queue', () => {
    expect(
      formatMachineStatusLines(
        machineStatus({
          runqueue: {
            epochSeconds: composedAtMs / 1000,
            minPerCpu: 99,
            avgPerCpu: 1,
          },
          ioPressureSome60: 99,
        }),
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2603 10 10 10   1   1   1 9  1 99  ?   ?');
    expect(
      formatMachineStatusLines(
        machineStatus({
          runqueue: {
            epochSeconds: composedAtMs / 1000,
            minPerCpu: 0,
            avgPerCpu: 2000,
          },
        }),
        null,
        composedAtMs,
      )[1],
    ).toBe('🟡2603 10 10 10   1   1   1 0 99  1  ?   ?');
  });

  it.each([
    ['missing', null, '-'],
    ['malformed', null, '-'],
    [
      'stale',
      {
        epochSeconds: (composedAtMs - 5001) / 1000,
        minPerCpu: 0,
        avgPerCpu: 3600,
      },
      '-',
    ],
    [
      'exactly fresh',
      {
        epochSeconds: (composedAtMs - 5000) / 1000,
        minPerCpu: 0,
        avgPerCpu: 1,
      },
      ' 0  1',
    ],
    [
      'clock skew',
      {
        epochSeconds: (composedAtMs + 5000) / 1000,
        minPerCpu: 0,
        avgPerCpu: 1,
      },
      ' 0  1',
    ],
  ])('renders %s runqueue state correctly', (_name, runqueue, expected) => {
    const [row] = formatMachineStatusLines(
      machineStatus({
        runqueue,
      }),
      null,
      composedAtMs,
    ).slice(1);
    expect(row).toContain(expected);
    if (_name === 'stale') expect(row.startsWith('🟢')).toBe(true);
  });

  it('renders unreachable remote values as a red row of placeholders', () => {
    const [row] = formatMachineStatusLines(
      machineStatus(),
      [
        remoteMachine({
          reachable: false,
          hostname: null,
          capturedAtMs: composedAtMs - 11 * 60_000,
          runqueue: null,
          ioPressureSome60: null,
        }),
      ],
      composedAtMs,
    ).slice(2);
    expect(row).toBe('🔴work  ?  ?  ?   ?   ?   ? -  -  -  ?   ?');
  });

  it('renders missing io pressure as a dash for reachable and absent status', () => {
    expect(
      formatMachineStatusLines(
        machineStatus({ ioPressureSome60: null }),
        null,
        composedAtMs,
      ),
    ).toEqual([
      '08:38   M  D  S  LA        rn ra io wk  tl',
      '🟢2603 10 10 10   1   1   1 0  1  -  ?   ?',
    ]);
    expect(formatMachineStatusLines(null, null, composedAtMs)).toEqual([
      '08:38   M  D  S  LA        rn ra io wk  tl',
      '🔴-     ?  ?  ?   ?   ?   ? -  -  -  ?   ?',
    ]);
  });
});

describe('server row labels', () => {
  it.each([
    ['202603.example.com', 'fallback', '2603'],
    ['209901.example.com', 'fallback', '9901'],
    ['not-a-date.example.com', 'fallback-name', 'fall'],
    ['not-a-date.example.com', '', '-'],
    [null, 'fallback-name', 'fall'],
  ])(
    'derives %s with configured name %s',
    (hostname, configuredName, expected) => {
      expect(deriveServerRowLabel(hostname, configuredName)).toBe(expected);
    },
  );

  it.each([
    [
      'devbox01.internal',
      'local.example.test',
      '🟢loca 10 10 10   1   1   1 0  1  1  ?   ?',
    ],
    [
      '202603.example.com',
      'configured.example.test',
      '🟢2603 10 10 10   1   1   1 0  1  1  ?   ?',
    ],
    ['devbox01.internal', '', '🟢-    10 10 10   1   1   1 0  1  1  ?   ?'],
  ])(
    'formats the first machine row for hostname %s and configured name %s',
    (hostname, configuredName, expected) => {
      expect(
        formatMachineStatusLines(
          machineStatus({ hostname, configuredName }),
          null,
          composedAtMs,
        ),
      ).toEqual(['08:38   M  D  S  LA        rn ra io wk  tl', expected]);
    },
  );
});
