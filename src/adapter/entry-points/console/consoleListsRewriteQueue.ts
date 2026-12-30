export const createConsoleListsRewriteQueue = (
  rewriteLists: (pjcode: string) => Promise<'wrote' | 'skipped'>,
) => {
  const pending = new Map<string, Promise<'wrote' | 'skipped'>>();
  const failed = new Set<string>();
  const scheduled = new Set<string>();
  const enqueue = (pjcode: string): Promise<'wrote' | 'skipped'> => {
    const previous =
      pending.get(pjcode) ?? Promise.resolve<'wrote' | 'skipped'>('skipped');
    const operation = previous
      .catch((): 'skipped' => 'skipped')
      .then(async () => {
        try {
          const result = await rewriteLists(pjcode);
          failed.delete(pjcode);
          return result;
        } catch (error) {
          failed.add(pjcode);
          throw error;
        }
      });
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
  const rewrite = (pjcode: string): Promise<'wrote' | 'skipped'> => {
    if (!scheduled.has(pjcode)) {
      scheduled.add(pjcode);
      const timer = setTimeout(() => {
        scheduled.delete(pjcode);
        void enqueue(pjcode).catch(() => null);
      }, 1000);
      timer.unref();
    }
    return enqueue(pjcode);
  };
  return {
    rewrite,
    hasFailedRewrite: (pjcode: string): boolean => failed.has(pjcode),
  };
};
