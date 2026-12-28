import type { WorkerHostCredentialRejection } from '../workerHostCredentialRejection';
import {
  ComposeDashboardInput,
  ComposeDashboardMachineStatus,
  ComposeDashboardProject,
  ComposeDashboardUseCase,
  PROJECT_ROW_WIDTH_BUDGET,
  SEVEN_DAY_UTILIZATION_COLUMN_START,
  STATUS_DOT_DISPLAY_WIDTH,
  TOKEN_SESSION_COLUMN_START,
  TOKEN_UTILIZATION_WIDTH,
  dashboardComposeInputHasProjectData,
  formatElapsedMinutes,
  formatMachineStatusLines as formatRawMachineStatusLines,
  formatProjectHeaderLine,
  formatProjectRowLine,
  formatProjectTotalLine,
  formatResetCountdown,
  formatSevenDayWindowAggregateLine,
  formatTokenRowLine,
  formatTokenSectionHeaderLine,
  formatTokenSessionTotalLine,
  roundHalfToEven,
} from './ComposeDashboardUseCase';
import { DashboardRow } from './GenerateDashboardRowUseCase';
import { TokenStatus, TokenStatusColor } from './GenerateTokenStatusUseCase';

const codePointLength = (value: string): number => [...value].length;

const composedAtMs = Date.parse('2026-11-29T13:17:00Z');

const useComposedAtClock = (): void => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(composedAtMs);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
};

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

const noCloseEvents = { h1: 0, h3: 0, h5: 0 };

const tokenStatus = (overrides: Partial<TokenStatus>): TokenStatus => ({
  name: 'token',
  fiveHourUtilizationPercent: 0,
  fiveHourResetSeconds: 0,
  sevenDayUtilizationPercent: 0,
  sevenDayResetSeconds: 0,
  color: 'G',
  prep: 0,
  hum: 0,
  claudeSubagentCount: 0,
  codexSubagentCount: 0,
  ...overrides,
});

describe('roundHalfToEven', () => {
  it('rounds halves to the nearest even integer like Python round()', () => {
    expect(roundHalfToEven(0.5)).toBe(0);
    expect(roundHalfToEven(1.5)).toBe(2);
    expect(roundHalfToEven(2.5)).toBe(2);
    expect(roundHalfToEven(3.5)).toBe(4);
    expect(roundHalfToEven(16.0)).toBe(16);
    expect(roundHalfToEven(0.49)).toBe(0);
    expect(roundHalfToEven(0.51)).toBe(1);
  });
});

describe('formatResetCountdown', () => {
  it('renders d/h/m with zero-padded hours and minutes', () => {
    expect(formatResetCountdown(0)).toBe('0d00h00');
    expect(formatResetCountdown(3600)).toBe('0d01h00');
    expect(formatResetCountdown(7200)).toBe('0d02h00');
    expect(formatResetCountdown(86400 * 5)).toBe('5d00h00');
    expect(formatResetCountdown(86400 + 3600 + 60)).toBe('1d01h01');
  });

  it('renders zero for a negative remaining countdown', () => {
    expect(formatResetCountdown(-10)).toBe('0d00h00');
  });
});

describe('formatElapsedMinutes', () => {
  it.each([
    [0, '0m'],
    [30000, '0m'],
    [60000, '1m'],
    [5 * 60 * 1000, '5m'],
    [59 * 60 * 1000 + 59000, '59m'],
    [60 * 60 * 1000, '1h'],
    [3 * 60 * 60 * 1000, '3h'],
    [23 * 60 * 60 * 1000 + 59 * 60 * 1000 + 59000, '23h'],
    [24 * 60 * 60 * 1000, '1d'],
    [2 * 24 * 60 * 60 * 1000, '2d'],
  ])('formats %d ms as %s', (ms, expected) => {
    expect(formatElapsedMinutes(ms)).toBe(expected);
  });
});

describe('formatMachineStatusLines', () => {
  const status = (overrides: Record<string, unknown> = {}) =>
    ({
      memPct: 0,
      cpuPct: 0,
      diskPct: 0,
      load: [0, 0, 0],
      cycleMinutes: null,
      diskWaitProcessCount: null,
      swapUsedPercent: null,
      hostname: '202611.example.com',
      capturedAtMs: composedAtMs,
      runqueue: {
        epochSeconds: composedAtMs / 1000 - 1,
        minPerCpu: 0,
        avgPerCpu: 1,
      },
      ioPressureSome60: 1,
      ...overrides,
    }) as ComposeDashboardMachineStatus;

  const formatMachineStatusLines = (
    machineStatus: ComposeDashboardMachineStatus | null,
    remoteMachines: null,
    composedAtMs: number,
  ) =>
    formatRawMachineStatusLines(
      machineStatus === null ? null : status(machineStatus),
      remoteMachines,
      composedAtMs,
    );

  it('renders the host metrics as a single line from a machine status', () => {
    expect(
      formatMachineStatusLines(
        status({
          memPct: 55,
          cpuPct: 62,
          diskPct: 93,
          load: [16, 23, 40],
          cycleMinutes: 13,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        }),
        null,
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🔴2611 55 93  - 16 23 40  0  1  1',
    ]);
  });

  it('rounds loads with half-to-even and renders integers', () => {
    expect(
      formatMachineStatusLines(
        status({
          memPct: 62,
          cpuPct: 31,
          diskPct: 7,
          load: [1.2, 0.98, 0.75],
          cycleMinutes: 14,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        }),
        null,
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🟢2611 62  7  -  1  1  1  0  1  1',
    ]);
  });

  it('falls back to placeholders when the machine status is absent', () => {
    expect(formatMachineStatusLines(null, null, composedAtMs)).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🔴-     ?  ?  ?   ?   ?   ?  -  -  -',
    ]);
  });

  it('renders cy- when cycle minutes is null', () => {
    expect(
      formatMachineStatusLines(
        status({
          memPct: 1,
          cpuPct: 2,
          diskPct: 3,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        }),
        null,
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🟢2611  1  3  -  0  0  0  0  1  1',
    ]);
  });

  it('renders D?% when only the disk percent is unavailable', () => {
    expect(
      formatMachineStatusLines(
        {
          memPct: 55,
          cpuPct: 62,
          diskPct: null,
          load: [16, 23, 40],
          cycleMinutes: 13,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🔴2611 55  ?  - 16 23 40  0  1  1',
    ]);
  });

  it('renders configured partitions inline with metrics when they fit on one line', () => {
    expect(
      formatMachineStatusLines(
        {
          memPct: 55,
          cpuPct: 62,
          diskPct: 89,
          disks: [
            { title: 'D', pct: 89 },
            { title: 'S', pct: 41 },
          ],
          load: [16, 23, 40],
          cycleMinutes: 13,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🔴2611 55 89 41 16 23 40  0  1  1',
    ]);
  });

  it('keeps the machine table within the width budget with configured partitions', () => {
    const lines = formatMachineStatusLines(
      {
        memPct: 55,
        cpuPct: 62,
        diskPct: 89,
        disks: [
          { title: 'D', pct: 100 },
          { title: 'S', pct: 100 },
          { title: 'A', pct: 100 },
          { title: 'B', pct: 100 },
          { title: 'C', pct: 100 },
          { title: 'E', pct: 100 },
          { title: 'F', pct: 100 },
        ],
        load: [16, 23, 40],
        cycleMinutes: 13,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
      },
      null,
      composedAtMs,
    );
    expect(lines[0]).toBe('13:17   M  D  S  LA         rn ra io');
    expect(lines.length).toBe(2);
    for (const line of lines.slice(1)) {
      expect(codePointLength(line)).toBeLessThanOrEqual(
        PROJECT_ROW_WIDTH_BUDGET,
      );
    }
  });

  it('renders the single disk percent when no disks list is present', () => {
    expect(
      formatMachineStatusLines(
        {
          memPct: 55,
          cpuPct: 62,
          diskPct: 89,
          load: [16, 23, 40],
          cycleMinutes: 13,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🔴2611 55 89  - 16 23 40  0  1  1',
    ]);
  });

  it('prefixes memory with yellow dot at 80% and red dot at 90%', () => {
    expect(
      formatMachineStatusLines(
        {
          memPct: 79,
          cpuPct: 0,
          diskPct: 0,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2611 79  0  -  0  0  0  0  1  1');
    expect(
      formatMachineStatusLines(
        {
          memPct: 80,
          cpuPct: 0,
          diskPct: 0,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🟡2611 80  0  -  0  0  0  0  1  1');
    expect(
      formatMachineStatusLines(
        {
          memPct: 90,
          cpuPct: 0,
          diskPct: 0,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🔴2611 90  0  -  0  0  0  0  1  1');
  });

  it('prefixes cpu with yellow dot at 80% and red dot at 90%', () => {
    expect(
      formatMachineStatusLines(
        {
          memPct: 0,
          cpuPct: 79,
          diskPct: 0,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2611  0 79  -  0  0  0  0  1  1');
    expect(
      formatMachineStatusLines(
        {
          memPct: 0,
          cpuPct: 80,
          diskPct: 0,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2611  0  0  -  0  0  0  0  1  1');
    expect(
      formatMachineStatusLines(
        {
          memPct: 0,
          cpuPct: 90,
          diskPct: 0,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2611  0  0  -  0  0  0  0  1  1');
  });

  it('prefixes disk with yellow dot at 80% and red dot at 90%', () => {
    expect(
      formatMachineStatusLines(
        {
          memPct: 0,
          cpuPct: 0,
          diskPct: 79,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🟢2611  0 79  -  0  0  0  0  1  1');
    expect(
      formatMachineStatusLines(
        {
          memPct: 0,
          cpuPct: 0,
          diskPct: 80,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🟡2611  0 80  -  0  0  0  0  1  1');
    expect(
      formatMachineStatusLines(
        {
          memPct: 0,
          cpuPct: 0,
          diskPct: 90,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      )[1],
    ).toBe('🔴2611  0 90  -  0  0  0  0  1  1');
  });

  it('prefixes load line with yellow dot at 1-min load 5 and red dot at 10', () => {
    const below = formatMachineStatusLines(
      {
        memPct: 0,
        cpuPct: 0,
        diskPct: 0,
        load: [4.9, 0, 0],
        cycleMinutes: null,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
      },
      null,
      composedAtMs,
    );
    expect(below[1]).toBe('🟢2611  0  0  -  5  0  0  0  1  1');

    const warning = formatMachineStatusLines(
      {
        memPct: 0,
        cpuPct: 0,
        diskPct: 0,
        load: [5, 0, 0],
        cycleMinutes: null,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
      },
      null,
      composedAtMs,
    );
    expect(warning[1]).toBe('🟢2611  0  0  -  5  0  0  0  1  1');

    const danger = formatMachineStatusLines(
      {
        memPct: 0,
        cpuPct: 0,
        diskPct: 0,
        load: [10, 0, 0],
        cycleMinutes: null,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
      },
      null,
      composedAtMs,
    );
    expect(danger[1]).toBe('🟢2611  0  0  - 10  0  0  0  1  1');
  });

  it('renders worst-case host metrics as a single line', () => {
    const lines = formatMachineStatusLines(
      {
        memPct: 100,
        cpuPct: 100,
        diskPct: 100,
        load: [108.5, 120.25, 95.1],
        cycleMinutes: 999,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
      },
      null,
      composedAtMs,
    );
    expect(lines).toEqual([
      '13:17   M  D  S  LA         rn ra io',
      '🔴2611 99 99  - 999 999 999 99 99 99',
    ]);
    expect(codePointLength(lines[1])).toBeLessThanOrEqual(
      PROJECT_ROW_WIDTH_BUDGET,
    );
  });
});

describe('formatProjectHeaderLine', () => {
  it('renders the project grid header with story color signal and close count columns', () => {
    expect(formatProjectHeaderLine()).toBe(
      '  pjtd ao fl  pp ws dp 🔴 🟡 1h 3h 5h',
    );
  });

  it('fits within the code point width budget', () => {
    expect(codePointLength(formatProjectHeaderLine())).toBeLessThanOrEqual(
      PROJECT_ROW_WIDTH_BUDGET,
    );
  });
  it('renders the same 11 value columns in the header, project rows, and totals, with no blue column', () => {
    const noCloseEvents = { h1: 0, h3: 0, h5: 0 };
    const row = formatProjectRowLine({
      code: 'ac',
      row: projectRow({ todo: 1 }),
      closeEventCounts: noCloseEvents,
    });
    const total = formatProjectTotalLine([
      {
        code: 'ac',
        row: projectRow({ todo: 1 }),
        closeEventCounts: noCloseEvents,
      },
    ]);
    const header = formatProjectHeaderLine();
    expect(header.split(/\s+/).filter((t) => t !== '')).toHaveLength(11);
    expect(row.split(/\s+/).filter((t) => t !== '')).toHaveLength(12);
    expect(total.split(/\s+/).filter((t) => t !== '')).toHaveLength(11);
    expect(header).not.toContain('🔵');
    expect(row).not.toContain('🔵');
  });
});

describe('formatProjectRowLine', () => {
  it('renders a present row with its severity dot, counts, story color columns, and close count columns', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ todo: 1, qc: 2, ws: 4, dep: 1 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toBe('🟢ac 1  2  0   0  4  1  0  0  0  0  0');
  });

  it('renders non-zero story color counts in the color columns', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ humanPendingRed: 8, humanPendingYellow: 3 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toBe('🟢ac 0  0  0   0  0  0  8  3  0  0  0');
  });

  it('caps a story color count above 99 at 99', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ humanPendingRed: 100 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain(' 99');
  });

  it('renders placeholder cells with a blank dot for an absent project file but shows actual close counts', () => {
    expect(
      formatProjectRowLine({
        code: 'in',
        row: null,
        closeEventCounts: noCloseEvents,
      }),
    ).toBe('  in-- -- --  -- -- -- -- --  0  0  0');
  });

  it('caps a count above 99 at 99', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ todo: 1500 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toBe('🟢ac99  0  0   0  0  0  0  0  0  0  0');
  });

  it('renders close event counts in the h1, h3, h5 columns', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: null,
        closeEventCounts: { h1: 5, h3: 8, h5: 12 },
      }),
    ).toBe('  ac-- -- --  -- -- -- -- --  5  8 12');
  });

  it('caps close event counts above 99 at 99', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: null,
        closeEventCounts: { h1: 100, h3: 100, h5: 100 },
      }),
    ).toBe('  ac-- -- --  -- -- -- -- -- 99 99 99');
  });

  it('applies the four level severity dot rules in descending order', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ blocker: 2 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain('🔴');
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ blocker: 1 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain('🟣');
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ qc: 15 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain('🟠');
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ fail: 5 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain('🟠');
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ qc: 10 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain('🟡');
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ fail: 3 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain('🟡');
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ qc: 9, fail: 2 }),
        closeEventCounts: noCloseEvents,
      }),
    ).toContain('🟢');
  });

  it('keeps present and absent rows within the code point width budget at maximum values', () => {
    const present = formatProjectRowLine({
      code: 'gl',
      row: projectRow({
        todo: 999,
        qc: 999,
        fail: 999,
        pr: 999,
        ws: 999,
        dep: 999,
        humanPendingRed: 99,
        humanPendingYellow: 99,
      }),
      closeEventCounts: { h1: 99, h3: 99, h5: 99 },
    });
    const absent = formatProjectRowLine({
      code: 'in',
      row: null,
      closeEventCounts: { h1: 99, h3: 99, h5: 99 },
    });
    expect(codePointLength(present)).toBeLessThanOrEqual(
      PROJECT_ROW_WIDTH_BUDGET,
    );
    expect(codePointLength(absent)).toBeLessThanOrEqual(
      PROJECT_ROW_WIDTH_BUDGET,
    );
  });

  it('appends elapsed minutes when rowCapturedAt and nowMs are provided', () => {
    const capturedAt = '2026-06-26T12:00:00.000Z';
    const nowMs = new Date('2026-06-26T12:05:30.000Z').getTime();
    expect(
      formatProjectRowLine(
        {
          code: 'ac',
          row: projectRow({}),
          closeEventCounts: noCloseEvents,
          rowCapturedAt: capturedAt,
        },
        nowMs,
      ),
    ).toMatch(/ 5m$/);
  });

  it('shows the age without a ~ prefix for a stale row', () => {
    const capturedAt = '2026-06-26T12:00:00.000Z';
    const nowMs = new Date('2026-06-26T12:05:30.000Z').getTime();
    expect(
      formatProjectRowLine(
        {
          code: 'ac',
          row: projectRow({}),
          closeEventCounts: noCloseEvents,
          rowCapturedAt: capturedAt,
        },
        nowMs,
      ),
    ).toMatch(/ 5m$/);
    expect(
      formatProjectRowLine(
        {
          code: 'ac',
          row: projectRow({}),
          closeEventCounts: noCloseEvents,
          rowCapturedAt: capturedAt,
        },
        nowMs,
      ),
    ).not.toContain('~');
  });

  it('omits elapsed time when rowCapturedAt is null', () => {
    const nowMs = new Date('2026-06-26T12:05:30.000Z').getTime();
    expect(
      formatProjectRowLine(
        {
          code: 'ac',
          row: projectRow({}),
          closeEventCounts: noCloseEvents,
          rowCapturedAt: null,
        },
        nowMs,
      ),
    ).toBe('🟢ac 0  0  0   0  0  0  0  0  0  0  0');
  });

  it('omits elapsed time when nowMs is not provided', () => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({}),
        closeEventCounts: noCloseEvents,
        rowCapturedAt: '2026-06-26T12:00:00.000Z',
      }),
    ).toBe('🟢ac 0  0  0   0  0  0  0  0  0  0  0');
  });
});

describe('formatProjectTotalLine', () => {
  it('sums project column values across all projects with valid rows', () => {
    expect(
      formatProjectTotalLine([
        {
          code: 'ac',
          row: projectRow({ todo: 1, qc: 2, ws: 4, dep: 1 }),
          closeEventCounts: noCloseEvents,
        },
        {
          code: 'gl',
          row: projectRow({ qc: 16, fail: 6, pr: 1 }),
          closeEventCounts: noCloseEvents,
        },
      ]),
    ).toBe('     1 18  6   1  4  1  0  0  0  0  0');
  });

  it('excludes null rows from project column totals but includes their close counts', () => {
    expect(
      formatProjectTotalLine([
        {
          code: 'ac',
          row: projectRow({ todo: 5 }),
          closeEventCounts: { h1: 2, h3: 0, h5: 0 },
        },
        {
          code: 'in',
          row: null,
          closeEventCounts: { h1: 3, h3: 0, h5: 0 },
        },
      ]),
    ).toBe('     5  0  0   0  0  0  0  0  5  0  0');
  });

  it('caps totals above 99 at 99', () => {
    const result = formatProjectTotalLine([
      {
        code: 'ac',
        row: projectRow({ todo: 60 }),
        closeEventCounts: noCloseEvents,
      },
      {
        code: 'gl',
        row: projectRow({ todo: 60 }),
        closeEventCounts: noCloseEvents,
      },
    ]);
    expect(result).toContain(' 99');
  });

  it('fits within the code point width budget at maximum values', () => {
    const result = formatProjectTotalLine([
      {
        code: 'ac',
        row: projectRow({
          todo: 999,
          qc: 999,
          fail: 999,
          pr: 999,
          ws: 999,
          dep: 999,
          humanPendingRed: 99,
          humanPendingYellow: 99,
        }),
        closeEventCounts: { h1: 99, h3: 99, h5: 99 },
      },
    ]);
    expect(codePointLength(result)).toBeLessThanOrEqual(
      PROJECT_ROW_WIDTH_BUDGET,
    );
  });

  it('aligns columns with the header and project rows', () => {
    const total = formatProjectTotalLine([
      {
        code: 'ac',
        row: projectRow({ todo: 1 }),
        closeEventCounts: noCloseEvents,
      },
    ]);
    const header = formatProjectHeaderLine();
    expect(total.length).toBe(header.replace(/🔴|🟡/g, '  ').length);
  });
});

describe('token column constants', () => {
  it('places the seven day utilization column at 5 and the session total column at 16', () => {
    expect(SEVEN_DAY_UTILIZATION_COLUMN_START).toBe(5);
    expect(TOKEN_SESSION_COLUMN_START).toBe(16);
  });
});

describe('formatTokenRowLine', () => {
  const cases: {
    name: string;
    token: Partial<TokenStatus>;
    expected: string;
  }[] = [
    {
      name: 'renders dot, two name chars, seven day utilization, seven day reset, prep and hum with single-space separators',
      token: {
        name: 'alice',
        sevenDayUtilizationPercent: 12,
        sevenDayResetSeconds: 86400 * 5,
        color: 'G',
        prep: 2,
        hum: 1,
      },
      expected: '🟢ce 12 5d00h00   2 1   0   0',
    },
    {
      name: 'uses the last two characters of the name and caps utilization at 99',
      token: {
        name: 'bob',
        sevenDayUtilizationPercent: 100,
        sevenDayResetSeconds: 7200,
        color: 'K',
        prep: 0,
        hum: 0,
      },
      expected: '⚪ob 99 0d02h00   0 0   0   0',
    },
    {
      name: 'renders question marks for utilization and reset when window data is unavailable',
      token: {
        name: 'carolxx',
        sevenDayUtilizationPercent: null,
        sevenDayResetSeconds: null,
        color: 'Y',
        prep: 1,
        hum: 0,
      },
      expected: `🟡xx  ? ${'?'.padEnd(7)}   1 0   0   0`,
    },
    {
      name: 'renders a double dash padded to the reset width when only the reset is unknown',
      token: {
        name: 'alice',
        sevenDayUtilizationPercent: 12,
        sevenDayResetSeconds: null,
        color: 'G',
        prep: 2,
        hum: 1,
      },
      expected: `🟢ce 12 ${'--'.padEnd(7)}   2 1   0   0`,
    },
    {
      name: 'renders a question mark for utilization when only utilization is unknown',
      token: {
        name: 'alice',
        sevenDayUtilizationPercent: null,
        sevenDayResetSeconds: 86400,
        color: 'G',
        prep: 2,
        hum: 1,
      },
      expected: '🟢ce  ? 1d00h00   2 1   0   0',
    },
    {
      name: 'renders a zero reset as the zero countdown',
      token: {
        name: 'alice',
        sevenDayUtilizationPercent: 12,
        sevenDayResetSeconds: 0,
        color: 'G',
        prep: 2,
        hum: 1,
      },
      expected: '🟢ce 12 0d00h00   2 1   0   0',
    },
    {
      name: 'caps prep at 999 when above 99',
      token: {
        name: 'alice',
        sevenDayUtilizationPercent: 12,
        sevenDayResetSeconds: 86400,
        color: 'G',
        prep: 100,
        hum: 0,
      },
      expected: '🟢ce 12 1d00h00 100 0   0   0',
    },
    {
      name: 'caps hum at 99 when above 99',
      token: {
        name: 'alice',
        sevenDayUtilizationPercent: 12,
        sevenDayResetSeconds: 86400,
        color: 'G',
        prep: 0,
        hum: 100,
      },
      expected: '🟢ce 12 1d00h00   0 99   0   0',
    },
  ];

  it.each(cases)('$name', ({ token, expected }) => {
    expect(formatTokenRowLine(tokenStatus(token))).toBe(expected);
  });
});

describe('ComposeDashboardUseCase', () => {
  useComposedAtClock();

  const representativeInput: ComposeDashboardInput = {
    machineStatus: {
      memPct: 55,
      cpuPct: 62,
      diskPct: 89,
      load: [16, 23, 40],
      cycleMinutes: 14,
      diskWaitProcessCount: null,
      swapUsedPercent: null,
      hostname: '202611.example.com',
      capturedAtMs: composedAtMs,
      runqueue: {
        epochSeconds: composedAtMs / 1000 - 1,
        minPerCpu: 0,
        avgPerCpu: 1,
      },
      ioPressureSome60: 1,
    } as ComposeDashboardMachineStatus,
    projects: [
      {
        code: 'ac',
        row: projectRow({ todo: 1, qc: 2, ws: 4, dep: 1 }),
        closeEventCounts: noCloseEvents,
      },
      {
        code: 'gl',
        row: projectRow({ qc: 16, fail: 6, pr: 1 }),
        closeEventCounts: noCloseEvents,
      },
      { code: 'in', row: null, closeEventCounts: noCloseEvents },
      {
        code: 'um',
        row: projectRow({ blocker: 1 }),
        closeEventCounts: noCloseEvents,
      },
    ],
    tokens: [
      tokenStatus({
        name: 'alice',
        fiveHourUtilizationPercent: 10,
        fiveHourResetSeconds: 3600,
        sevenDayUtilizationPercent: 12,
        sevenDayResetSeconds: 86400 * 5,
        color: 'G',
        prep: 2,
        hum: 1,
      }),
      tokenStatus({
        name: 'bob',
        fiveHourUtilizationPercent: 100,
        fiveHourResetSeconds: 0,
        sevenDayUtilizationPercent: 95,
        sevenDayResetSeconds: 7200,
        color: 'K',
        prep: 0,
        hum: 0,
      }),
      tokenStatus({
        name: 'carolxx',
        fiveHourUtilizationPercent: null,
        fiveHourResetSeconds: null,
        sevenDayUtilizationPercent: null,
        sevenDayResetSeconds: null,
        color: 'Y',
        prep: 1,
        hum: 0,
      }),
    ],
  };

  const expectedBody =
    '<tt>13:17&nbsp;&nbsp;&nbsp;M&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;rn&nbsp;ra&nbsp;io</tt><br>\n' +
    '<tt>🔴2611&nbsp;55&nbsp;89&nbsp;&nbsp;-&nbsp;16&nbsp;23&nbsp;40&nbsp;&nbsp;0&nbsp;&nbsp;1&nbsp;&nbsp;1</tt><br>\n' +
    '<tt>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;1&nbsp;18&nbsp;&nbsp;6&nbsp;&nbsp;1&nbsp;&nbsp;4&nbsp;&nbsp;1&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>&nbsp;&nbsp;pj&nbsp;td&nbsp;ao&nbsp;fl&nbsp;pp&nbsp;ws&nbsp;dp&nbsp;🔴&nbsp;🟡&nbsp;1h&nbsp;3h&nbsp;5h</tt><br>\n' +
    '<tt>🟢ac&nbsp;&nbsp;1&nbsp;&nbsp;2&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;4&nbsp;&nbsp;1&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>🟠gl&nbsp;&nbsp;0&nbsp;16&nbsp;&nbsp;6&nbsp;&nbsp;1&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>&nbsp;&nbsp;in&nbsp;--&nbsp;--&nbsp;--&nbsp;--&nbsp;--&nbsp;--&nbsp;--&nbsp;--&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>🟣um&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0&nbsp;&nbsp;0</tt><br>\n' +
    '<tt></tt><br>\n' +
    '<tt>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;7d&nbsp;&nbsp;&nbsp;reset&nbsp;&nbsp;pp&nbsp;h&nbsp;&nbsp;sa&nbsp;&nbsp;sx</tt><br>\n' +
    '<tt>' +
    '&nbsp;'.repeat(TOKEN_SESSION_COLUMN_START) +
    '&nbsp;&nbsp;3&nbsp;1&nbsp;&nbsp;&nbsp;0&nbsp;&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>⚪ob&nbsp;95&nbsp;0d02h00&nbsp;&nbsp;&nbsp;0&nbsp;0&nbsp;&nbsp;&nbsp;0&nbsp;&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>🟢ce&nbsp;12&nbsp;5d00h00&nbsp;&nbsp;&nbsp;2&nbsp;1&nbsp;&nbsp;&nbsp;0&nbsp;&nbsp;&nbsp;0</tt><br>\n' +
    '<tt>🟡xx&nbsp;&nbsp;?&nbsp;?' +
    '&nbsp;'.repeat(9) +
    '1&nbsp;0&nbsp;&nbsp;&nbsp;0&nbsp;&nbsp;&nbsp;0</tt><br>\n';

  it('puts a worker credential rejection alert on the first output line', () => {
    const alert: WorkerHostCredentialRejection = {
      hostName: 'worker-a',
      exitCode: 77,
      awStdoutLine: 'Bad credentials (HTTP 401)',
      occurredAt: '2026-12-13T00:00:00.000Z',
    };
    const firstLine = new ComposeDashboardUseCase()
      .run({
        ...representativeInput,
        workerHostCredentialAlert: alert,
      })
      .split('\n')[0];

    expect(firstLine).toContain('worker-a');
    expect(firstLine).toContain('GitHub credential rejected');
    expect(firstLine).toContain('77');
    expect(firstLine).toContain('2026-12-13T00:00:00.000Z');
  });

  it.each([null, undefined])(
    'keeps output unchanged when the worker credential alert is %s',
    (workerHostCredentialAlert) => {
      const withoutAlert = new ComposeDashboardUseCase().run(
        representativeInput,
      );
      const withAlertField = new ComposeDashboardUseCase().run({
        ...representativeInput,
        workerHostCredentialAlert,
      });

      expect(withAlertField).toBe(withoutAlert);
    },
  );

  it('composes byte-identical dashboard text for representative inputs', () => {
    expect(new ComposeDashboardUseCase().run(representativeInput)).toBe(
      expectedBody,
    );
  });

  it('keeps token columns aligned when seven day reset values are known or unknown', () => {
    const resetCases = [
      { name: 'seven day reset unknown', sevenDayResetSeconds: null },
      { name: 'seven day reset known', sevenDayResetSeconds: 86400 },
    ] satisfies Array<{ name: string; sevenDayResetSeconds: number | null }>;
    const codePointIndexOf = (value: string, search: string): number => {
      const valueCharacters = [...value];
      const searchCharacters = [...search];
      return valueCharacters.findIndex((_, valueIndex) =>
        searchCharacters.every(
          (character, searchIndex) =>
            valueCharacters[valueIndex + searchIndex] === character,
        ),
      );
    };
    const tokenRows = resetCases.map((resetCase) => {
      const output = new ComposeDashboardUseCase().run({
        ...representativeInput,
        tokens: [
          tokenStatus({
            name: 'alice',
            sevenDayUtilizationPercent: 12,
            sevenDayResetSeconds: resetCase.sevenDayResetSeconds,
            color: 'G',
            prep: 2,
            hum: 1,
          }),
        ],
      });
      const tokenRow = output
        .split('\n')
        .map((line) =>
          line
            .replace(/^<tt>/, '')
            .replace(/<\/tt><br>$/, '')
            .replace(/&nbsp;/g, ' '),
        )
        .find((line) => line.includes('🟢ce'));
      if (tokenRow === undefined) {
        throw new Error(`Token row not found for ${resetCase.name}`);
      }
      return { ...resetCase, tokenRow };
    });
    const knownTokenRow = tokenRows[1].tokenRow;
    const sevenDayResetColumnStart = codePointIndexOf(knownTokenRow, '1d00h00');
    const sevenDayUtilizationColumnStarts = tokenRows.map(({ tokenRow }) =>
      codePointIndexOf(tokenRow, '12'),
    );
    const tokenRowLengths = tokenRows.map(({ tokenRow }) =>
      codePointLength(tokenRow),
    );

    expect(new Set(sevenDayUtilizationColumnStarts).size).toBe(1);
    expect(new Set(tokenRowLengths).size).toBe(1);
    expect(
      [...tokenRows[0].tokenRow]
        .slice(sevenDayResetColumnStart, sevenDayResetColumnStart + 7)
        .join(''),
    ).toBe('--     ');
  });

  it('sorts token rows by seven day reset ascending with null resets last', () => {
    const output = new ComposeDashboardUseCase().run(representativeInput);
    const bobIndex = output.indexOf('⚪ob');
    const aliceIndex = output.indexOf('🟢ce');
    const carolIndex = output.indexOf('🟡xx');
    expect(bobIndex).toBeLessThan(aliceIndex);
    expect(aliceIndex).toBeLessThan(carolIndex);
  });

  it('preserves input order for tokens with equal seven day reset', () => {
    const output = new ComposeDashboardUseCase().run({
      machineStatus: null,
      projects: [],
      tokens: [
        tokenStatus({ name: 'first', sevenDayResetSeconds: 100 }),
        tokenStatus({ name: 'second', sevenDayResetSeconds: 100 }),
        tokenStatus({ name: 'third', sevenDayResetSeconds: 100 }),
      ],
    });
    expect(output.indexOf('st')).toBeLessThan(output.indexOf('nd'));
    expect(output.indexOf('nd')).toBeLessThan(output.indexOf('rd'));
  });

  it('renders host placeholders when the machine status file is absent', () => {
    const output = new ComposeDashboardUseCase().run({
      ...representativeInput,
      machineStatus: null,
    });
    expect(
      output.startsWith(
        '<tt>13:17&nbsp;&nbsp;&nbsp;M&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;rn&nbsp;ra&nbsp;io</tt><br>\n<tt>🔴-&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;?&nbsp;&nbsp;?&nbsp;&nbsp;?&nbsp;&nbsp;&nbsp;?&nbsp;&nbsp;&nbsp;?&nbsp;&nbsp;&nbsp;?&nbsp;&nbsp;-&nbsp;&nbsp;-&nbsp;&nbsp;-</tt><br>\n',
      ),
    ).toBe(true);
  });

  it('keeps every unwrapped composed line within the code point width budget', () => {
    const denseInput: ComposeDashboardInput = {
      machineStatus: {
        memPct: 100,
        cpuPct: 100,
        diskPct: 100,
        load: [108.5, 120.25, 95.1],
        cycleMinutes: 999,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
      },
      projects: [
        {
          code: 'ac',
          row: projectRow({
            todo: 999,
            qc: 999,
            fail: 999,
            pr: 999,
            ws: 999,
            dep: 999,
            humanPendingRed: 99,
            humanPendingYellow: 99,
          }),
          closeEventCounts: { h1: 99, h3: 99, h5: 99 },
        },
      ],
      tokens: [],
    };
    const output = new ComposeDashboardUseCase().run(denseInput);
    const unwrappedLines = output
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) =>
        line
          .replace(/^<tt>/, '')
          .replace(/<\/tt><br>$/, '')
          .replace(/&nbsp;/g, ' '),
      );
    for (const line of unwrappedLines) {
      expect(codePointLength(line)).toBeLessThanOrEqual(
        PROJECT_ROW_WIDTH_BUDGET,
      );
    }
  });
});

const inDisplayColumns = (tokenRowLine: string): string =>
  ' '.repeat(STATUS_DOT_DISPLAY_WIDTH) + [...tokenRowLine].slice(1).join('');

const sevenDayUtilizationColumnStart = (line: string): number => {
  const chars = [...line];
  return chars.findIndex((c) => c !== ' ');
};

describe('formatSevenDayWindowAggregateLine', () => {
  it('renders only the used value without percent, with no label and no count when every token is included', () => {
    expect(
      formatSevenDayWindowAggregateLine({
        usedPercent: 63,
        includedTokenCount: 10,
        totalTokenCount: 10,
      }),
    ).toBe(' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '63');
  });

  it('places the used value in the same display column as the seven day utilization of every token row', () => {
    const aggregateLine = formatSevenDayWindowAggregateLine({
      usedPercent: 63.36,
      includedTokenCount: 11,
      totalTokenCount: 11,
    });
    expect(sevenDayUtilizationColumnStart(aggregateLine ?? '')).toBe(
      SEVEN_DAY_UTILIZATION_COLUMN_START,
    );
    const colors: TokenStatusColor[] = ['G', 'Y', 'K'];
    for (const color of colors) {
      const tokenRow = formatTokenRowLine(
        tokenStatus({
          name: 'dev4',
          color,
          fiveHourUtilizationPercent: 0,
          fiveHourResetSeconds: 60,
          sevenDayUtilizationPercent: 0,
          sevenDayResetSeconds: 96060,
        }),
      );
      const displayRow = inDisplayColumns(tokenRow);
      const sevenDayCell = [...displayRow]
        .slice(
          SEVEN_DAY_UTILIZATION_COLUMN_START,
          SEVEN_DAY_UTILIZATION_COLUMN_START + TOKEN_UTILIZATION_WIDTH,
        )
        .join('');
      expect(sevenDayCell).toMatch(/^ *\d+$/);
    }
  });

  it('keeps the alignment when the used value needs fewer digits', () => {
    const wide = formatSevenDayWindowAggregateLine({
      usedPercent: 99,
      includedTokenCount: 1,
      totalTokenCount: 1,
    });
    const narrow = formatSevenDayWindowAggregateLine({
      usedPercent: 5,
      includedTokenCount: 1,
      totalTokenCount: 1,
    });
    expect(wide).toBe(' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '99');
    expect(narrow).toBe(
      ' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START + 1) + '5',
    );
    expect(codePointLength(wide ?? '')).toBe(codePointLength(narrow ?? ''));
  });

  it('appends the included token count when some tokens have no value', () => {
    expect(
      formatSevenDayWindowAggregateLine({
        usedPercent: 63,
        includedTokenCount: 9,
        totalTokenCount: 10,
      }),
    ).toBe(' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '63 (9)');
  });

  it('rounds the used value with half-to-even before rendering', () => {
    expect(
      formatSevenDayWindowAggregateLine({
        usedPercent: 62.5,
        includedTokenCount: 2,
        totalTokenCount: 2,
      }),
    ).toBe(' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '62');
    expect(
      formatSevenDayWindowAggregateLine({
        usedPercent: 63.5,
        includedTokenCount: 2,
        totalTokenCount: 2,
      }),
    ).toBe(' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '64');
  });

  it('renders nothing when the aggregate is absent', () => {
    expect(formatSevenDayWindowAggregateLine(null)).toBeNull();
  });

  it('fits the width budget at the widest rendering', () => {
    const line = formatSevenDayWindowAggregateLine({
      usedPercent: 99,
      includedTokenCount: 999,
      totalTokenCount: 1000,
    });
    expect(line).toBe(
      ' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '99 (999)',
    );
    expect(codePointLength(line ?? '')).toBeLessThanOrEqual(
      PROJECT_ROW_WIDTH_BUDGET,
    );
  });
});

describe('ComposeDashboardUseCase seven day window aggregate line', () => {
  useComposedAtClock();

  const aggregateInput = (
    sevenDayWindowAggregate: ComposeDashboardInput['sevenDayWindowAggregate'],
  ): ComposeDashboardInput => ({
    machineStatus: null,
    projects: [
      {
        code: 'ac',
        row: projectRow({ todo: 1 }),
        closeEventCounts: noCloseEvents,
      },
    ],
    tokens: [
      tokenStatus({ name: 'alice', sevenDayUtilizationPercent: 60 }),
      tokenStatus({ name: 'bob', sevenDayUtilizationPercent: 66 }),
    ],
    sevenDayWindowAggregate,
  });

  const unwrappedLines = (output: string): string[] =>
    output
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) =>
        line
          .replace(/^<tt>/, '')
          .replace(/<\/tt><br>$/, '')
          .replace(/&nbsp;/g, ' '),
      );

  it('places the aggregate and session total on the same line, with project rows before and token rows after', () => {
    const lines = unwrappedLines(
      new ComposeDashboardUseCase().run(
        aggregateInput({
          usedPercent: 63,
          includedTokenCount: 2,
          totalTokenCount: 2,
        }),
      ),
    );
    const aggregatePart = ' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '63';
    const combinedIndex = lines.findIndex((line) =>
      line.startsWith(aggregatePart),
    );
    expect(combinedIndex).toBeGreaterThan(-1);
    expect(lines[combinedIndex - 2]).toBe(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ todo: 1 }),
        closeEventCounts: noCloseEvents,
      }),
    );
    expect(lines[combinedIndex - 1]).toBe('     7d   reset  pp h  sa  sx');
    expect(lines[combinedIndex + 1]).toContain('ce');
  });

  it('shows the seven-day aggregate percentage on the same line as the session total', () => {
    const lines = unwrappedLines(
      new ComposeDashboardUseCase().run(
        aggregateInput({
          usedPercent: 63,
          includedTokenCount: 2,
          totalTokenCount: 2,
        }),
      ),
    );
    const aggregatePart = ' '.repeat(SEVEN_DAY_UTILIZATION_COLUMN_START) + '63';
    const combined = lines.find((line) => line.startsWith(aggregatePart));
    expect(combined).toBeDefined();
    expect(combined?.slice(TOKEN_SESSION_COLUMN_START).trim()).toBe(
      '0 0   0   0',
    );
    expect(lines.filter((line) => line === aggregatePart)).toHaveLength(0);
  });

  const AGGREGATE_LINE_SHAPE = /^ +\d+( \(\d+\))?$/;

  it('keeps the blank separator line when the aggregate is absent', () => {
    const lines = unwrappedLines(
      new ComposeDashboardUseCase().run(aggregateInput(null)),
    );
    expect(lines.some((line) => AGGREGATE_LINE_SHAPE.test(line))).toBe(false);
    expect(lines).toContain('');
  });

  it('keeps the blank separator line when the aggregate field is missing entirely', () => {
    const lines = unwrappedLines(
      new ComposeDashboardUseCase().run({
        machineStatus: null,
        projects: [],
        tokens: [tokenStatus({ name: 'alice' })],
      }),
    );
    expect(lines.some((line) => AGGREGATE_LINE_SHAPE.test(line))).toBe(false);
    expect(lines).toContain('');
  });
});

describe('approved token layout', () => {
  it('renders the approved token row and header with the human count unpadded and the subagent counts two wide', () => {
    const row = formatTokenRowLine(
      tokenStatus({
        name: 'v2',
        color: 'G',
        sevenDayUtilizationPercent: 15,
        sevenDayResetSeconds: 3 * 86400 + 7 * 3600 + 30 * 60,
        prep: 8,
        hum: 0,
        claudeSubagentCount: 2,
        codexSubagentCount: 0,
      }),
    );
    expect(row).toBe('🟢v2 15 3d07h30   8 0   2   0');
    expect(formatTokenSectionHeaderLine()).toBe(
      '     7d   reset  pp h  sa  sx',
    );
  });
});

describe('formatTokenSessionTotalLine', () => {
  const cases: {
    name: string;
    tokens: Partial<TokenStatus>[];
    runningCodexWorkerCount: number | null;
    expected: string | null;
  }[] = [
    {
      name: 'returns null when there are no tokens and the Codex worker count is null',
      tokens: [],
      runningCodexWorkerCount: null,
      expected: null,
    },
    {
      name: 'returns null when there are no tokens and no Codex worker is running',
      tokens: [],
      runningCodexWorkerCount: 0,
      expected: null,
    },
    {
      name: 'shows only the running Codex worker count in the prep total when there are no Claude tokens',
      tokens: [],
      runningCodexWorkerCount: 2,
      expected: ' '.repeat(TOKEN_SESSION_COLUMN_START) + '  2 0   0   0',
    },
    {
      name: 'sums prep and hum across tokens at the session column start position',
      tokens: [
        { name: 'alice', prep: 2, hum: 1 },
        { name: 'bob', prep: 0, hum: 0 },
        { name: 'carolxx', prep: 1, hum: 0 },
      ],
      runningCodexWorkerCount: null,
      expected: ' '.repeat(TOKEN_SESSION_COLUMN_START) + '  3 1   0   0',
    },
    {
      name: 'adds the running Codex worker count to the prep total and leaves the hum total unchanged',
      tokens: [
        { name: 'alice', prep: 2, hum: 1 },
        { name: 'bob', prep: 0, hum: 0 },
        { name: 'carolxx', prep: 1, hum: 0 },
      ],
      runningCodexWorkerCount: 2,
      expected: ' '.repeat(TOKEN_SESSION_COLUMN_START) + '  5 1   0   0',
    },
    {
      name: 'renders zero totals when all tokens have no assigned sessions and no Codex worker is running',
      tokens: [
        { name: 'alice', prep: 0, hum: 0 },
        { name: 'bob', prep: 0, hum: 0 },
      ],
      runningCodexWorkerCount: 0,
      expected: ' '.repeat(TOKEN_SESSION_COLUMN_START) + '  0 0   0   0',
    },
    {
      name: 'caps total prep at 999 when the sum including the Codex count exceeds 99',
      tokens: [
        { name: 'alice', prep: 90, hum: 0 },
        { name: 'bob', prep: 0, hum: 0 },
      ],
      runningCodexWorkerCount: 20,
      expected: ' '.repeat(TOKEN_SESSION_COLUMN_START) + '110 0   0   0',
    },
    {
      name: 'caps total prep at 999 when the Claude sum exceeds 99',
      tokens: [
        { name: 'alice', prep: 50, hum: 0 },
        { name: 'bob', prep: 51, hum: 0 },
      ],
      runningCodexWorkerCount: 0,
      expected: ' '.repeat(TOKEN_SESSION_COLUMN_START) + '101 0   0   0',
    },
    {
      name: 'caps total hum at 99 when the sum exceeds 99',
      tokens: [
        { name: 'alice', prep: 0, hum: 60 },
        { name: 'bob', prep: 0, hum: 60 },
      ],
      runningCodexWorkerCount: null,
      expected: ' '.repeat(TOKEN_SESSION_COLUMN_START) + '  0 99   0   0',
    },
  ];

  it.each(cases)('$name', ({ tokens, runningCodexWorkerCount, expected }) => {
    expect(
      formatTokenSessionTotalLine(
        tokens.map((token) => tokenStatus(token)),
        runningCodexWorkerCount,
      ),
    ).toBe(expected);
  });
});

describe('per-token subagent dashboard columns', () => {
  useComposedAtClock();

  it('formats the token section header from the shared column layout', () => {
    expect(formatTokenSectionHeaderLine()).toBe(
      '     7d   reset  pp h  sa  sx',
    );
  });

  it.each([
    {
      name: 'renders Claude and Codex subagent counts',
      token: { name: 'alpha', claudeSubagentCount: 6, codexSubagentCount: 3 },
      expected: '🟢ha  0 0d00h00   0 0   6   3',
    },
    {
      name: 'caps subagent counts at 999',
      token: {
        name: 'alpha',
        claudeSubagentCount: 150,
        codexSubagentCount: 100,
      },
      expected: '🟢ha  0 0d00h00   0 0 150 100',
    },
    {
      name: 'renders a dash in a Claude subagent column whose count is unavailable',
      token: {
        name: 'alpha',
        claudeSubagentCount: null,
        codexSubagentCount: 3,
      },
      expected: '🟢ha  0 0d00h00   0 0   -   3',
    },
    {
      name: 'renders a dash in a Codex subagent column whose count is unavailable',
      token: {
        name: 'alpha',
        claudeSubagentCount: 6,
        codexSubagentCount: null,
      },
      expected: '🟢ha  0 0d00h00   0 0   6   -',
    },
  ])('$name', ({ token, expected }) => {
    expect(formatTokenRowLine(tokenStatus(token))).toBe(expected);
  });

  it('renders a dash in a subagent total column when any token in that column is unavailable', () => {
    expect(
      formatTokenSessionTotalLine(
        [
          tokenStatus({ claudeSubagentCount: null, codexSubagentCount: 3 }),
          tokenStatus({ claudeSubagentCount: 2, codexSubagentCount: 4 }),
        ],
        5,
      ),
    ).toBe(' '.repeat(TOKEN_SESSION_COLUMN_START) + '  5 0   -   7');
  });

  it('adds subagent sums without adding Codex workers to those sums', () => {
    expect(
      formatTokenSessionTotalLine(
        [
          tokenStatus({ claudeSubagentCount: 150, codexSubagentCount: 3 }),
          tokenStatus({ claudeSubagentCount: 2, codexSubagentCount: 4 }),
        ],
        5,
      ),
    ).toBe(' '.repeat(TOKEN_SESSION_COLUMN_START) + '  5 0 152   7');
  });

  it('places the header immediately above a non-empty aggregate block', () => {
    const output = new ComposeDashboardUseCase().run({
      projects: [],
      machineStatus: null,
      tokens: [tokenStatus({ name: 'alpha' })],
      sevenDayWindowAggregate: {
        usedPercent: 43,
        includedTokenCount: 1,
        totalTokenCount: 1,
      },
      codexRunningWorkerCount: 1,
    });
    const lines = output.split('<br>').map((line) =>
      line
        .replace(/^\n/, '')
        .replace(/<tt>|<\/tt>/g, '')
        .replace(/&nbsp;/g, ' '),
    );
    const totalIndex = lines.findIndex(
      (line) => line.includes('43') && line.includes(' 1 0   0   0'),
    );
    expect(lines[totalIndex - 1]).toBe('     7d   reset  pp h  sa  sx');
  });

  it('omits the header when the aggregate block is empty', () => {
    const output = new ComposeDashboardUseCase().run({
      projects: [],
      machineStatus: null,
      tokens: [],
      sevenDayWindowAggregate: null,
      codexRunningWorkerCount: 0,
    });
    expect(output).not.toContain(
      '7d&nbsp;&nbsp;&nbsp;reset  pp&nbsp;h&nbsp;&nbsp;sa&nbsp;&nbsp;sx',
    );
  });
});

describe('dashboardComposeInputHasProjectData', () => {
  const nonNullRowProject: ComposeDashboardProject = {
    code: 'ac',
    row: projectRow({}),
    closeEventCounts: noCloseEvents,
  };

  const nullRowProject: ComposeDashboardProject = {
    code: 'in',
    row: null,
    closeEventCounts: noCloseEvents,
  };

  const presentMachineStatus: ComposeDashboardMachineStatus = {
    memPct: 10,
    cpuPct: 10,
    diskPct: 10,
    load: [1, 1, 1],
    cycleMinutes: 1,
    diskWaitProcessCount: null,
    swapUsedPercent: null,
  };

  const presentTokens = [tokenStatus({ name: 'alice' })];

  it.each([
    {
      name: 'every project row is non-null, machine-status.json and token-status.json present',
      input: {
        projects: [nonNullRowProject, nonNullRowProject],
        machineStatus: presentMachineStatus,
        tokens: presentTokens,
      },
      expected: true,
    },
    {
      name: 'some but not all project rows are non-null, machine-status.json and token-status.json present',
      input: {
        projects: [nonNullRowProject, nullRowProject],
        machineStatus: presentMachineStatus,
        tokens: presentTokens,
      },
      expected: true,
    },
    {
      name: 'every project row is null, machine-status.json and token-status.json present',
      input: {
        projects: [nullRowProject, nullRowProject],
        machineStatus: presentMachineStatus,
        tokens: presentTokens,
      },
      expected: false,
    },
    {
      name: 'every project row is null, machine-status.json and token-status.json absent',
      input: {
        projects: [nullRowProject, nullRowProject],
        machineStatus: null,
        tokens: [],
      },
      expected: false,
    },
    {
      name: 'some but not all project rows are non-null, machine-status.json and token-status.json absent',
      input: {
        projects: [nonNullRowProject, nullRowProject],
        machineStatus: null,
        tokens: [],
      },
      expected: true,
    },
    {
      name: 'input.projects is empty because projectNames was empty',
      input: {
        projects: [],
        machineStatus: presentMachineStatus,
        tokens: presentTokens,
      },
      expected: false,
    },
  ] satisfies {
    name: string;
    input: ComposeDashboardInput;
    expected: boolean;
  }[])('$name', ({ input, expected }) => {
    expect(dashboardComposeInputHasProjectData(input)).toBe(expected);
  });
});
