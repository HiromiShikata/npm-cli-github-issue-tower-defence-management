import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

const LOCAL_COPY_SERVED_EVENT = 'console-local-copy-served';

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  });
};

const dispatchLocalCopyServed = (): void => {
  window.dispatchEvent(new Event(LOCAL_COPY_SERVED_EVENT));
};

describe('useConsoleConnectivity saved-copy probes', () => {
  let originalOnlineDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    jest.useFakeTimers();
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
    jest.useRealTimers();
  });

  it('starts offline when navigator.onLine is false without probing or calling onOnline', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const probeOnline = jest.fn(() => Promise.resolve());
    const onOnline = jest.fn();

    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    expect({
      isOnline: result.current.isOnline,
      probeCalls: probeOnline.mock.calls.length,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({ isOnline: false, probeCalls: 0, onOnlineCalls: 0 });
  });

  it.each([
    {
      name: 'rejects and records the probe error',
      setup: () => undefined,
      probeResult: () => Promise.reject(new Error('probe failed')),
      expected: {
        isOnline: false,
        onOnlineCalls: 0,
        lastProbeError: 'probe failed',
      },
    },
    {
      name: 'resolves while offline and calls onOnline once',
      setup: () => {
        Object.defineProperty(navigator, 'onLine', {
          configurable: true,
          value: false,
        });
      },
      probeResult: () => Promise.resolve(),
      expected: { isOnline: true, onOnlineCalls: 1, lastProbeError: null },
    },
  ])(
    '$name after a saved copy is served',
    async ({ setup, probeResult, expected }) => {
      setup();
      const probeOnline = jest.fn(probeResult);
      const onOnline = jest.fn();
      const { result } = renderHook(() =>
        useConsoleConnectivity({ probeOnline, onOnline }),
      );

      act(dispatchLocalCopyServed);
      await settle();

      expect({
        isOnline: result.current.isOnline,
        onOnlineCalls: onOnline.mock.calls.length,
        lastProbeError: result.current.lastProbeError,
      }).toEqual(expected);
    },
  );

  it('does not start more than one probe for saved-copy events while a probe is pending', async () => {
    let resolveProbe = (): void => undefined;
    const probeOnline = jest.fn(
      () => new Promise<void>((resolve) => (resolveProbe = resolve)),
    );
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline: jest.fn() }),
    );

    act(() => {
      dispatchLocalCopyServed();
      dispatchLocalCopyServed();
      dispatchLocalCopyServed();
    });
    expect(probeOnline).toHaveBeenCalledTimes(1);

    act(resolveProbe);
    await settle();
    expect(result.current.isOnline).toBe(true);
  });

  it('probes immediately on an online event while offline and reports recovery', async () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const probeOnline = jest.fn(() => Promise.resolve());
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    act(() => window.dispatchEvent(new Event('online')));
    expect(probeOnline).toHaveBeenCalledTimes(1);
    await settle();

    expect({
      isOnline: result.current.isOnline,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: true,
      onOnlineCalls: 1,
    });
  });

  it('starts online without probing or calling onOnline when navigator.onLine is true', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    const probeOnline = jest.fn(() => Promise.resolve());
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    expect({
      isOnline: result.current.isOnline,
      probeCalls: probeOnline.mock.calls.length,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: true,
      probeCalls: 0,
      onOnlineCalls: 0,
    });
  });

  it.each([
    {
      name: 'rejects',
      probeResult: () => Promise.reject(new Error('network down')),
      expectedOnline: false,
      expectedError: 'network down',
    },
    {
      name: 'resolves',
      probeResult: () => Promise.resolve(),
      expectedOnline: true,
      expectedError: null,
    },
  ])(
    'reportNetworkFailure keeps the online state correct when the probe $name',
    async ({ probeResult, expectedOnline, expectedError }) => {
      const probeOnline = jest.fn(probeResult);
      const onOnline = jest.fn();
      const { result } = renderHook(() =>
        useConsoleConnectivity({ probeOnline, onOnline }),
      );

      await act(async () => {
        await expect(result.current.reportNetworkFailure()).resolves.toBe(
          expectedOnline,
        );
      });
      expect({
        isOnline: result.current.isOnline,
        lastProbeError: result.current.lastProbeError,
        onOnlineCalls: onOnline.mock.calls.length,
      }).toEqual({
        isOnline: expectedOnline,
        lastProbeError: expectedError,
        onOnlineCalls: 0,
      });
    },
  );

  it('probes once on a saved-copy event while online and stays online when the server answers', async () => {
    const probeOnline = jest.fn(() => Promise.resolve());
    const onOnline = jest.fn();
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline }),
    );

    act(dispatchLocalCopyServed);
    await settle();

    expect({
      isOnline: result.current.isOnline,
      probeCalls: probeOnline.mock.calls.length,
      onOnlineCalls: onOnline.mock.calls.length,
    }).toEqual({
      isOnline: true,
      probeCalls: 1,
      onOnlineCalls: 0,
    });
  });
});
