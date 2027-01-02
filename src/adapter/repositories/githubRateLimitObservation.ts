import type { GithubRateLimitQuota } from './githubRateLimitQuota';

export type GithubRateLimitBucket = 'core' | 'graphql';
export type GithubRateLimitObservation = {
  remaining: number;
  resetAtMs: number;
};

const observations = new Map<string, GithubRateLimitObservation>();
const observationKey = (token: string, bucket: GithubRateLimitBucket): string =>
  `${token}:${bucket}`;

export const recordGithubRateLimitObservation = (
  token: string,
  bucket: GithubRateLimitBucket,
  observation: GithubRateLimitObservation,
): void => {
  observations.set(observationKey(token, bucket), observation);
};

export const readGithubRateLimitObservation = (
  token: string,
  bucket: GithubRateLimitBucket,
  nowMs: number,
): GithubRateLimitObservation | null => {
  const observation = observations.get(observationKey(token, bucket));
  return observation !== undefined && observation.resetAtMs > nowMs
    ? observation
    : null;
};

export const combineGithubReadQuotaWithObservation = (
  quota: GithubRateLimitQuota | null,
  observed: {
    core: GithubRateLimitObservation | null;
    graphql: GithubRateLimitObservation | null;
  },
): GithubRateLimitQuota | null => {
  if (quota === null) return null;
  return {
    core:
      observed.core === null || observed.core.remaining >= quota.core
        ? quota.core
        : observed.core.remaining,
    graphql:
      observed.graphql === null || observed.graphql.remaining >= quota.graphql
        ? quota.graphql
        : observed.graphql.remaining,
  };
};
