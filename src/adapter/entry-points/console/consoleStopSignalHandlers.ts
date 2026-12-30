export const CONSOLE_STOP_DRAIN_TIMEOUT_MS = 60_000;

export const registerConsoleStopSignalHandlers = (params: {
  drain: () => Promise<void>;
  processHandle: {
    on: (signal: 'SIGTERM' | 'SIGINT', listener: () => void) => unknown;
    exit: (code: number) => unknown;
  };
}): void => {
  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await params.drain();
      params.processHandle.exit(0);
    } catch (error) {
      console.error(error);
      params.processHandle.exit(1);
    }
  };
  const listener = (): void => {
    void stop();
  };
  params.processHandle.on('SIGTERM', listener);
  params.processHandle.on('SIGINT', listener);
};
