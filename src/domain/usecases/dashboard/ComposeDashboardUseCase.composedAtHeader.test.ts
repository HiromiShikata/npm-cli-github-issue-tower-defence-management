import {
  ComposeDashboardInput,
  ComposeDashboardMachineStatus,
  ComposeDashboardRemoteMachine,
  ComposeDashboardUseCase,
  formatComposedAtStamp,
  formatMachineStatusLines,
} from './ComposeDashboardUseCase';

const composedAt = Date.parse('2026-11-29T13:17:00Z');

const mainStatus: ComposeDashboardMachineStatus = {
  memPct: 43,
  cpuPct: 51,
  diskPct: 78,
  disks: [{ title: 'S', pct: 53 }],
  load: [5, 16, 29],
  cycleMinutes: 0,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: '202603.example.com',
  capturedAtMs: composedAt,
  runqueue: { epochSeconds: composedAt / 1000 - 1, minPerCpu: 0, avgPerCpu: 1 },
  ioPressureSome60: 1,
};

const remoteWorker: ComposeDashboardRemoteMachine = {
  name: 'worker-a',
  reachable: true,
  memPct: 23,
  cpuPct: 61,
  diskPct: 69,
  load: [33, 78, 75],
  diskWaitProcessCount: null,
  swapUsedPercent: null,
  hostname: '202610.example.com',
  capturedAtMs: composedAt,
  runqueue: { epochSeconds: composedAt / 1000 - 1, minPerCpu: 0, avgPerCpu: 1 },
  ioPressureSome60: 1,
};

describe('formatComposedAtStamp', () => {
  it('renders only the UTC hour and minute', () => {
    expect(formatComposedAtStamp(Date.parse('2026-11-29T13:17:00Z'))).toBe(
      '13:17',
    );
    expect(formatComposedAtStamp(Date.parse('2026-01-05T03:04:00Z'))).toBe(
      '03:04',
    );
    expect(formatComposedAtStamp(Date.parse('2026-12-31T23:59:00Z'))).toBe(
      '23:59',
    );
    expect(formatComposedAtStamp(Date.parse('2026-11-30T00:30:00+09:00'))).toBe(
      '15:30',
    );
  });
});

describe('formatMachineStatusLines composed-at header', () => {
  it('places the HH:MM UTC stamp before the approved server labels', () => {
    expect(
      formatMachineStatusLines(mainStatus, [remoteWorker], composedAt),
    ).toEqual([
      '13:17   M  D  S  LA        rn ra io wk  tl',
      '🟢2603 43 78 53   5  16  29 0  1  1  ?   ?',
      '🟢2610 23 69  -  33  78  75 0  1  1  ?   ?',
    ]);
  });

  it('keeps the fixed stamp when machine status is absent', () => {
    expect(formatMachineStatusLines(null, null, composedAt)).toEqual([
      '13:17   M  D  S  LA        rn ra io wk  tl',
      '🔴-     ?  ?  ?   ?   ?   ? -  -  -  ?   ?',
    ]);
  });

  it('keeps M on the column of the last digit of the first main value', () => {
    const cases: Array<{
      name: string;
      machineStatus: ComposeDashboardMachineStatus | null;
      remoteMachines: ComposeDashboardRemoteMachine[] | null;
      firstValue: string;
    }> = [
      {
        name: 'machine status with disks',
        machineStatus: mainStatus,
        remoteMachines: null,
        firstValue: '43',
      },
      {
        name: 'machine status without disks',
        machineStatus: { ...mainStatus, disks: [] },
        remoteMachines: null,
        firstValue: '43',
      },
      {
        name: 'null status',
        machineStatus: null,
        remoteMachines: null,
        firstValue: '?',
      },
      {
        name: 'null status with remotes',
        machineStatus: null,
        remoteMachines: [remoteWorker],
        firstValue: '?',
      },
      {
        name: 'machine status with remotes',
        machineStatus: mainStatus,
        remoteMachines: [remoteWorker],
        firstValue: '43',
      },
    ];
    for (const testCase of cases) {
      const [header, mainRow] = formatMachineStatusLines(
        testCase.machineStatus,
        testCase.remoteMachines,
        composedAt,
      );
      const valueLastColumn =
        mainRow.indexOf(testCase.firstValue) + testCase.firstValue.length - 1;
      expect({ case: testCase.name, mColumn: header.indexOf('M') }).toEqual({
        case: testCase.name,
        mColumn: valueLastColumn,
      });
    }
  });
});

describe('ComposeDashboardUseCase.run composed-at header', () => {
  it('starts the first line with the approved header encoded as nbsp', () => {
    const input: ComposeDashboardInput = {
      machineStatus: mainStatus,
      remoteMachines: null,
      projects: [],
      tokens: [],
      nowMs: composedAt,
    };
    expect(new ComposeDashboardUseCase().run(input).split('\n')[0]).toBe(
      '<tt>13:17&nbsp;&nbsp;&nbsp;M&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;rn&nbsp;ra&nbsp;io&nbsp;wk&nbsp;&nbsp;tl</tt><br>',
    );
  });
});
