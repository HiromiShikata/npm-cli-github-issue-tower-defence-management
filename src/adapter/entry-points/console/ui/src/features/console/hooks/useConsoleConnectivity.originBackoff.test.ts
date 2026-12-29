import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const BROWSER_SETTLE_MS = MINUTE_MS;
const BROWSER_RECHECK_MS = 3 * SECOND_MS;

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve();
    }
  });
};

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
};

describe('useConsoleConnectivity backoff without unsent operations', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-29T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps the origin backoff after the browser online event and failed checks during the first minute', async () => {
    const probeOnline = jest.fn(() =>
      Promise.reject(new Error('console server unreachable')),
    );
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline: jest.fn() }),
    );

    act(() => {
      result.current.reportOffline();
      window.dispatchEvent(new Event('online'));
    });
    await settle();

    const probeStartedAt: number[] = [];
    const scheduledIntervalsMs: number[] = [];
    for (let attempt = 0; attempt < 21; attempt += 1) {
      await advance(attempt === 0 ? 0 : BROWSER_RECHECK_MS);
      probeStartedAt.push(Date.now());
      expect(probeOnline).toHaveBeenCalledTimes(attempt + 1);
      scheduledIntervalsMs.push(
        Date.parse(result.current.nextCheckAt ?? '') - Date.now(),
      );
    }

    const intervalsDuringBrowserSettle = probeStartedAt
      .slice(1)
      .map((startedAt, index) => startedAt - probeStartedAt[index]);
    expect(intervalsDuringBrowserSettle).toEqual(
      Array.from({ length: 20 }, () => BROWSER_RECHECK_MS),
    );

    await advance(2 * BROWSER_SETTLE_MS);
    expect(probeOnline.mock.calls.length).toBeGreaterThanOrEqual(21);
    scheduledIntervalsMs.push(
      Date.parse(result.current.nextCheckAt ?? '') - Date.now(),
    );
    expect(scheduledIntervalsMs).toEqual([
      ...Array.from({ length: 20 }, () => BROWSER_RECHECK_MS),
      2 * MINUTE_MS,
      4 * MINUTE_MS,
    ]);
  });
});
