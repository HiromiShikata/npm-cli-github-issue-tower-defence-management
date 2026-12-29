import {
  ComposeDashboardInput,
  ComposeDashboardMachineStatus,
  ComposeDashboardRemoteMachine,
  ComposeDashboardUseCase,
  formatMachineStatusLines,
} from './ComposeDashboardUseCase';

const composedAtMs = Date.parse('2026-11-29T13:17:00Z');

const mainStatus: ComposeDashboardMachineStatus = {
  memPct: 43,
  cpuPct: 51,
  diskPct: 78,
  disks: [{ title: 'S', pct: 53 }],
  load: [5, 16, 29],
  cycleMinutes: 0,
  diskWaitProcessCount: 4,
  swapUsedPercent: 20,
  hostname: '202603.example.com',
  capturedAtMs: composedAtMs,
  runqueue: {
    epochSeconds: composedAtMs / 1000 - 1,
    minPerCpu: 0,
    avgPerCpu: 1,
  },
  ioPressureSome60: 1,
};

const reachableWorker: ComposeDashboardRemoteMachine = {
  name: 'worker-a',
  reachable: true,
  memPct: 23,
  cpuPct: 61,
  diskPct: 69,
  load: [33, 78, 75],
  diskWaitProcessCount: 6,
  swapUsedPercent: 40,
  hostname: '202610.example.com',
  capturedAtMs: composedAtMs,
  runqueue: {
    epochSeconds: composedAtMs / 1000 - 1,
    minPerCpu: 0,
    avgPerCpu: 1,
  },
  ioPressureSome60: 1,
};

describe('formatMachineStatusLines remote machine table', () => {
  it('renders the local and remote rows with hostname labels and the approved columns', () => {
    expect(
      formatMachineStatusLines(mainStatus, [reachableWorker], composedAtMs),
    ).toEqual([
      '13:17   M  D  S  LA        rn ra io wk  tl',
      '🟢2603 43 78 53   5  16  29 0  1  1  ?   ?',
      '🟢2610 23 69  -  33  78  75 0  1  1  ?   ?',
    ]);
  });

  it('renders a missing local status with the approved placeholders', () => {
    expect(formatMachineStatusLines(null, null, composedAtMs)).toEqual([
      '13:17   M  D  S  LA        rn ra io wk  tl',
      '🔴-     ?  ?  ?   ?   ?   ? -  -  -  ?   ?',
    ]);
  });

  it('renders unreachable remote runqueue and pressure values as dashes', () => {
    expect(
      formatMachineStatusLines(
        mainStatus,
        [
          {
            ...reachableWorker,
            reachable: false,
            hostname: null,
            capturedAtMs: composedAtMs - 11 * 60_000,
            memPct: null,
            cpuPct: null,
            diskPct: null,
            load: null,
            runqueue: null,
            ioPressureSome60: null,
          },
        ],
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA        rn ra io wk  tl',
      '🟢2603 43 78 53   5  16  29 0  1  1  ?   ?',
      '🔴work  ?  ?  ?   ?   ?   ? -  -  -  ?   ?',
    ]);
  });

  it('uses the runqueue and pressure values rather than the removed columns', () => {
    expect(
      formatMachineStatusLines(
        {
          ...mainStatus,
          memPct: 100,
          runqueue: {
            epochSeconds: composedAtMs / 1000 - 1,
            minPerCpu: 4,
            avgPerCpu: 4.5,
          },
          ioPressureSome60: 2.5,
        },
        null,
        composedAtMs,
      ),
    ).toEqual([
      '13:17   M  D  S  LA        rn ra io wk  tl',
      '🔴2603 99 78 53   5  16  29 4  4  2  ?   ?',
    ]);
  });
});

describe('ComposeDashboardUseCase remote machine output', () => {
  it('starts the composed dashboard with the approved machine header', () => {
    const input: ComposeDashboardInput = {
      machineStatus: mainStatus,
      remoteMachines: [reachableWorker],
      projects: [],
      tokens: [],
      nowMs: composedAtMs,
    };
    expect(new ComposeDashboardUseCase().run(input)).toMatch(
      /^<tt>13:17&nbsp;&nbsp;&nbsp;M&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;rn&nbsp;ra&nbsp;io&nbsp;wk&nbsp;&nbsp;tl<\/tt><br>\n<tt>/,
    );
  });
});
