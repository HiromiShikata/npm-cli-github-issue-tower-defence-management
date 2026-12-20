import * as os from 'os';
import * as path from 'path';
import {
  CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
  OAUTH_TOKEN_SELECTION_WITHOUT_FREE_RATIO_CUTOFF,
  type OauthTokenSelectResult,
  OauthTokenSelectUseCase,
  type SelectionRandom,
} from '../../domain/usecases/OauthTokenSelectUseCase';
import { cacheDir } from '../proxy/RateLimitCache';
import { loadTokenEntries } from '../proxy/TokenListLoader';
import { ingestFiveHourRejectionsFromWorkerLogs } from '../proxy/remoteWorkerFiveHourRejection';
import { buildOauthTokenCandidates } from './buildOauthTokenCandidates';

export const resolveCacheDirectory = (
  explicitDirectory: string | null,
): string => {
  if (explicitDirectory !== null && explicitDirectory.length > 0)
    return explicitDirectory;
  const fromEnv = process.env.TDPM_RATELIMIT_CACHE_DIR;
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;
  return cacheDir();
};

export const selectOauthTokenFromTokenList = (input: {
  tokenListJsonPath: string;
  cacheDirectory: string;
  logsDirectory?: string;
  nowEpochSeconds: number;
  useCase?: OauthTokenSelectUseCase;
  random?: SelectionRandom;
}): OauthTokenSelectResult | null => {
  const candidates = loadOauthTokenCandidates(input);
  if (candidates === null) return null;
  return (input.useCase ?? new OauthTokenSelectUseCase()).run(
    candidates,
    input.nowEpochSeconds,
    input.random ?? Math.random,
    CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
  );
};

export const selectOauthTokenWithMostFreeCapacityFromTokenList = (input: {
  tokenListJsonPath: string;
  cacheDirectory: string;
  logsDirectory?: string;
  nowEpochSeconds: number;
  useCase?: OauthTokenSelectUseCase;
}): OauthTokenSelectResult | null => {
  const candidates = loadOauthTokenCandidates(input);
  if (candidates === null) return null;
  const result = (input.useCase ?? new OauthTokenSelectUseCase()).run(
    candidates,
    input.nowEpochSeconds,
    Math.random,
    OAUTH_TOKEN_SELECTION_WITHOUT_FREE_RATIO_CUTOFF,
  );
  const selectedIndex = result.metrics.reduce<number | null>(
    (bestIndex, metric, index) => {
      if (!metric.eligible) return bestIndex;
      if (bestIndex === null) return index;
      const bestMetric = result.metrics[bestIndex];
      if (metric.fiveHourFreeRatio > bestMetric.fiveHourFreeRatio) {
        return index;
      }
      if (
        metric.fiveHourFreeRatio === bestMetric.fiveHourFreeRatio &&
        metric.sevenDayFreeRatio > bestMetric.sevenDayFreeRatio
      ) {
        return index;
      }
      return bestIndex;
    },
    null,
  );
  return {
    ...result,
    selected: selectedIndex === null ? null : candidates[selectedIndex],
  };
};

const loadOauthTokenCandidates = (input: {
  tokenListJsonPath: string;
  cacheDirectory: string;
  logsDirectory?: string;
  nowEpochSeconds: number;
}): ReturnType<typeof buildOauthTokenCandidates> | null => {
  const entries = loadTokenEntries(input.tokenListJsonPath);
  if (entries === null) return null;
  ingestFiveHourRejectionsFromWorkerLogs({
    tokens: entries.map(({ token }) => token),
    logsDirectory: input.logsDirectory ?? path.join(os.homedir(), 'logs-aw'),
    nowEpochSeconds: input.nowEpochSeconds,
    cacheBaseDirectory: input.cacheDirectory,
  });
  const candidates = buildOauthTokenCandidates(
    entries,
    input.cacheDirectory,
    input.nowEpochSeconds,
  );
  return candidates;
};
