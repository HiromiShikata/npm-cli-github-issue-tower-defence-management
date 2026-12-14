import * as os from 'os';
import * as path from 'path';
import {
  CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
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
  return (input.useCase ?? new OauthTokenSelectUseCase()).run(
    candidates,
    input.nowEpochSeconds,
    input.random ?? Math.random,
    CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
  );
};
