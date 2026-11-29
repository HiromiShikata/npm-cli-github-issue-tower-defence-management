import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

const MINUTE_MS = 60 * 1000;
const START_TIME = new Date('2026-11-29T00:00:00.000Z');

type Deferred = {
  probe: jest.Mock<Promise<void>, []>;
  rejectProbe: (cause: Error) => void;
};

const createDeferredProbe = (): Deferred => {
  let rejectProbe: (cause: Error) => void = () => undefined;
  const probe = jest.fn(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectProbe = reject;
      }),
  );
  return { probe, rejectProbe: (cause: Error) => rejectProbe(cause) };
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

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(START_TIME);
});

afterEach(() => {
  jest.useRealTimers();
});

it.each([
  {
    name: 'first offline report',
    run: async (): Promise<void> => {
      const { result } = renderHook(() =>
        useConsoleConnectivity({
          probeOnline: jest.fn(() => Promise.reject(new Error('offline'))),
          onOnline: jest.fn(),
        }),
      );

      act(() => {
        result.current.reportOffline();
      });

      expect(result.current.nextCheckAt).toBe(
        new Date(START_TIME.getTime() + MINUTE_MS).toISOString(),
      );
    },
  },
  {
    name: 'offline report during a probe',
    run: async (): Promise<void> => {
      const { probe, rejectProbe } = createDeferredProbe();
      const { result } = renderHook(() =>
        useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
      );

      act(() => {
        result.current.reportOffline();
      });
      await advanceMinutes(1);

      act(() => {
        result.current.reportOffline();
      });

      expect(result.current.nextCheckAt).toBeNull();

      act(() => {
        rejectProbe(new Error('offline'));
      });
      await settle();

      expect(result.current.nextCheckAt).toBe(
        new Date(START_TIME.getTime() + 3 * MINUTE_MS).toISOString(),
      );
    },
  },
  {
    name: 'repeated offline reports during a scheduled re-check',
    run: async (): Promise<void> => {
      const probe = jest.fn(() => Promise.reject(new Error('offline')));
      const { result } = renderHook(() =>
        useConsoleConnectivity({ probeOnline: probe, onOnline: jest.fn() }),
      );

      act(() => {
        result.current.reportOffline();
      });
      await advanceMinutes(0.5);

      const scheduledAfterFirstReport = result.current.nextCheckAt;

      act(() => {
        result.current.reportOffline();
      });

      expect(result.current.nextCheckAt).toBe(scheduledAfterFirstReport);
    },
  },
])('$name', async ({ run }) => {
  await run();
});
