import * as os from 'os';
import * as path from 'path';
import type {
  ClaudeLiveSession,
  ClaudeLiveSessionRepository,
} from '../../../domain/usecases/adapter-interfaces/ClaudeLiveSessionRepository';
import {
  type LiveSessionOauthTokenSelectionSettings,
  type LiveSessionOauthTokenSelectResult,
  PREVIOUS_DISPATCH_TOKEN_MAX_IDLE_SECONDS,
  LiveSessionOauthTokenSelectUseCase,
} from '../../../domain/usecases/LiveSessionOauthTokenSelectUseCase';
import {
  type OauthTokenCandidate,
  SEVEN_DAY_SPEND_DEADLINE_HOURS,
} from '../../../domain/usecases/OauthTokenSelectUseCase';
import {
  type DisabledTokenListSource,
  expandHome,
  loadDisabledTokens,
  loadTokenEntries,
} from '../../proxy/TokenListLoader';
import { ingestFiveHourRejectionsFromWorkerLogs } from '../../proxy/remoteWorkerFiveHourRejection';
import { ProcClaudeLiveSessionRepository } from '../../repositories/ProcClaudeLiveSessionRepository';
import { buildOauthTokenCandidates } from '../../repositories/buildOauthTokenCandidates';
import {
  resolveCacheDirectory,
  resolveTokenListJsonPath,
} from './OauthTokenSelectHandler';
import {
  previousDispatchRecordPathOf,
  readPreviousDispatchRecord,
  tokenFingerprintOf,
  writeSelectedTokenFingerprint,
} from './previousDispatchOauthToken';

export type LiveSessionOauthTokenSelectHandlerInput = {
  tokenListJsonPath: string | null;
  cacheDirectory: string | null;
  logsDirectory?: string;
  nowEpochSeconds: number;
  selectionSettings: LiveSessionOauthTokenSelectionSettings;
  sessionName?: string | null;
  disabledTokenList?: DisabledTokenListSource | null;
};

export type LiveSessionOauthTokenSelectHandlerOutput = {
  selectedToken: string | null;
  selectedName: string | null;
  diagnostics: string[];
};

export class LiveSessionOauthTokenSelectHandler {
  constructor(
    private readonly useCase: LiveSessionOauthTokenSelectUseCase = new LiveSessionOauthTokenSelectUseCase(),
    private readonly liveSessionRepository: ClaudeLiveSessionRepository = new ProcClaudeLiveSessionRepository(),
  ) {}

  handle = (
    input: LiveSessionOauthTokenSelectHandlerInput,
  ): LiveSessionOauthTokenSelectHandlerOutput => {
    const tokenListJsonPath = resolveTokenListJsonPath(input.tokenListJsonPath);
    if (tokenListJsonPath === null) {
      return {
        selectedToken: null,
        selectedName: null,
        diagnostics: [
          'No token list path provided. Pass --tokenListJsonPath or set CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH.',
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

    const diagnostics: string[] = [];
    const disabledTokenList = input.disabledTokenList ?? null;
    const disabledLoad =
      disabledTokenList === null ? null : loadDisabledTokens(disabledTokenList);
    const disabledTokens =
      disabledLoad !== null && disabledLoad.kind === 'loaded'
        ? disabledLoad.tokens
        : null;
    const usableEntries =
      disabledTokens === null
        ? entries
        : entries.filter((entry) => !disabledTokens.includes(entry.token));
    if (disabledTokenList !== null && disabledLoad?.kind === 'empty') {
      diagnostics.push(
        `Disabled token list file ${expandHome(disabledTokenList.jsonPath)} is empty, so no token is excluded.`,
      );
    }
    if (disabledTokenList !== null && disabledTokens !== null) {
      diagnostics.push(
        `Excluded ${entries.length - usableEntries.length} token(s) listed as disabled in ${expandHome(disabledTokenList.jsonPath)}.`,
      );
    }

    const candidates = buildOauthTokenCandidates(
      usableEntries,
      cacheDirectory,
      input.nowEpochSeconds,
    ).map((candidate) => ({
      ...candidate,
      rateLimitBlockedUntilEpoch: undefined,
    }));

    const liveSessions = this.liveSessionRepository.listLiveSessions();

    const sessionName = input.sessionName ?? null;
    let preferredToken: string | null = null;
    let preferredFingerprint: string | null = null;
    let previousRecordDiagnostic: string | null = null;
    let runCandidates = candidates;
    if (sessionName !== null) {
      const recordPath = previousDispatchRecordPathOf(cacheDirectory);
      const record = readPreviousDispatchRecord(recordPath, sessionName);
      previousRecordDiagnostic = record.diagnostic;
      if (record.diagnostic !== null) diagnostics.push(record.diagnostic);
      const apiErrorTokenFingerprint = record.apiErrorTokenFingerprint ?? null;
      if (apiErrorTokenFingerprint !== null) {
        runCandidates = candidates.filter(
          (candidate) =>
            tokenFingerprintOf(candidate.token) !== apiErrorTokenFingerprint,
        );
        diagnostics.push(
          `Token ${apiErrorTokenFingerprint} ended the previous dispatch of session ${sessionName} with an API error and is not reused.`,
        );
      }
      if (
        record.tokenFingerprint !== null &&
        apiErrorTokenFingerprint !== record.tokenFingerprint &&
        record.lastDispatchEndedAtEpochSeconds !== null &&
        input.nowEpochSeconds - record.lastDispatchEndedAtEpochSeconds <=
          PREVIOUS_DISPATCH_TOKEN_MAX_IDLE_SECONDS
      ) {
        preferredFingerprint = record.tokenFingerprint;
        const preferredCandidate = candidates.find(
          (candidate) =>
            tokenFingerprintOf(candidate.token) === record.tokenFingerprint,
        );
        if (preferredCandidate === undefined) {
          diagnostics.push(
            `Previous dispatch fingerprint ${record.tokenFingerprint} for session ${sessionName} matched no candidate token.`,
          );
        } else {
          preferredToken = preferredCandidate.token;
        }
      }
    }

    const result = this.runWithSevenDayFallback(
      runCandidates,
      liveSessions,
      input.nowEpochSeconds,
      input.selectionSettings,
      preferredToken,
    );

    if (sessionName !== null && result.selected !== null) {
      const recordPath = previousDispatchRecordPathOf(cacheDirectory);
      const writeDiagnostic = writeSelectedTokenFingerprint(
        recordPath,
        sessionName,
        tokenFingerprintOf(result.selected.token),
        input.nowEpochSeconds,
      );
      if (writeDiagnostic !== null && previousRecordDiagnostic === null) {
        diagnostics.push(writeDiagnostic);
      }
    }
    if (result.preferredTokenKept && preferredFingerprint !== null) {
      diagnostics.push(
        `Kept previous dispatch token for session ${sessionName} (${preferredFingerprint}).`,
      );
    }

    return {
      selectedToken: result.selected?.token ?? null,
      selectedName: result.selected?.name ?? null,
      diagnostics: [
        ...diagnostics,
        ...this.formatDiagnostics(
          result,
          input.nowEpochSeconds,
          input.selectionSettings,
        ),
      ],
    };
  };

  private runWithSevenDayFallback = (
    candidates: OauthTokenCandidate[],
    liveSessions: ClaudeLiveSession[],
    nowEpochSeconds: number,
    settings: LiveSessionOauthTokenSelectionSettings,
    preferredToken: string | null,
  ): LiveSessionOauthTokenSelectResult => {
    const result = this.useCase.run(
      candidates,
      liveSessions,
      nowEpochSeconds,
      settings,
      preferredToken,
    );
    if (result.selected !== null) {
      return result;
    }
    const withoutSevenDay = candidates.filter(
      (candidate) => candidate.sevenDayRejected !== true,
    );
    if (withoutSevenDay.length > 0) {
      const withoutSevenDayResult = this.useCase.run(
        withoutSevenDay,
        liveSessions,
        nowEpochSeconds,
        settings,
        preferredToken,
      );
      if (withoutSevenDayResult.selected !== null) {
        return withoutSevenDayResult;
      }
    }
    return this.useCase.run(
      candidates.map((candidate) => ({
        ...candidate,
        sevenDayRejected: false,
      })),
      liveSessions,
      nowEpochSeconds,
      settings,
      preferredToken,
    );
  };

  private formatDiagnostics = (
    result: LiveSessionOauthTokenSelectResult,
    nowEpochSeconds: number,
    settings: LiveSessionOauthTokenSelectionSettings,
  ): string[] => {
    const lines = result.metrics.map((metric) => {
      const secondsUntilSevenDayEnd = Math.round(
        metric.sevenDayEndEpoch - nowEpochSeconds,
      );
      const status = metric.eligible
        ? 'eligible'
        : `excluded (${metric.exclusionReason})`;
      return `${metric.name}: ${metric.liveSessionCount}/${metric.concurrentSessionLimit} live session(s), 5h ${Math.round(metric.fiveHourFreeRatio * 100)}% free, 7d ${Math.round(metric.sevenDayFreeRatio * 100)}% free, 7d-end in ${secondsUntilSevenDayEnd}s, sessions needed to spend 7d by ${SEVEN_DAY_SPEND_DEADLINE_HOURS}h before reset: ${metric.sessionCountNeededToDrainSevenDay}, weight ${metric.selectionWeight} -> ${status}`;
    });

    if (result.selected === null) {
      lines.push(
        'No eligible token: every token is disabled for Claude Code subscription access or rejected by the API (unified status rejected or fable weekly limit exhausted), so no token can take a live session.',
      );
    } else {
      const selectedMetric = result.metrics.find(
        (m) => m.name === result.selected?.name,
      );
      const usedFallback =
        selectedMetric !== undefined && !selectedMetric.eligible;
      if (usedFallback) {
        lines.push(
          `Selected ${result.selected.name} via fallback (every token is excluded; ${result.selected.name} has the highest 5h free ratio among the tokens excluded only by an HTTP 401 auth failure).`,
        );
      } else {
        lines.push(
          `Selected ${result.selected.name} (eligible tokens are ordered by 7d reset soonest first, then by fewer live sessions; the first token with fewer live sessions than the lower of its concurrent session limit and the sessions needed to spend its 7d window by ${SEVEN_DAY_SPEND_DEADLINE_HOURS}h before reset is chosen; if none, the first token with a free concurrent session slot; if none, the token least over its limit after one more session. The sessions needed are its 7d free ratio divided by the hours left until that deadline, times ${settings.sevenDayShareConsumedPerSessionHour} of the 7d window per session-hour, rounded up, and equal its limit when that deadline has passed; each limit is the lower of the 5h free-share throttle and the number of sessions the free 5h share sustains until the window resets at ${settings.fiveHourShareConsumedPerSessionHour} of the window per session-hour).`,
        );
      }
    }

    return lines;
  };
}
