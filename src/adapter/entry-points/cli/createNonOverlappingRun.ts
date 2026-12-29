export const createNonOverlappingRun = (
  operation: () => Promise<void>,
): (() => Promise<void>) => {
  let pending = false;
  return async (): Promise<void> => {
    if (pending) return;
    pending = true;
    try {
      await operation();
    } finally {
      pending = false;
    }
  };
};
