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
): ComposeDashboardMachineStatus =>
  ({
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
  }) as ComposeDashboardMachineStatus;

const remoteMachine = (
  overrides: Partial<ComposeDashboardRemoteMachine> = {},
): ComposeDashboardRemoteMachine =>
  ({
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
  }) as ComposeDashboardRemoteMachine;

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
      '08:38   M  D  S  LA         rn ra io',
      '🔴2603 66 86 90 181 151 144  0 14  9',
      '🔴2610 26 95  - 100  80  74  0  7 12',
    ]);
  });

  it('uses a three-character pp cell for project and total rows', () => {
    const project: ComposeDashboardProject = {
      code: 'example',
      row: projectRow({ pr: 123 }),
      closeEventCounts: { h1: 0, h3: 0, h5: 0 },
    };
    expect(formatProjectHeaderLine()).toContain(' fl  pp ws');
    expect(formatProjectRowLine(project)).toContain(' 123');
    expect(formatProjectTotalLine([project])).toContain(' 123');
  });
});

describe('server row colours and freshness', () => {
  it.each([
    [1785.71, '🟢'],
    [1785.72, '🟡'],
    [3571.42, '🟡'],
    [3571.43, '🔴'],
  ])('colours avgPerCpu %p as %s', (avgPerCpu, dot) => {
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
    expect(redRow).toBe('🔴2603 10 10 10 999 999 999 99 99 99');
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
        runqueue: runqueue as ComposeDashboardMachineStatus['runqueue'],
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
          runqueue: null,
          ioPressureSome60: null,
        }),
      ],
      composedAtMs,
    ).slice(1);
    expect(row).toBe('🔴worker ?  ?  ?   ?   ?   ?  -  -  -');
  });
});

describe('server row labels', () => {
  it.each([
    ['202603.example.com', 'fallback', '2603'],
    ['209901.example.com', 'fallback', '9901'],
    ['not-a-date.example.com', 'fallback-name', 'fall'],
    ['not-a-date.example.com', '', '-'],
    [null, 'fallback-name', 'fall'],
  ])('derives %s as %s', (hostname, fallbackName, expected) => {
    expect(deriveServerRowLabel(hostname, fallbackName)).toBe(expected);
  });
});
