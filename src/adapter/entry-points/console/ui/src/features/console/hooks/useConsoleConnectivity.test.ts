import { act, renderHook } from '@testing-library/react';
import {
  CONSOLE_CONNECTIVITY_PROBE_TIMEOUT_MS,
  probeConsoleOnline,
  useConsoleConnectivity,
} from './useConsoleConnectivity';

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

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve();
    }
  });
};

const advanceMinutes = async (minutes: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(minutes * MINUTE_MS);
  });
  await settle();
};

describe('useConsoleConnectivity', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START_TIME);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('starts online and sends no probe at mount, so the startup flush is the first request', async () => {
    const { probe } = createControlledProbe();
    const onOnline = jest.fn();

    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );
    await settle();

    expect({
      isOnline: result.current.isOnline,
      nextCheckAt: result.current.nextCheckAt,
      probeCalls: probe.mock.calls.length,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: true,
      nextCheckAt: null,
      probeCalls: 0,
      onOnlineCalls: 0,
    });
  });

  it('goes offline when reportOffline is called, with the first check 1 minute later and no immediate probe', async () => {
    const { probe } = createControlledProbe();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );

    act(() => {
      result.current.reportOffline();
    });

    expect({
      isOnline: result.current.isOnline,
      nextCheckAt: result.current.nextCheckAt,
      probeCalls: probe.mock.calls.length,
    }).toEqual({
      isOnline: false,
      nextCheckAt: new Date(START_TIME.getTime() + 1 * MINUTE_MS).toISOString(),
      probeCalls: 0,
    });
  });

  it('checks again after 1, 2, 4, 8, 16, 32, 64 minutes and then every 120 minutes while offline', async () => {
    const { probe } = createControlledProbe();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );
    act(() => {
      result.current.reportOffline();
    });

    const intervalsMinutes = [1, 2, 4, 8, 16, 32, 64, 120, 120];
    const probesPerInterval: number[] = [];
    for (const minutes of intervalsMinutes) {
      const expectedNext = new Date(
        Date.now() + minutes * MINUTE_MS,
      ).toISOString();
      expect(result.current.nextCheckAt).toBe(expectedNext);
      const callsBefore = probe.mock.calls.length;
      await advanceMinutes(minutes);
      probesPerInterval.push(probe.mock.calls.length - callsBefore);
    }
    expect(probesPerInterval).toEqual(intervalsMinutes.map(() => 1));
  });

  it('becomes online at the next successful probe, calls onOnline once, and restarts the backoff at 1 minute on the next outage', async () => {
    const { state, probe } = createControlledProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );
    act(() => {
      result.current.reportOffline();
    });
    await advanceMinutes(1);
    await advanceMinutes(2);
    expect(result.current.isOnline).toBe(false);

    state.online = true;
    await advanceMinutes(4);
    expect({
      isOnline: result.current.isOnline,
      onOnlineCalls: onOnline.mock.calls.length,
      nextCheckAt: result.current.nextCheckAt,
      lastOnlineAt: result.current.lastOnlineAt,
    }).toEqual({
      isOnline: true,
      onOnlineCalls: 1,
      nextCheckAt: null,
      lastOnlineAt: new Date(Date.now()).toISOString(),
    });

    state.online = false;
    act(() => {
      result.current.reportOffline();
    });
    expect(result.current.nextCheckAt).toBe(
      new Date(Date.now() + 1 * MINUTE_MS).toISOString(),
    );
  });

  it('does not restart the backoff when reportOffline is called again while already offline', async () => {
    const { probe } = createControlledProbe();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );
    act(() => {
      result.current.reportOffline();
    });
    await advanceMinutes(1);
    const nextBefore = result.current.nextCheckAt;

    act(() => {
      result.current.reportOffline();
    });

    expect(result.current.nextCheckAt).toBe(nextBefore);
  });

  it('ends the offline state on reportOnline without probing or calling onOnline, and cancels the pending check', async () => {
    const { probe } = createControlledProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );
    act(() => {
      result.current.reportOffline();
    });

    act(() => {
      result.current.reportOnline();
    });
    await advanceMinutes(200);

    expect({
      isOnline: result.current.isOnline,
      nextCheckAt: result.current.nextCheckAt,
      probeCalls: probe.mock.calls.length,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: true,
      nextCheckAt: null,
      probeCalls: 0,
      onOnlineCalls: 0,
    });
  });

  it('fails a probe that gets no response within the timeout, so recovery keeps its schedule', async () => {
    jest.useRealTimers();
    jest.useFakeTimers();
    global.fetch = jest.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    ) as unknown as typeof fetch;

    const probe = probeConsoleOnline();
    jest.advanceTimersByTime(CONSOLE_CONNECTIVITY_PROBE_TIMEOUT_MS);

    await expect(probe).rejects.toThrow();
  });

  it('records the last online time at mount when the browser reports online, and keeps the stored time across a remount', () => {
    localStorage.removeItem('console-last-online-at');
    const { probe } = createControlledProbe();
    const first = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );
    expect(first.result.current.lastOnlineAt).toBe(START_TIME.toISOString());
    first.unmount();

    const second = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
    );
    expect(second.result.current.lastOnlineAt).toBe(START_TIME.toISOString());
  });

  it('ends the offline state and calls onOnline when a console request succeeds, without waiting for the scheduled probe', async () => {
    const { probe } = createControlledProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );
    act(() => {
      result.current.reportOffline();
    });
    expect(result.current.isOnline).toBe(false);

    act(() => {
      window.dispatchEvent(new Event('console-server-reachable'));
    });

    expect({
      isOnline: result.current.isOnline,
      onOnlineCalls: onOnline.mock.calls.length,
      probeCalls: probe.mock.calls.length,
    }).toEqual({ isOnline: true, onOnlineCalls: 1, probeCalls: 0 });
  });
});

describe('useConsoleConnectivity concurrent resume checks', () => {
  it('does not let an older successful probe restore connectivity after a newer probe fails', async () => {
    const probes: Array<{
      resolve: () => void;
      reject: (error: Error) => void;
    }> = [];
    const onOnline = jest.fn();
    const probeOnline = jest.fn(
      () =>
        new Promise<void>((resolve, reject) =>
          probes.push({ resolve, reject }),
        ),
    );
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );
    act(() => result.current.reportOffline());
    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      probes[1]?.reject(new Error('newer failure'));
      await Promise.resolve();
      probes[0]?.resolve();
      await Promise.resolve();
    });
    expect(result.current.isOnline).toBe(false);
    expect(onOnline).not.toHaveBeenCalled();
  });

  it('does not let an older failed probe overwrite a later successful probe', async () => {
    const probes: Array<{
      resolve: () => void;
      reject: (error: Error) => void;
    }> = [];
    const probeOnline = jest.fn(
      () =>
        new Promise<void>((resolve, reject) =>
          probes.push({ resolve, reject }),
        ),
    );
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline: jest.fn() }),
    );
    act(() => result.current.reportOffline());
    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      probes[1]?.resolve();
      await Promise.resolve();
      probes[0]?.reject(new Error('stale failure'));
      await Promise.resolve();
    });
    expect(result.current.isOnline).toBe(true);
  });
});
