export const createSliceYield = (options: {
  budgetMs: number;
  now: () => number;
  yieldNow: () => Promise<void>;
}): (() => Promise<void>) => {
  let lastYieldFinishedAt = options.now();
  let pendingYield: Promise<void> | null = null;
  return async (): Promise<void> => {
    if (pendingYield !== null) {
      await pendingYield;
      return;
    }
    if (options.now() - lastYieldFinishedAt < options.budgetMs) return;
    pendingYield = options.yieldNow().finally(() => {
      lastYieldFinishedAt = options.now();
      pendingYield = null;
    });
    await pendingYield;
  };
};
