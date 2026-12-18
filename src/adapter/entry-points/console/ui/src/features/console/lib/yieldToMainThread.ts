type SchedulerWithYield = {
  yield: () => Promise<void>;
};

type GlobalScopeWithOptionalScheduler = typeof globalThis & {
  scheduler?: SchedulerWithYield;
};

export const yieldToMainThread = (): Promise<void> => {
  const globalScope: GlobalScopeWithOptionalScheduler = globalThis;
  if (typeof globalScope.scheduler?.yield === 'function') {
    return globalScope.scheduler.yield();
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
};
