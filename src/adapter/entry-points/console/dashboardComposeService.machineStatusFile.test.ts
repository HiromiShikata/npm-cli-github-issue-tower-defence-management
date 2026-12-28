import {
  formatMachineStatusLines,
  ComposeDashboardMachineStatus,
} from '../../../../domain/usecases/dashboard/ComposeDashboardUseCase';
import { parseMachineStatusFile } from './dashboardComposeService';

describe('parseMachineStatusFile', () => {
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
      runqueue: null,
      ioPressureSome60: null,
    });
    expect(() =>
      formatMachineStatusLines(
        parsed as ComposeDashboardMachineStatus,
        null,
        Date.parse('2026-12-28T08:38:00.000Z'),
      ),
    ).not.toThrow();
  });
});
