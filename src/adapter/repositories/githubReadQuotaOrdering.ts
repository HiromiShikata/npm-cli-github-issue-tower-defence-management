export type ReadQuotaBucket = 'core' | 'graphql';

export type ReadRemainingQuota = { core: number; graphql: number } | null;

export const orderIndicesByRemainingQuota = (
  quotas: ReadRemainingQuota[],
  bucket: ReadQuotaBucket,
): number[] =>
  quotas
    .map((quota, index) => ({
      index,
      remaining: quota === null ? null : quota[bucket],
    }))
    .sort((left, right) => {
      if (left.remaining === null && right.remaining === null) {
        return left.index - right.index;
      }
      if (left.remaining === null) return 1;
      if (right.remaining === null) return -1;
      return right.remaining - left.remaining || left.index - right.index;
    })
    .map(({ index }) => index);
