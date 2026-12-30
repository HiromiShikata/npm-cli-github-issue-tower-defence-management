import {
  CONSOLE_STOP_DRAIN_TIMEOUT_MS,
  registerConsoleStopSignalHandlers,
} from './consoleStopSignalHandlers';

type Signal = 'SIGTERM' | 'SIGINT';

type ProcessHandle = {
  on: (signal: Signal, listener: () => void) => unknown;
  exit: (code: number) => unknown;
};

const processHandle = (): ProcessHandle => ({
  on: jest.fn(),
  exit: jest.fn(),
});

const listenersOf = (handle: ProcessHandle): Record<Signal, () => void> => {
  const on = jest.mocked(handle.on);
  const sigterm = on.mock.calls.find(([signal]) => signal === 'SIGTERM');
  const sigint = on.mock.calls.find(([signal]) => signal === 'SIGINT');
  if (sigterm === undefined || sigint === undefined)
    throw new Error('both signal handlers must be registered');
  return { SIGTERM: sigterm[1], SIGINT: sigint[1] };
};

describe('console stop signal handlers', () => {
  it('uses the service-manager-safe drain timeout', () => {
    expect(CONSOLE_STOP_DRAIN_TIMEOUT_MS).toBeLessThan(90000);
    expect(CONSOLE_STOP_DRAIN_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it.each<Signal>(['SIGTERM', 'SIGINT'])(
    'drains and exits successfully on the first %s',
    async (signal) => {
      const handle = processHandle();
      const drain = jest.fn().mockResolvedValue(undefined);
      registerConsoleStopSignalHandlers({ drain, processHandle: handle });

      listenersOf(handle)[signal]();
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(drain).toHaveBeenCalledTimes(1);
      expect(handle.exit).toHaveBeenCalledWith(0);
    },
  );

  it('ignores a repeated signal while the first drain is in progress', async () => {
    const handle = processHandle();
    let releaseDrain: () => void = () => undefined;
    const drain = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseDrain = resolve;
        }),
    );
    registerConsoleStopSignalHandlers({ drain, processHandle: handle });
    const listeners = listenersOf(handle);

    listeners.SIGTERM();
    listeners.SIGINT();
    listeners.SIGTERM();
    releaseDrain();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(drain).toHaveBeenCalledTimes(1);
    expect(handle.exit).toHaveBeenCalledTimes(1);
    expect(handle.exit).toHaveBeenCalledWith(0);
  });

  it('logs a drain rejection and exits with failure', async () => {
    const handle = processHandle();
    const error = new Error('drain failed');
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    const drain = jest.fn().mockRejectedValue(error);
    registerConsoleStopSignalHandlers({ drain, processHandle: handle });

    try {
      listenersOf(handle).SIGTERM();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(drain).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith(error);
      expect(handle.exit).toHaveBeenCalledWith(1);
    } finally {
      consoleError.mockRestore();
    }
  });
});
