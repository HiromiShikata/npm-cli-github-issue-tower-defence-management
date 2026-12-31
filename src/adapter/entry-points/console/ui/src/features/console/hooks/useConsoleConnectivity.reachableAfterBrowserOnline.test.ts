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

it('restores connectivity from a request started by the browser online event', async () => {
  let requestStartedAt: number | undefined;
  window.addEventListener('online', () => {
    requestStartedAt = performance.now();
  });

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

  act(() => {
    result.current.reportOffline(new Error('offline'));
  });

  await act(async () => {
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(1);
    rejectProbe(new Error('offline'));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(requestStartedAt).toEqual(expect.any(Number));
  expect(result.current.isOnline).toBe(false);

  act(() => {
    window.dispatchEvent(
      new CustomEvent(CONSOLE_SERVER_REACHABLE_EVENT, {
        detail: { requestStartedAt },
      }),
    );
  });

  expect(result.current.isOnline).toBe(true);
  expect(onOnline).toHaveBeenCalledTimes(1);
});

it('keeps a request started before the browser online event stale', async () => {
  const requestStartedAt = performance.now();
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

  act(() => {
    jest.advanceTimersByTime(1);
  });
  await act(async () => {
    const reportNetworkFailurePromise = result.current.reportNetworkFailure();
    rejectProbe(new Error('offline'));
    await reportNetworkFailurePromise;
  });
  act(() => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(
      new CustomEvent(CONSOLE_SERVER_REACHABLE_EVENT, {
        detail: { requestStartedAt },
      }),
    );
  });

  expect(result.current.isOnline).toBe(false);
  expect(onOnline).not.toHaveBeenCalled();
});

it('keeps a request started before a later browser offline event stale', async () => {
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

  await act(async () => {
    const reportNetworkFailurePromise = result.current.reportNetworkFailure();
    rejectProbe(new Error('offline'));
    await reportNetworkFailurePromise;
  });

  let requestStartedAt: number | undefined;
  act(() => {
    requestStartedAt = performance.now();
    jest.advanceTimersByTime(1);
    window.dispatchEvent(new Event('offline'));
  });
  act(() => {
    window.dispatchEvent(
      new CustomEvent(CONSOLE_SERVER_REACHABLE_EVENT, {
        detail: { requestStartedAt },
      }),
    );
  });

  expect(result.current.isOnline).toBe(false);
  expect(onOnline).not.toHaveBeenCalled();
});
