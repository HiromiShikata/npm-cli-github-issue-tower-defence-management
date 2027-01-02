import type { ClaudeTokenUsage } from '../entities/ClaudeTokenUsage';

export type PreviousDispatchTokenKeepReason =
  | 'token no longer registered'
  | 'token blocked'
  | 'token in cooldown'
  | '5-hour limit reached'
  | 'weekly limit reached'
  | 'concurrent limit exceeded'
  | 'reservation denied'
  | 'token not selectable';

export type PreviousDispatchTokenKeepDecision =
  | { type: 'keep'; concurrentLimit: number }
  | { type: 'notKept'; reason: PreviousDispatchTokenKeepReason };

export const PREVIOUS_DISPATCH_TOKEN_UNTAPERED_BELOW_SEVEN_DAY_UTILIZATION = 0.95;

export const previousDispatchTokenKeepLimitOf = (
  sevenDayUtilization: number,
  taperedLimit: number,
  normalConcurrentLimit: number,
): number =>
  sevenDayUtilization <
  PREVIOUS_DISPATCH_TOKEN_UNTAPERED_BELOW_SEVEN_DAY_UTILIZATION
    ? normalConcurrentLimit
    : taperedLimit;

export const previousDispatchTokenKeepDecision = (
  previousTokenUsage: ClaudeTokenUsage | null,
  selectedTokenLimit: number | null,
  runningCount: number,
  nowEpochSeconds: number,
): PreviousDispatchTokenKeepDecision => {
  if (previousTokenUsage === null) {
    return { type: 'notKept', reason: 'token no longer registered' };
  }
  if (previousTokenUsage.blocked) {
    return { type: 'notKept', reason: 'token blocked' };
  }
  if (previousTokenUsage.blockedUntilEpoch > nowEpochSeconds) {
    return { type: 'notKept', reason: 'token in cooldown' };
  }
  if (previousTokenUsage.fiveHourRejected) {
    return { type: 'notKept', reason: '5-hour limit reached' };
  }
  if (previousTokenUsage.modelWeeklyLimits['seven_day']?.rejected === true) {
    return { type: 'notKept', reason: 'weekly limit reached' };
  }
  if (selectedTokenLimit === null) {
    return { type: 'notKept', reason: 'token not selectable' };
  }
  if (runningCount > selectedTokenLimit) {
    return { type: 'notKept', reason: 'concurrent limit exceeded' };
  }
  return {
    type: 'keep',
    concurrentLimit:
      runningCount === selectedTokenLimit
        ? selectedTokenLimit + 1
        : selectedTokenLimit,
  };
};
