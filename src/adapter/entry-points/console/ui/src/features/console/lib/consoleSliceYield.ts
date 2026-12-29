export const createSliceYield = (options: {
  budgetMs: number;
  now: () => number;
  yieldNow: () => Promise<void>;
}): (() => Promise<void>) => {
  let lastYieldFinishedAt = options.now();
  let pendingYield: Promise<void> | null = null;
  let pendingYieldCallers = 0;
  return async (): Promise<void> => {
    if (pendingYield !== null) {
      pendingYieldCallers += 1;
      await pendingYield;
      return;
    }
    if (options.now() - lastYieldFinishedAt < options.budgetMs) return;
    pendingYieldCallers = 1;
    pendingYield = options.yieldNow().finally(() => {
      lastYieldFinishedAt = options.now();
      pendingYield = null;
      pendingYieldCallers = 0;
    });
    await Promise.resolve();
    if (pendingYieldCallers > 1) await pendingYield;
  };
};
