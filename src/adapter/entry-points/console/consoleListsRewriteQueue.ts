export const createConsoleListsRewriteQueue = (
  rewriteLists: (pjcode: string) => Promise<'wrote' | 'skipped'>,
) => {
  const pending = new Map<string, Promise<'wrote' | 'skipped'>>();
  const failed = new Set<string>();
  const rewrite = (pjcode: string): Promise<'wrote' | 'skipped'> => {
    const previous = pending.get(pjcode) ?? Promise.resolve('skipped' as const);
    const operation = previous
      .catch(() => 'skipped' as const)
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
  return {
    rewrite,
    hasFailedRewrite: (pjcode: string): boolean => failed.has(pjcode),
  };
};
