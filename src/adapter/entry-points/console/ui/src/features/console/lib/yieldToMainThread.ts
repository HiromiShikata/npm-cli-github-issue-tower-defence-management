type SchedulerWithYield = {
  yield?: () => Promise<void>;
};

type GlobalScopeWithOptionalScheduler = typeof globalThis & {
  scheduler?: SchedulerWithYield;
};

export const yieldToMainThread = (): Promise<void> => {
  const globalScope: GlobalScopeWithOptionalScheduler = globalThis;
  const scheduler = globalScope.scheduler;
  if (typeof scheduler?.yield === 'function') {
    return scheduler.yield();
  }
  return new Promise<void>((resolve) => globalScope.setTimeout(resolve, 0));
};
