import {
  ComposeDashboardInput,
  ComposeDashboardMachineStatus,
  ComposeDashboardRemoteMachine,
  ComposeDashboardUseCase,
  formatComposedAtStamp,
  formatMachineStatusLines,
} from './ComposeDashboardUseCase';

const composedAt = Date.parse('2026-11-29T13:17:00Z');

const mainLoad: [number, number, number] = [5, 16, 29];

const mainStatusWithDisk: ComposeDashboardMachineStatus = {
  memPct: 43,
  cpuPct: 51,
  diskPct: 78,
  disks: [{ title: 'S', pct: 53 }],
  load: mainLoad,
  cycleMinutes: 0,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
};

const mainStatusWithoutDisks: ComposeDashboardMachineStatus = {
  memPct: 43,
  cpuPct: 51,
  diskPct: 78,
  load: mainLoad,
  cycleMinutes: 0,
  diskWaitProcessCount: null,
  swapUsedPercent: null,
};

const remoteWorker = (name: string): ComposeDashboardRemoteMachine => ({
  name,
  reachable: true,
  memPct: 23,
  cpuPct: 61,
  diskPct: 69,
  load: [33, 78, 75],
  diskWaitProcessCount: null,
  swapUsedPercent: null,
});

describe('formatComposedAtStamp', () => {
  it('renders the UTC day and time as zero-padded DD HH:MM', () => {
    const cases: Array<{
      name: string;
      composedAtMs: number;
      expected: string;
    }> = [
      {
        name: 'mid-month afternoon',
        composedAtMs: Date.parse('2026-11-29T13:17:00Z'),
        expected: '29 13:17',
      },
      {
        name: 'single-digit day and hour',
        composedAtMs: Date.parse('2026-01-05T03:04:00Z'),
        expected: '05 03:04',
      },
      {
        name: 'last minute of the year',
        composedAtMs: Date.parse('2026-12-31T23:59:00Z'),
        expected: '31 23:59',
      },
      {
        name: 'UTC day differs from a +09:00 wall clock',
        composedAtMs: Date.parse('2026-11-30T00:30:00+09:00'),
        expected: '29 15:30',
      },
    ];
    for (const testCase of cases) {
      expect({
        case: testCase.name,
        stamp: formatComposedAtStamp(testCase.composedAtMs),
      }).toEqual({ case: testCase.name, stamp: testCase.expected });
    }
  });
});

describe('formatMachineStatusLines composed-at header', () => {
  it('places the stamp in the blank before the labels for every case, including a null machine status', () => {
    const cases: Array<{
      name: string;
      machineStatus: ComposeDashboardMachineStatus | null;
      remoteMachines: ComposeDashboardRemoteMachine[] | null;
      composedAtMs: number;
      expectedHeader: string;
    }> = [
      {
        name: 'disk present, main only',
        machineStatus: mainStatusWithDisk,
        remoteMachines: null,
        composedAtMs: composedAt,
        expectedHeader: '29 13:17    M  C  D  S cy LA       dw sw',
      },
      {
        name: 'no disks, main only',
        machineStatus: mainStatusWithoutDisks,
        remoteMachines: null,
        composedAtMs: composedAt,
        expectedHeader: '29 13:17  M  C  D  S cy LA       dw sw',
      },
      {
        name: 'null machine status with an 8-character remote name',
        machineStatus: null,
        remoteMachines: [remoteWorker('worker-a')],
        composedAtMs: composedAt,
        expectedHeader: '29 13:17    M  C  D  S cy LA       dw sw',
      },
      {
        name: 'null machine status with no remotes',
        machineStatus: null,
        remoteMachines: null,
        composedAtMs: composedAt,
        expectedHeader: '29 13:17  M  C  D  S cy LA       dw sw',
      },
      {
        name: 'single-digit day and hour with disk present',
        machineStatus: mainStatusWithDisk,
        remoteMachines: null,
        composedAtMs: Date.parse('2026-01-05T03:04:00Z'),
        expectedHeader: '05 03:04    M  C  D  S cy LA       dw sw',
      },
      {
        name: 'last minute of the year with null machine status',
        machineStatus: null,
        remoteMachines: null,
        composedAtMs: Date.parse('2026-12-31T23:59:00Z'),
        expectedHeader: '31 23:59  M  C  D  S cy LA       dw sw',
      },
    ];
    for (const testCase of cases) {
      const [header] = formatMachineStatusLines(
        testCase.machineStatus,
        testCase.remoteMachines,
        testCase.composedAtMs,
      );
      expect({ case: testCase.name, header }).toEqual({
        case: testCase.name,
        header: testCase.expectedHeader,
      });
    }
  });

  it('keeps M on the column of the last digit of the first main value', () => {
    const cases: Array<{
      name: string;
      machineStatus: ComposeDashboardMachineStatus | null;
      remoteMachines: ComposeDashboardRemoteMachine[] | null;
      firstValue: string;
    }> = [
      {
        name: 'disk present, main only',
        machineStatus: mainStatusWithDisk,
        remoteMachines: null,
        firstValue: '43',
      },
      {
        name: 'no disks, main only',
        machineStatus: mainStatusWithoutDisks,
        remoteMachines: null,
        firstValue: '43',
      },
      {
        name: 'null machine status with no remotes',
        machineStatus: null,
        remoteMachines: null,
        firstValue: '?',
      },
      {
        name: 'null machine status with an 8-character remote name',
        machineStatus: null,
        remoteMachines: [remoteWorker('worker-a')],
        firstValue: '?',
      },
      {
        name: 'remote name wider than 8 characters with disk present',
        machineStatus: mainStatusWithDisk,
        remoteMachines: [remoteWorker('long-worker-name')],
        firstValue: '43',
      },
      {
        name: 'remote name wider than 8 characters with no disks',
        machineStatus: mainStatusWithoutDisks,
        remoteMachines: [remoteWorker('long-worker-name')],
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
      expect({
        case: testCase.name,
        mColumn: header.indexOf('M'),
      }).toEqual({ case: testCase.name, mColumn: valueLastColumn });
    }
  });
});

describe('ComposeDashboardUseCase.run composed-at header', () => {
  it('starts the first line with the stamp, spaces encoded as nbsp', () => {
    const cases: Array<{
      name: string;
      machineStatus: ComposeDashboardMachineStatus | null;
      expectedFirstLine: string;
    }> = [
      {
        name: 'disk present, main only',
        machineStatus: mainStatusWithDisk,
        expectedFirstLine:
          '<tt>29&nbsp;13:17&nbsp;&nbsp;&nbsp;&nbsp;M&nbsp;&nbsp;C&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;cy&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;dw&nbsp;sw</tt><br>',
      },
      {
        name: 'null machine status',
        machineStatus: null,
        expectedFirstLine:
          '<tt>29&nbsp;13:17&nbsp;&nbsp;M&nbsp;&nbsp;C&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;cy&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;dw&nbsp;sw</tt><br>',
      },
    ];
    for (const testCase of cases) {
      const input: ComposeDashboardInput = {
        machineStatus: testCase.machineStatus,
        projects: [],
        tokens: [],
        nowMs: composedAt,
      };
      const [firstLine] = new ComposeDashboardUseCase().run(input).split('\n');
      expect({ case: testCase.name, firstLine }).toEqual({
        case: testCase.name,
        firstLine: testCase.expectedFirstLine,
      });
    }
  });
});
