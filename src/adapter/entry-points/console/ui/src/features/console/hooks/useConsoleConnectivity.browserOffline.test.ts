import { act, renderHook } from '@testing-library/react';
import { CONSOLE_SERVER_REACHABLE_EVENT } from '../lib/consoleApi';
import { useConsoleConnectivity } from './useConsoleConnectivity';

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

const MINUTE_MS = 60 * 1000;
const START_TIME = new Date('2026-11-29T00:00:00.000Z');

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve();
    }
  });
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
    name: 'online console receives the browser offline event',
    run: (): void => {
      const onOnline = jest.fn();
      const probeOnline = jest.fn(() => new Promise<void>(() => undefined));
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
      const probeOnline = jest.fn(() => new Promise<void>(() => undefined));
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

describe('browser offline state guards late connectivity reports', () => {
  let originalOnlineDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalOnlineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine',
    );
  });

  afterEach(() => {
    if (originalOnlineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnlineDescriptor);
    } else {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: true,
      });
    }
  });

  it('keeps the console offline when a server-reachable announcement follows the browser offline event', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const onOnline = jest.fn();
    const probeOnline = jest.fn(() => new Promise<void>(() => undefined));
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    act(() => {
      window.dispatchEvent(new Event(CONSOLE_SERVER_REACHABLE_EVENT));
    });

    expect(result.current.isOnline).toBe(false);
    expect(onOnline).not.toHaveBeenCalled();
  });

  it('keeps the console offline when a successful network-failure probe follows the browser offline event', async () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const onOnline = jest.fn();
    const probeOnline = jest.fn(() => Promise.resolve());
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    await act(async () => {
      await result.current.reportNetworkFailure();
    });

    expect(result.current.isOnline).toBe(false);
    expect(onOnline).not.toHaveBeenCalled();
  });

  it('allows a server-reachable announcement to restore an offline console while navigator is online', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    const onOnline = jest.fn();
    const probeOnline = jest.fn(() => new Promise<void>(() => undefined));
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    act(() => {
      window.dispatchEvent(new Event(CONSOLE_SERVER_REACHABLE_EVENT));
    });

    expect(result.current.isOnline).toBe(true);
    expect(onOnline).toHaveBeenCalledTimes(1);
  });

  it('restores an offline console after the scheduled probe succeeds', async () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const onOnline = jest.fn();
    const probeOnline = jest.fn(() => Promise.resolve());
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    await act(async () => {
      jest.advanceTimersByTime(MINUTE_MS);
      await Promise.resolve();
    });
    await settle();

    expect(result.current.isOnline).toBe(true);
    expect(onOnline).toHaveBeenCalledTimes(1);
  });
});
