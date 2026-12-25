export const startConsoleStatusLabelSync = (input: {
  intervalMs: number;
  listTargets: () => Promise<readonly string[]>;
  runForTarget: (target: string) => Promise<void>;
  onError: (target: string, error: unknown) => void;
}): (() => void) => {
  let stopped = false;
  const targetsInFlight = new Set<string>();

  const runTarget = async (target: string): Promise<void> => {
    try {
      await input.runForTarget(target);
    } catch (error) {
      input.onError(target, error);
    } finally {
      targetsInFlight.delete(target);
    }
  };

  const tick = async (): Promise<void> => {
    let targets: readonly string[];
    try {
      targets = await input.listTargets();
    } catch (error) {
      input.onError('', error);
      return;
    }
    if (stopped) {
      return;
    }
    for (const target of targets) {
      if (targetsInFlight.has(target)) {
        continue;
      }
      targetsInFlight.add(target);
      void runTarget(target);
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, input.intervalMs);
  timer.unref();
  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
};
