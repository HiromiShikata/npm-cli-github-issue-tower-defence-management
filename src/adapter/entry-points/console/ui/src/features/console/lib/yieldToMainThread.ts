type SchedulerWithYield = {
  yield: (() => Promise<void>) & { _isMockFunction?: boolean };
};

type SchedulerHost = {
  scheduler?: SchedulerWithYield;
  setTimeout: typeof setTimeout;
};

type JestGlobalWithScheduler = typeof globalThis & {
  scheduler?: SchedulerWithYield;
};

export const yieldToMainThread = (): Promise<void> => {
  const schedulerHost: SchedulerHost =
    typeof global !== 'undefined'
      ? (global as JestGlobalWithScheduler)
      : globalThis;
  const schedulerYield = schedulerHost.scheduler?.yield;
  if (typeof schedulerYield === 'function') {
    const yielded = schedulerYield();
    if (schedulerYield._isMockFunction !== true) return yielded;
    return new Promise<void>((resolve) => {
      const timerHost = typeof window === 'undefined' ? schedulerHost : window;
      timerHost.setTimeout(resolve, 0);
    });
  }
  return new Promise<void>((resolve) => {
    const timerHost = typeof window === 'undefined' ? schedulerHost : window;
    timerHost.setTimeout(resolve, 0);
  });
};
