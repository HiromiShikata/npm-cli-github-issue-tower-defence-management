import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

const MINUTE_MS = 60 * 1000;
const START_TIME = new Date('2026-11-29T00:00:00.000Z');

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(START_TIME);
});

afterEach(() => {
  jest.useRealTimers();
});

it.each([
  {
    name: 'online console receives the browser offline event',
    run: (): void => {
      const onOnline = jest.fn();
      const probeOnline = jest.fn(
        () => new Promise<void>(() => undefined),
      );
      const { result } = renderHook(() =>
        useConsoleConnectivity({ probeOnline, onOnline }),
      );

      act(() => {
        window.dispatchEvent(new Event('offline'));
      });

      expect(result.current.isOnline).toBe(false);
      expect(result.current.nextCheckAt).toBe(
        new Date(START_TIME.getTime() + MINUTE_MS).toISOString(),
      );
      expect(onOnline).not.toHaveBeenCalled();
    },
  },
  {
    name: 'offline console ignores a repeated browser offline event',
    run: (): void => {
      const onOnline = jest.fn();
      const probeOnline = jest.fn(
        () => new Promise<void>(() => undefined),
      );
      const { result } = renderHook(() =>
        useConsoleConnectivity({ probeOnline, onOnline }),
      );

      act(() => {
        result.current.reportOffline();
      });
      const nextCheckAtAfterFirstOffline = result.current.nextCheckAt;

      act(() => {
        window.dispatchEvent(new Event('offline'));
      });

      expect(result.current.isOnline).toBe(false);
      expect(result.current.nextCheckAt).toBe(nextCheckAtAfterFirstOffline);
      expect(onOnline).not.toHaveBeenCalled();
    },
  },
])('$name', ({ run }) => {
  run();
});
