import {
  ComposeDashboardInput,
  ComposeDashboardRemoteMachine,
  ComposeDashboardUseCase,
  formatMachineStatusLines,
} from './ComposeDashboardUseCase';

const composedAtMs = Date.parse('2026-11-29T13:17:00Z');

const mainLoad: [number, number, number] = [5, 16, 29];
const mainStatus = {
  memPct: 43,
  cpuPct: 51,
  diskPct: 78,
  disks: [{ title: 'S', pct: 53 }],
  load: mainLoad,
  cycleMinutes: 0,
  diskWaitProcessCount: 4,
  swapUsedPercent: 20,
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
};

describe('formatMachineStatusLines remote machine table', () => {
  it('renders the main row with the fixed header and S disk column', () => {
    expect(formatMachineStatusLines(mainStatus, null, composedAtMs)).toEqual([
      '29 13:17    M  C  D  S cy LA       dw sw',
      '🟡main     43 51 78 53  0  5 16 29  4 20',
    ]);
  });

  it('pins the layout of a main-only machine status without disks', () => {
    const mainStatusWithoutDisks = {
      memPct: 43,
      cpuPct: 51,
      diskPct: 78,
      load: mainLoad,
      cycleMinutes: 0,
      diskWaitProcessCount: 4,
      swapUsedPercent: 20,
    };
    expect(
      formatMachineStatusLines(mainStatusWithoutDisks, null, composedAtMs),
    ).toEqual([
      '29 13:17  M  C  D  S cy LA       dw sw',
      '🟡main   43 51 78  -  0  5 16 29  4 20',
    ]);
  });

  it('renders a reachable remote row and pads names to the widest row', () => {
    expect(
      formatMachineStatusLines(mainStatus, [reachableWorker], composedAtMs),
    ).toEqual([
      '29 13:17    M  C  D  S cy LA       dw sw',
      '🟡main     43 51 78 53  0  5 16 29  4 20',
      '🔴worker-a 23 61 69  -  - 33 78 75  6 40',
    ]);
  });

  it('renders an unreachable remote as a forced-red row of placeholders', () => {
    expect(
      formatMachineStatusLines(
        mainStatus,
        [
          {
            ...reachableWorker,
            reachable: false,
            memPct: null,
            cpuPct: null,
            diskPct: null,
            load: null,
          },
        ],
        composedAtMs,
      ),
    ).toEqual([
      '29 13:17    M  C  D  S cy LA       dw sw',
      '🟡main     43 51 78 53  0  5 16 29  4 20',
      '🔴worker-a  ?  ?  ?  ?  ?  ?  ?  ?  ?  ?',
    ]);
  });

  it('applies red and yellow thresholds, rounds loads, and caps values at 99', () => {
    expect(
      formatMachineStatusLines(
        {
          memPct: 100,
          cpuPct: 80,
          diskPct: 1,
          load: [4.5, 1.5, 2.5],
          cycleMinutes: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
        },
        null,
        composedAtMs,
      ),
    ).toEqual([
      '29 13:17  M  C  D  S cy LA       dw sw',
      '🔴main   99 80  1  -  -  4  2  2  ?  ?',
    ]);
  });

  it.each([
    { diskWaitProcessCount: 4, swapUsedPercent: 49, dot: '🟢' },
    { diskWaitProcessCount: 5, swapUsedPercent: 49, dot: '🟡' },
    { diskWaitProcessCount: 9, swapUsedPercent: 50, dot: '🟡' },
    { diskWaitProcessCount: 10, swapUsedPercent: 0, dot: '🔴' },
    { diskWaitProcessCount: 0, swapUsedPercent: 90, dot: '🔴' },
  ])(
    'colours disk-wait and swap thresholds',
    ({ diskWaitProcessCount, swapUsedPercent, dot }) => {
      const [row] = formatMachineStatusLines(
        {
          memPct: 0,
          cpuPct: 0,
          diskPct: 0,
          load: [0, 0, 0],
          cycleMinutes: null,
          diskWaitProcessCount,
          swapUsedPercent,
        },
        null,
        composedAtMs,
      ).slice(1);
      expect(row).toBe(
        `${dot}main    0  0  0  -  -  0  0  0 ${String(diskWaitProcessCount).padStart(2)} ${String(swapUsedPercent).padStart(2)}`,
      );
    },
  );

  it('forces all columns red when the main machine status is null', () => {
    expect(formatMachineStatusLines(null, null, composedAtMs)).toEqual([
      '29 13:17  M  C  D  S cy LA       dw sw',
      '🔴main    ?  ?  ?  ?  ?  ?  ?  ?  ?  ?',
    ]);
  });
});

describe('ComposeDashboardUseCase remote machine output', () => {
  it('starts the composed dashboard with the remote-machine table header', () => {
    const input: ComposeDashboardInput = {
      machineStatus: mainStatus,
      remoteMachines: [reachableWorker],
      projects: [],
      tokens: [],
      nowMs: composedAtMs,
    };
    expect(new ComposeDashboardUseCase().run(input)).toMatch(
      new RegExp(
        `^<tt>29&nbsp;13:17${'&nbsp;'.repeat(4)}M&nbsp;&nbsp;C&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;cy&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;dw&nbsp;sw<\\/tt><br>\\n<tt>`,
      ),
    );
  });
});
