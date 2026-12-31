export const createConsoleListsRewriteQueue = (
  rewriteLists: (pjcode: string) => Promise<'wrote' | 'skipped'>,
  options: { log: (message: string) => void } = { log: console.log },
) => {
  const pending = new Map<string, Promise<'wrote' | 'skipped'>>();
  const waiting = new Map<string, Promise<'wrote' | 'skipped'>>();
  const failed = new Set<string>();
  const scheduled = new Map<string, ReturnType<typeof setTimeout>>();
  const failures = new Map<string, number>();
  const enqueue = (pjcode: string): Promise<'wrote' | 'skipped'> => {
    const queued = waiting.get(pjcode);
    if (queued !== undefined) return queued;
    const previous =
      pending.get(pjcode) ?? Promise.resolve<'wrote' | 'skipped'>('skipped');
    const operation = previous
      .catch((): 'skipped' => 'skipped')
      .then(async () => {
        if (waiting.get(pjcode) === operation) waiting.delete(pjcode);
        try {
          const result = await rewriteLists(pjcode);
          failed.delete(pjcode);
          failures.delete(pjcode);
          const timer = scheduled.get(pjcode);
          if (timer !== undefined) clearTimeout(timer);
          scheduled.delete(pjcode);
          return result;
        } catch (error) {
          failed.add(pjcode);
          const count = (failures.get(pjcode) ?? 0) + 1;
          failures.set(pjcode, count);
          const reason = (
            error instanceof Error ? error.message : String(error)
          ).replace(/token\s*[=:]\s*\S+/gi, 'token=[redacted]');
          options.log(`Console list rewrite failed for ${pjcode}: ${reason}`);
          if (!scheduled.has(pjcode)) {
            const timer = setTimeout(
              () => {
                scheduled.delete(pjcode);
                void enqueue(pjcode).catch(() => null);
              },
              Math.min(count, 3) * 1000,
            );
            scheduled.set(pjcode, timer);
            timer.unref();
          }
          throw error;
        }
      });
    if (pending.has(pjcode)) waiting.set(pjcode, operation);
    pending.set(pjcode, operation);
    void operation.then(
      () => {
        if (pending.get(pjcode) === operation) pending.delete(pjcode);
      },
      () => {
        if (pending.get(pjcode) === operation) pending.delete(pjcode);
      },
    );
    return operation;
  };
  return {
    rewrite: enqueue,
    hasFailedRewrite: (pjcode: string): boolean => failed.has(pjcode),
  };
};
