import * as os from 'os';
import * as path from 'path';
import {
  CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
  type OauthTokenCandidate,
  type OauthTokenSelectResult,
  OauthTokenSelectUseCase,
  type SelectionRandom,
} from '../../../domain/usecases/OauthTokenSelectUseCase';
import { cacheDir } from '../../proxy/RateLimitCache';
import { loadTokenEntries } from '../../proxy/TokenListLoader';
import { ingestFiveHourRejectionsFromWorkerLogs } from '../../proxy/remoteWorkerFiveHourRejection';
import { buildOauthTokenCandidates } from '../../repositories/buildOauthTokenCandidates';

export type OauthTokenSelectHandlerInput = {
  tokenListJsonPath: string | null;
  cacheDirectory: string | null;
  logsDirectory?: string;
  nowEpochSeconds: number;
};

export type OauthTokenSelectHandlerOutput = {
  selectedToken: string | null;
  selectedName: string | null;
  diagnostics: string[];
};

const DEFAULT_TOKEN_LIST_PATH_ENV = 'CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH';
const DEFAULT_CACHE_DIRECTORY_ENV = 'TDPM_RATELIMIT_CACHE_DIR';

export const resolveTokenListJsonPath = (
  explicitPath: string | null,
): string | null => {
  if (explicitPath !== null && explicitPath.length > 0) {
    return explicitPath;
  }
  const fromEnv = process.env[DEFAULT_TOKEN_LIST_PATH_ENV];
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return fromEnv;
  }
  return null;
};

export const resolveCacheDirectory = (
  explicitDirectory: string | null,
): string => {
  if (explicitDirectory !== null && explicitDirectory.length > 0) {
    return explicitDirectory;
  }
  const fromEnv = process.env[DEFAULT_CACHE_DIRECTORY_ENV];
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return fromEnv;
  }
  return cacheDir();
};

export class OauthTokenSelectHandler {
  constructor(
    private readonly useCase: OauthTokenSelectUseCase = new OauthTokenSelectUseCase(),
    private readonly random: SelectionRandom = Math.random,
  ) {}

  handle = (
    input: OauthTokenSelectHandlerInput,
  ): OauthTokenSelectHandlerOutput => {
    const tokenListJsonPath = resolveTokenListJsonPath(input.tokenListJsonPath);
    if (tokenListJsonPath === null) {
      return {
        selectedToken: null,
        selectedName: null,
        diagnostics: [
          `No token list path provided. Pass --tokenListJsonPath or set ${DEFAULT_TOKEN_LIST_PATH_ENV}.`,
        ],
      };
    }

    const entries = loadTokenEntries(tokenListJsonPath);
    if (entries === null) {
      return {
        selectedToken: null,
        selectedName: null,
        diagnostics: [
          `No usable token entries loaded from ${tokenListJsonPath}.`,
        ],
      };
    }

    const cacheDirectory = resolveCacheDirectory(input.cacheDirectory);
    ingestFiveHourRejectionsFromWorkerLogs({
      tokens: entries.map(({ token }) => token),
      logsDirectory: input.logsDirectory ?? path.join(os.homedir(), 'logs-aw'),
      nowEpochSeconds: input.nowEpochSeconds,
      cacheBaseDirectory: cacheDirectory,
    });

    const candidates: OauthTokenCandidate[] = buildOauthTokenCandidates(
      entries,
      cacheDirectory,
      input.nowEpochSeconds,
    );

    const result = this.useCase.run(
      candidates,
      input.nowEpochSeconds,
      this.random,
      CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
    );

    return {
      selectedToken: result.selected?.token ?? null,
      selectedName: result.selected?.name ?? null,
      diagnostics: this.formatDiagnostics(result, input.nowEpochSeconds),
    };
  };

  private formatDiagnostics = (
    result: OauthTokenSelectResult,
    nowEpochSeconds: number,
  ): string[] => {
    const lines = result.metrics.map((metric) => {
      const secondsUntilSevenDayEnd = Math.round(
        metric.sevenDayEndEpoch - nowEpochSeconds,
      );
      const status = metric.eligible
        ? 'eligible'
        : `excluded (${metric.exclusionReason})`;
      return `${metric.name}: 5h ${Math.round(metric.fiveHourFreeRatio * 100)}% free, 7d ${Math.round(metric.sevenDayFreeRatio * 100)}% free, 7d-end in ${secondsUntilSevenDayEnd}s, draw weight ${metric.drawWeight.toFixed(2)} -> ${status}`;
    });

    if (result.selected === null) {
      lines.push('No eligible token passed the rate-limit filter.');
    } else {
      lines.push(
        `Selected ${result.selected.name} (weighted by how soon the 7d window resets and how much of it is free among eligible tokens).`,
      );
    }

    return lines;
  };
}
