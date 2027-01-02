import { formatMachineStatusLines } from '../../../domain/usecases/dashboard/ComposeDashboardUseCase';
import { parseMachineStatusFile } from './dashboardComposeService';

describe('parseMachineStatusFile', () => {
  it.each([
    { name: 'missing', value: undefined },
    { name: 'non-numeric', value: 'unavailable' },
  ])('normalizes $name memAvailableMiB to null', ({ value }) => {
    expect(
      parseMachineStatusFile({
        memPct: 66,
        cpuPct: 60,
        diskPct: 86,
        load: [181, 151, 144],
        cycleMinutes: 0,
        diskWaitProcessCount: 9,
        swapUsedPercent: 3,
        capturedAt: '2026-12-28T08:38:00.000Z',
        memAvailableMiB: value,
      }),
    ).toMatchObject({ memAvailableMiB: null });
  });

  it('parses a previous CLI file with null new fields and renders it', () => {
    const parsed = parseMachineStatusFile({
      memPct: 66,
      cpuPct: 60,
      diskPct: 86,
      disks: [{ title: 'S', pct: 90 }],
      load: [181, 151, 144],
      cycleMinutes: 0,
      diskWaitProcessCount: 9,
      swapUsedPercent: 3,
      lastFetchedAt: '2026-12-28T08:37:00.000Z',
      capturedAt: '2026-12-28T08:38:00.000Z',
    });

    expect(parsed).toMatchObject({
      hostname: null,
      configuredName: null,
      runqueue: null,
      ioPressureSome60: null,
    });
    expect(
      formatMachineStatusLines(
        parsed ?? null,
        null,
        Date.parse('2026-12-28T08:38:00.000Z'),
      ),
    ).toEqual([
      '08:38   M  D  S  LA         rn ra io',
      '🔴-    66 86 90 181 151 144  -  -  -',
    ]);
  });

  it('reads the configured local host name', () => {
    expect(
      parseMachineStatusFile({
        memPct: 1,
        cpuPct: 2,
        diskPct: 3,
        load: [1, 2, 3],
        cycleMinutes: null,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
        hostname: 'local-host.example.test',
        configuredName: 'local.example.test',
        capturedAt: '2026-12-28T08:38:00.000Z',
      }),
    ).toMatchObject({ configuredName: 'local.example.test' });
  });

  it.each([
    {
      name: 'missing runqueue',
      runqueue: undefined,
      expected: null,
    },
    {
      name: 'malformed runqueue',
      runqueue: { epochSeconds: 'not-a-number', minPerCpu: 0, avgPerCpu: 1 },
      expected: null,
    },
  ])(
    'rejects $name state without breaking the old file shape',
    ({ runqueue, expected }) => {
      const parsed = parseMachineStatusFile({
        memPct: 1,
        cpuPct: 2,
        diskPct: 3,
        load: [1, 2, 3],
        cycleMinutes: null,
        diskWaitProcessCount: null,
        swapUsedPercent: null,
        capturedAt: '2026-12-28T08:38:00.000Z',
        runqueue,
      });

      expect(parsed?.runqueue ?? null).toEqual(expected);
    },
  );

  it('renders a runqueue older than five seconds as unavailable', () => {
    const parsed = parseMachineStatusFile({
      memPct: 1,
      cpuPct: 2,
      diskPct: 3,
      load: [1, 2, 3],
      cycleMinutes: null,
      diskWaitProcessCount: null,
      swapUsedPercent: null,
      capturedAt: '2026-12-28T08:38:00.000Z',
      runqueue: {
        epochSeconds: Date.parse('2026-12-28T08:37:54.999Z') / 1000,
        minPerCpu: 0,
        avgPerCpu: 1,
      },
    });

    expect(
      formatMachineStatusLines(
        parsed,
        null,
        Date.parse('2026-12-28T08:38:00.000Z'),
      )[1],
    ).toContain(' -  - ');
  });
});
