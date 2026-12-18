type SchedulerWithYield = {
  yield?: () => Promise<void>;
};

type GlobalScopeWithOptionalScheduler = typeof globalThis & {
  scheduler?: SchedulerWithYield;
};

export const yieldToMainThread = (): Promise<void> => {
  const globalScope: GlobalScopeWithOptionalScheduler = globalThis;
  const schedulerYield = globalScope.scheduler?.yield;
  if (typeof schedulerYield === 'function') {
    return schedulerYield();
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
};
