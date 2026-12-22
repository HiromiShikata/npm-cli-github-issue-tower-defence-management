import { act, renderHook } from '@testing-library/react';
import { CONSOLE_SERVER_REACHABLE_EVENT } from '../lib/consoleApi';
import { useConsoleConnectivity } from './useConsoleConnectivity';

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

it.each([
  {
    name: 'keeps the console offline for a stale server-reachable announcement',
    requestStartedAtTiming: 'before' as const,
    expectedOnline: false,
  },
  {
    name: 'restores the console for a current server-reachable announcement',
    requestStartedAtTiming: 'after' as const,
    expectedOnline: true,
  },
  {
    name: 'restores the console when the announcement has no request start time',
    requestStartedAtTiming: 'missing' as const,
    expectedOnline: true,
  },
])('$name', async ({ requestStartedAtTiming, expectedOnline }) => {
  let rejectProbe: (cause: unknown) => void = () => undefined;
  const probeOnline = jest.fn(
    () =>
      new Promise<void>((_, reject) => {
        rejectProbe = reject;
      }),
  );
  const onOnline = jest.fn();
  const { result } = renderHook(() =>
    useConsoleConnectivity({ probeOnline, onOnline }),
  );

  let requestStartedAt: number | undefined;
  if (requestStartedAtTiming === 'before') {
    requestStartedAt = performance.now();
  }

  let reportNetworkFailurePromise!: Promise<boolean>;
  await act(async () => {
    reportNetworkFailurePromise = result.current.reportNetworkFailure();
    jest.advanceTimersByTime(1);
    rejectProbe(new Error('offline'));
    await reportNetworkFailurePromise;
  });
  const offlineObservedAt = performance.now();

  if (requestStartedAtTiming === 'after') {
    jest.advanceTimersByTime(1);
    requestStartedAt = performance.now();
  }

  // Fake timers bracket the request timestamp and offline observation: before is earlier, after is later.
  if (requestStartedAtTiming === 'before') {
    expect(requestStartedAt).toBeLessThan(offlineObservedAt);
  }
  if (requestStartedAtTiming === 'after') {
    expect(requestStartedAt).toBeGreaterThan(offlineObservedAt);
  }

  act(() => {
    const announcement =
      requestStartedAt === undefined
        ? new Event(CONSOLE_SERVER_REACHABLE_EVENT)
        : new CustomEvent(CONSOLE_SERVER_REACHABLE_EVENT, {
            detail: { requestStartedAt },
          });
    window.dispatchEvent(announcement);
  });

  expect(result.current.isOnline).toBe(expectedOnline);
  expect(onOnline).toHaveBeenCalledTimes(expectedOnline ? 1 : 0);
});
