import {
  ComposeDashboardInput,
  ComposeDashboardMachineStatus,
  ComposeDashboardRemoteMachine,
  ComposeDashboardUseCase,
  formatMachineStatusLines,
  formatTokenSectionHeaderLine,
  formatTokenSessionTotalLine,
} from './ComposeDashboardUseCase';
import { DashboardRow } from './GenerateDashboardRowUseCase';
import { TokenStatus } from './GenerateTokenStatusUseCase';

const composedAtMs = Date.parse('2026-12-29T09:00:00.000Z');

const displayWidth = (line: string): number =>
  [...line].reduce(
    (width, character) =>
      width + (/\p{Extended_Pictographic}/u.test(character) ? 2 : 1),
    0,
  );

const unwrap = (body: string): string[] =>
  body
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) =>
      line
        .replace(/^<tt>/, '')
        .replace(/<\/tt><br>$/, '')
        .replace(/&nbsp;/g, ' '),
    );

type WorkerColumnsMachineStatus = ComposeDashboardMachineStatus & {
  workerCpuPct?: number | null;
  workerToolCallCount?: number | null;
};

type WorkerColumnsRemoteMachine = ComposeDashboardRemoteMachine & {
  workerCpuPct?: number | null;
  workerToolCallCount?: number | null;
};

const mainStatus: WorkerColumnsMachineStatus = {
  memPct: 64,
  cpuPct: null,
  diskPct: 88,
  disks: [{ title: 'S', pct: 91 }],
  load: [199, 191, 205],
  cycleMinutes: null,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: '202601.example.test',
  configuredName: 'main',
  capturedAtMs: composedAtMs,
  runqueue: {
    epochSeconds: composedAtMs / 1000,
    minPerCpu: 0,
    avgPerCpu: 14,
  },
  ioPressureSome60: 43,
  workerCpuPct: 65,
  workerToolCallCount: 5062,
};

const remoteMachine: WorkerColumnsRemoteMachine = {
  name: 'remote',
  reachable: true,
  memPct: 55,
  cpuPct: null,
  diskPct: 83,
  load: [680, 742, 660],
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: '202602.example.test',
  capturedAtMs: composedAtMs,
  runqueue: {
    epochSeconds: composedAtMs / 1000,
    minPerCpu: 0,
    avgPerCpu: 53,
  },
  ioPressureSome60: 30,
  workerCpuPct: 47,
  workerToolCallCount: 10462,
};

const projectRow: DashboardRow = {
  todo: 1,
  qc: 2,
  fail: 3,
  pr: 4,
  ws: 5,
  dep: 6,
  blocker: 7,
  humanPendingRed: 8,
  humanPendingYellow: 9,
  consoleTodoByHumanCount: 10,
  consoleAwaitingOwnerCount: 11,
};

const token: TokenStatus = {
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
};

describe('dashboard worker columns', () => {
  it('renders the worker columns and exact server rows', () => {
    expect(
      formatMachineStatusLines(mainStatus, [remoteMachine], composedAtMs),
    ).toEqual([
      '09:00   M  D  S  LA        rn ra io wk  tl',
      '🔴2601 64 88 91 199 191 205 0 14 43 65  5K',
      '🟡2602 55 83  - 680 742 660 0 53 30 47 10K',
    ]);
  });

  it.each([
    {
      name: 'fresh stale remote',
      capturedAtMs: composedAtMs - 3 * 60000,
      expected: ' 32602 55 83  - 680 742 660 0 53 30 47 10K',
    },
    {
      name: 'stale remote after eleven minutes',
      capturedAtMs: composedAtMs - 11 * 60000,
      expected: '🔴2602  ?  ?  -   ?   ?   ? ?  ?  ?  ?   ?',
    },
  ])('renders $name', ({ capturedAtMs, expected }) => {
    expect(
      formatMachineStatusLines(
        mainStatus,
        [{ ...remoteMachine, reachable: false, capturedAtMs }],
        composedAtMs,
      )[2],
    ).toBe(expected);
  });

  it('renders a never-measured remote with the configured name prefix', () => {
    expect(
      formatMachineStatusLines(
        mainStatus,
        [
          {
            ...remoteMachine,
            reachable: false,
            hostname: null,
            capturedAtMs: null,
          },
        ],
        composedAtMs,
      )[2],
    ).toBe('🔴remo  ?  ?  -   ?   ?   ? ?  ?  ?  ?   ?');
  });

  it('keeps every dashboard line within 42 display cells', () => {
    const input: ComposeDashboardInput = {
      machineStatus: mainStatus,
      remoteMachines: [remoteMachine],
      projects: [
        {
          code: 'um',
          row: projectRow,
          closeEventCounts: { h1: 1, h3: 2, h5: 3 },
          rowCapturedAt: '2026-12-29T08:50:00.000Z',
        },
      ],
      tokens: [],
      nowMs: composedAtMs,
    };

    expect(
      unwrap(new ComposeDashboardUseCase().run(input)).every(
        (line) => displayWidth(line) <= 42,
      ),
    ).toBe(true);
  });
});

describe('dashboard token total ordering', () => {
  const aggregate = {
    usedPercent: 43,
    includedTokenCount: 1,
    totalTokenCount: 1,
  };
  const cases: {
    name: string;
    input: ComposeDashboardInput;
    totalLine: string | null;
  }[] = [
    {
      name: 'aggregate and session total',
      input: {
        projects: [],
        machineStatus: null,
        tokens: [token],
        sevenDayWindowAggregate: aggregate,
        codexRunningWorkerCount: 1,
      },
      totalLine: '43',
    },
    {
      name: 'aggregate only',
      input: {
        projects: [],
        machineStatus: null,
        tokens: [],
        sevenDayWindowAggregate: aggregate,
        codexRunningWorkerCount: null,
      },
      totalLine: '43',
    },
    {
      name: 'session total only',
      input: {
        projects: [],
        machineStatus: null,
        tokens: [token],
        sevenDayWindowAggregate: null,
        codexRunningWorkerCount: 1,
      },
      totalLine: formatTokenSessionTotalLine([token], 1),
    },
    {
      name: 'neither total',
      input: {
        projects: [],
        machineStatus: null,
        tokens: [],
        sevenDayWindowAggregate: null,
        codexRunningWorkerCount: null,
      },
      totalLine: null,
    },
  ];

  it.each(cases)(
    'places $name before the token header',
    ({ input, totalLine }) => {
      const lines = unwrap(new ComposeDashboardUseCase().run(input));
      const headerIndex = lines.indexOf(formatTokenSectionHeaderLine());
      if (totalLine === null) {
        expect(headerIndex).toBe(-1);
        return;
      }
      expect(headerIndex).toBeGreaterThan(0);
      const totalIndex =
        totalLine === '43'
          ? lines.findIndex((line) => line.includes('43'))
          : lines.indexOf(totalLine);
      expect(totalIndex).toBeGreaterThanOrEqual(0);
      expect(totalIndex).toBeLessThan(headerIndex);
    },
  );
});
