import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const START_TIME = new Date('2026-11-29T00:00:00.000Z');

type PendingProbe = {
  resolve: () => void;
  reject: (cause: Error) => void;
};

const createDeferredProbe = () => {
  const pending: PendingProbe[] = [];
  const probe = jest.fn(
    (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return { probe, pending };
};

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

const dispatchBrowserOnline = async (): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  await settle();
};

const rejectProbe = async (
  pending: PendingProbe[],
  index: number,
  cause: Error,
): Promise<void> => {
  await act(async () => {
    pending[index].reject(cause);
  });
  await settle();
};

const resolveProbe = async (
  pending: PendingProbe[],
  index: number,
): Promise<void> => {
  await act(async () => {
    pending[index]?.resolve();
  });
  await settle();
};

describe('useConsoleConnectivity browser online event', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START_TIME);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('checks again 3 seconds after a failed probe started by the browser online event', async () => {
    const { probe, pending } = createDeferredProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );

    await act(async () => {
      result.current.reportOffline();
    });
    await advanceMs(2 * SECOND_MS);
    await dispatchBrowserOnline();
    await advanceMs(5 * SECOND_MS);
    const failedAt = START_TIME.getTime() + 7 * SECOND_MS;
    await rejectProbe(pending, 0, new Error('console server unreachable'));

    expect({
      isOnline: result.current.isOnline,
      nextCheckAt: result.current.nextCheckAt,
      probeCalls: probe.mock.calls.length,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: false,
      nextCheckAt: new Date(failedAt + 3 * SECOND_MS).toISOString(),
      probeCalls: 1,
      onOnlineCalls: 0,
    });
  });

  it('becomes online and calls onOnline once when the re-check after the browser online event succeeds', async () => {
    const { probe, pending } = createDeferredProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );

    await act(async () => {
      result.current.reportOffline();
    });
    await advanceMs(2 * SECOND_MS);
    await dispatchBrowserOnline();
    await advanceMs(5 * SECOND_MS);
    await rejectProbe(pending, 0, new Error('console server unreachable'));
    await advanceMs(3 * SECOND_MS);
    await resolveProbe(pending, 1);

    expect({
      isOnline: result.current.isOnline,
      nextCheckAt: result.current.nextCheckAt,
      probeCalls: probe.mock.calls.length,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: true,
      nextCheckAt: null,
      probeCalls: 2,
      onOnlineCalls: 1,
    });
  });

  it('applies the existing backoff when the probe fails more than a minute after the browser online event', async () => {
    const { probe, pending } = createDeferredProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );

    await act(async () => {
      result.current.reportOffline();
    });
    await advanceMs(2 * SECOND_MS);
    await dispatchBrowserOnline();
    await advanceMs(MINUTE_MS + SECOND_MS);
    const failedAt = START_TIME.getTime() + 63 * SECOND_MS;
    await rejectProbe(pending, 1, new Error('console server unreachable'));

    const nextCheckAt = result.current.nextCheckAt;
    const delayMs =
      nextCheckAt === null ? null : Date.parse(nextCheckAt) - failedAt;

    expect({
      isOnline: result.current.isOnline,
      delayAtLeastOneMinute: delayMs !== null && delayMs >= MINUTE_MS,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: false,
      delayAtLeastOneMinute: true,
      onOnlineCalls: 0,
    });
  });

  it('continues the outage backoff from before the browser online window, not from the failures inside it', async () => {
    const { probe, pending } = createDeferredProbe();
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline: probe, onOnline }),
    );

    await act(async () => {
      result.current.reportOffline();
    });
    await advanceMs(2 * SECOND_MS);
    await dispatchBrowserOnline();
    const failuresInWindow = 20;
    for (let attempt = 0; attempt < failuresInWindow; attempt += 1) {
      await rejectProbe(
        pending,
        pending.length - 1,
        new Error('console server unreachable'),
      );
      await advanceMs(3 * SECOND_MS);
    }
    await advanceMs(SECOND_MS);
    const failedAt = START_TIME.getTime() + 63 * SECOND_MS;
    await rejectProbe(
      pending,
      pending.length - 1,
      new Error('console server unreachable'),
    );

    const nextCheckAt = result.current.nextCheckAt;
    const delayMs =
      nextCheckAt === null ? null : Date.parse(nextCheckAt) - failedAt;

    expect({
      isOnline: result.current.isOnline,
      delayMs,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: false,
      delayMs: 2 * MINUTE_MS,
      onOnlineCalls: 0,
    });
  });
});
