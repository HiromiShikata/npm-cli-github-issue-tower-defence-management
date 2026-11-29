import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

const MINUTE_MS = 60 * 1000;
const START_TIME = new Date('2026-11-29T00:00:00.000Z');

const createControlledProbe = () => {
  const state = { online: false };
  const probe = jest.fn(() =>
    state.online
      ? Promise.resolve()
      : Promise.reject(new Error('console server unreachable')),
  );
  return { state, probe };
};

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
  });
};

const advanceMinutes = async (minutes: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(minutes * MINUTE_MS);
  });
  await flush();
};

describe('useConsoleConnectivity', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START_TIME);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('confirms online at mount, records the last online time and calls onOnline', async () => {
    const { state, probe } = createControlledProbe();
    state.online = true;
    const onOnline = jest.fn();

    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );
    await flush();

    expect({
      isOnline: result.current.isOnline,
      lastOnlineAt: result.current.lastOnlineAt,
      nextCheckAt: result.current.nextCheckAt,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: true,
      lastOnlineAt: '2026-11-29T00:00:00.000Z',
      nextCheckAt: null,
      onOnlineCalls: 1,
    });
  });

  it('checks again after 1, 2, 4, 8, 16, 32, 64 minutes and then every 120 minutes while offline', async () => {
    const { probe } = createControlledProbe();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );
    await flush();
    expect(result.current.isOnline).toBe(false);

    const intervalsMinutes = [1, 2, 4, 8, 16, 32, 64, 120, 120];
    const checkTimes: number[] = [];
    for (const minutes of intervalsMinutes) {
      const expectedNext = new Date(
        Date.now() + minutes * MINUTE_MS,
      ).toISOString();
      expect(result.current.nextCheckAt).toBe(expectedNext);
      const callsBefore = probe.mock.calls.length;
      await advanceMinutes(minutes);
      checkTimes.push(probe.mock.calls.length - callsBefore);
    }
    expect(checkTimes).toEqual(intervalsMinutes.map(() => 1));
  });

  it('becomes online at the next successful check, calls onOnline, and restarts the backoff at 1 minute on the next outage', async () => {
    const { state, probe } = createControlledProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );
    await flush();
    await advanceMinutes(1);
    await advanceMinutes(2);
    expect(result.current.isOnline).toBe(false);

    state.online = true;
    await advanceMinutes(4);
    expect({
      isOnline: result.current.isOnline,
      onOnlineCalls: onOnline.mock.calls.length,
      nextCheckAt: result.current.nextCheckAt,
    }).toEqual({ isOnline: true, onOnlineCalls: 1, nextCheckAt: null });

    state.online = false;
    act(() => {
      result.current.reportOffline();
    });
    expect(result.current.nextCheckAt).toBe(
      new Date(Date.now() + 1 * MINUTE_MS).toISOString(),
    );
  });

  it('goes offline when reportOffline is called while online, with the first check 1 minute later and no immediate probe', async () => {
    const { state, probe } = createControlledProbe();
    state.online = true;
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );
    await flush();
    const callsBefore = probe.mock.calls.length;

    act(() => {
      result.current.reportOffline();
    });

    expect({
      isOnline: result.current.isOnline,
      nextCheckAt: result.current.nextCheckAt,
      immediateProbeCalls: probe.mock.calls.length - callsBefore,
    }).toEqual({
      isOnline: false,
      nextCheckAt: new Date(START_TIME.getTime() + 1 * MINUTE_MS).toISOString(),
      immediateProbeCalls: 0,
    });
  });

  it('does not restart the backoff when reportOffline is called again while already offline', async () => {
    const { probe } = createControlledProbe();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );
    await flush();
    await advanceMinutes(1);
    const nextBefore = result.current.nextCheckAt;

    act(() => {
      result.current.reportOffline();
    });

    expect(result.current.nextCheckAt).toBe(nextBefore);
  });
});
