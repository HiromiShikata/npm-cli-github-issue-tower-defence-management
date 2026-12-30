import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const START_TIME = new Date('2026-11-29T00:00:00.000Z');

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve();
    }
  });
};

const advanceMs = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
};

const renderConnectivity = (options: {
  probeOnline: jest.Mock<Promise<void>, []>;
  onOnline?: () => void;
  hasUnsentActions: jest.Mock<boolean, []>;
}) =>
  renderHook(() =>
    useConsoleConnectivity(
      Object.assign(
        {
          probeOnline: options.probeOnline,
          onOnline: options.onOnline ?? jest.fn(),
        },
        { hasUnsentActions: options.hasUnsentActions },
      ),
    ),
  );

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(START_TIME);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useConsoleConnectivity unsent-action re-checks', () => {
  it('re-checks within 30 seconds for every repeated failed probe while actions are unsent', async () => {
    const probeOnline = jest.fn(() =>
      Promise.reject(new Error('console server unreachable')),
    );
    const hasUnsentActions = jest.fn(() => true);
    const { result } = renderConnectivity({
      probeOnline,
      hasUnsentActions,
    });

    act(() => {
      result.current.reportOffline();
    });

    const probeStartedAt: number[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await advanceMs(30_000);
      probeStartedAt.push(Date.now());
      expect(probeOnline).toHaveBeenCalledTimes(attempt + 1);
      if (attempt > 0) {
        expect(
          probeStartedAt[attempt] - probeStartedAt[attempt - 1],
        ).toBeLessThanOrEqual(30_000);
      }
    }
  });

  it('reports online and delivers every queued payload in order after a successful re-check', async () => {
    const originals = [
      { id: 'first', body: { title: 'First payload' } },
      { id: 'second', body: { title: 'Second payload' } },
      { id: 'third', body: { title: 'Third payload' } },
    ];
    const delivered: typeof originals = [];
    let attempt = 0;
    const probeOnline = jest.fn(() => {
      attempt += 1;
      return attempt < 3
        ? Promise.reject(new Error('console server unreachable'))
        : Promise.resolve();
    });
    const hasUnsentActions = jest.fn(() => true);
    const onOnline = jest.fn(() => {
      delivered.push(...originals);
    });
    const { result } = renderConnectivity({
      probeOnline,
      onOnline,
      hasUnsentActions,
    });

    act(() => {
      result.current.reportOffline();
    });
    await advanceMs(30_000);
    await advanceMs(30_000);
    await advanceMs(30_000);

    expect(result.current.isOnline).toBe(true);
    expect(delivered).toEqual(originals);
    expect(onOnline).toHaveBeenCalledTimes(1);
  });

  it('uses the same backoff as without unsent actions after they become empty during the offline wait', async () => {
    let unsent = true;
    const probeOnline = jest.fn(() =>
      Promise.reject(new Error('console server unreachable')),
    );
    const referenceProbeOnline = jest.fn(() =>
      Promise.reject(new Error('console server unreachable')),
    );
    const hasUnsentActions = jest.fn(() => unsent);
    const referenceHasUnsentActions = jest.fn(() => false);
    const { result } = renderConnectivity({
      probeOnline,
      hasUnsentActions,
    });
    const { result: referenceResult } = renderConnectivity({
      probeOnline: referenceProbeOnline,
      hasUnsentActions: referenceHasUnsentActions,
    });

    act(() => {
      result.current.reportOffline();
      referenceResult.current.reportOffline();
    });
    await advanceMs(30_000);
    expect(probeOnline).toHaveBeenCalledTimes(1);
    expect(referenceProbeOnline).toHaveBeenCalledTimes(0);
    unsent = false;
    const failedProbeAt = Date.now();
    await advanceMs(30_000);
    act(() => {
      referenceResult.current.checkNow();
    });
    await settle();

    const nextCheckAt = result.current.nextCheckAt;
    const referenceNextCheckAt = referenceResult.current.nextCheckAt;

    expect(probeOnline).toHaveBeenCalledTimes(2);
    expect(referenceProbeOnline).toHaveBeenCalledTimes(2);
    expect(nextCheckAt).toBe(referenceNextCheckAt);
    expect(Date.parse(nextCheckAt ?? '') - failedProbeAt).toBeGreaterThan(
      30_000,
    );
  });

  it('keeps the normal 1, 2, 4, 8, 16, 32, 64 and 120 minute sequence without unsent actions', async () => {
    const probeOnline = jest.fn(() =>
      Promise.reject(new Error('console server unreachable')),
    );
    const hasUnsentActions = jest.fn(() => false);
    const { result } = renderConnectivity({
      probeOnline,
      hasUnsentActions,
    });
    const intervalsMinutes = [1, 2, 4, 8, 16, 32, 64, 120];

    act(() => {
      result.current.reportOffline();
    });
    for (const minutes of intervalsMinutes) {
      expect(result.current.nextCheckAt).toBe(
        new Date(Date.now() + minutes * MINUTE_MS).toISOString(),
      );
      await advanceMs(minutes * MINUTE_MS);
    }

    expect(probeOnline).toHaveBeenCalledTimes(intervalsMinutes.length);
    expect(hasUnsentActions.mock.calls.length).toBeGreaterThanOrEqual(
      intervalsMinutes.length,
    );
  });
});
