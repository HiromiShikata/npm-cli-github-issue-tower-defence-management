import {
  DEFAULT_SELECTION_WEIGHT,
  type OauthTokenCandidate,
} from '../../domain/usecases/OauthTokenSelectUseCase';
import {
  FABLE_LIMIT_TYPE,
  isFiveHourRejectionActive,
  isSevenDayModelRejectionActive,
  readRateLimit,
} from '../proxy/RateLimitCache';
import type { TokenEntry } from '../proxy/TokenListLoader';

export const buildOauthTokenCandidates = (
  entries: TokenEntry[],
  cacheDirectory: string,
  nowEpochSeconds: number,
): OauthTokenCandidate[] =>
  entries.map(({ name, token, selectionWeight }) => {
    const snapshot = readRateLimit(token, cacheDirectory);
    const fableLimit = snapshot?.modelWeeklyLimits[FABLE_LIMIT_TYPE];
    const fableRejected =
      fableLimit !== undefined &&
      fableLimit.rejected &&
      nowEpochSeconds <= fableLimit.resetsAt;
    return {
      name,
      token,
      snapshot:
        snapshot === null
          ? null
          : {
              fiveHourUtilization: snapshot.fiveHourUtilization,
              fiveHourReset: snapshot.fiveHourReset,
              sevenDayUtilization: snapshot.sevenDayUtilization,
              sevenDayReset: snapshot.sevenDayReset,
            },
      subscriptionDisabled: snapshot?.subscriptionDisabled ?? false,
      unifiedRejected: snapshot?.unifiedRejected ?? false,
      fiveHourRejected:
        snapshot === null
          ? false
          : isFiveHourRejectionActive(snapshot, nowEpochSeconds),
      sevenDayRejected:
        snapshot !== null &&
        isSevenDayModelRejectionActive(snapshot, nowEpochSeconds),
      fableRejected,
      blockedUntilEpoch: snapshot?.blockedUntilEpoch ?? 0,
      rateLimitBlockedUntilEpoch: snapshot?.rateLimitBlockedUntilEpoch ?? 0,
      selectionWeight: selectionWeight ?? DEFAULT_SELECTION_WEIGHT,
    };
  });
