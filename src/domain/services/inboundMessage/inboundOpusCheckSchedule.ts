export const OPUS_CHECK_INTERVAL_HOURS = [
  1, 1, 1, 1, 1, 2, 4, 8, 16, 32, 64, 128, 168,
] as const;
export type OpusCheckState = {
  startedAtIso: string;
  checksCompleted: number;
  lastCheckedAtIso: string | null;
  nextDueAtIso: string | null;
  stable: boolean;
  lastFailureAtIso: string | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  consumedRecordCount: number;
  consecutiveFailedChecks?: number;
  pendingFollowUps?: PendingFollowUp[];
  pendingRuleFixTask?: { title: string; body: string } | null;
  checkFingerprint?: string;
};
const addHours = (iso: string, hours: number): string =>
  new Date(Date.parse(iso) + hours * 3600000).toISOString();
export const initialOpusCheckState = (nowIso: string): OpusCheckState => ({
  startedAtIso: nowIso,
  checksCompleted: 0,
  lastCheckedAtIso: null,
  nextDueAtIso: addHours(nowIso, 1),
  stable: false,
  lastFailureAtIso: null,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  consumedRecordCount: 0,
  consecutiveFailedChecks: 0,
  pendingFollowUps: [],
  pendingRuleFixTask: null,
});
export const isOpusCheckDue = (
  state: OpusCheckState,
  nowIso: string,
): boolean =>
  state.nextDueAtIso !== null &&
  (!state.stable ||
    (state.pendingFollowUps !== undefined &&
      state.pendingFollowUps.length > 0) ||
    (state.pendingRuleFixTask !== undefined &&
      state.pendingRuleFixTask !== null)) &&
  Date.parse(nowIso) >= Date.parse(state.nextDueAtIso);
export type OpusCheckOutcome =
  | { kind: 'zeroErrors' }
  | { kind: 'errors'; errorCount: number }
  | { kind: 'failed'; reason: string; unparseable?: boolean };
export const opusCheckStateForFingerprint = (input: {
  state: OpusCheckState;
  checkFingerprint: string;
  nowIso: string;
}): { state: OpusCheckState; reset: boolean } => {
  if (input.state.checkFingerprint === input.checkFingerprint)
    return { state: input.state, reset: false };
  return {
    reset: true,
    state: {
      ...input.state,
      checksCompleted: 0,
      stable: false,
      nextDueAtIso: addHours(input.nowIso, 1),
      checkFingerprint: input.checkFingerprint,
    },
  };
};
export const opusCheckStateAfter = (input: {
  state: OpusCheckState;
  checkedAtIso: string;
  outcome: OpusCheckOutcome;
  usage: { inputTokens: number; outputTokens: number };
  sentRecordCount: number;
  hasLeftover?: boolean;
}): OpusCheckState => {
  const state = {
    ...input.state,
    totalInputTokens: input.state.totalInputTokens + input.usage.inputTokens,
    totalOutputTokens: input.state.totalOutputTokens + input.usage.outputTokens,
    consumedRecordCount:
      input.outcome.kind === 'failed'
        ? input.state.consumedRecordCount
        : input.state.consumedRecordCount + input.sentRecordCount,
  };
  if (input.outcome.kind === 'failed') {
    const consecutiveFailedChecks = input.outcome.unparseable
      ? (input.state.consecutiveFailedChecks ?? 0) + 1
      : 0;
    const shouldSkipBatch = consecutiveFailedChecks >= 3;
    return {
      ...state,
      checksCompleted: 0,
      nextDueAtIso: addHours(input.checkedAtIso, 1),
      lastFailureAtIso: input.checkedAtIso,
      consecutiveFailedChecks: shouldSkipBatch ? 0 : consecutiveFailedChecks,
      consumedRecordCount: shouldSkipBatch
        ? input.state.consumedRecordCount + input.sentRecordCount
        : input.state.consumedRecordCount,
    };
  }
  if (input.outcome.kind === 'errors')
    return {
      ...state,
      checksCompleted: 0,
      stable: false,
      lastCheckedAtIso: input.checkedAtIso,
      nextDueAtIso: addHours(input.checkedAtIso, 1),
      consecutiveFailedChecks: 0,
    };
  if (input.hasLeftover === true)
    return {
      ...state,
      lastCheckedAtIso: input.checkedAtIso,
      nextDueAtIso: addHours(input.checkedAtIso, 1),
      consecutiveFailedChecks: 0,
    };
  if (input.sentRecordCount === 0)
    return {
      ...state,
      lastCheckedAtIso: input.checkedAtIso,
      nextDueAtIso: addHours(input.checkedAtIso, 1),
      consecutiveFailedChecks: 0,
    };
  const checksCompleted = input.state.checksCompleted + 1;
  return checksCompleted >= OPUS_CHECK_INTERVAL_HOURS.length
    ? {
        ...state,
        checksCompleted,
        stable: true,
        lastCheckedAtIso: input.checkedAtIso,
        nextDueAtIso: null,
        consecutiveFailedChecks: 0,
      }
    : {
        ...state,
        checksCompleted,
        lastCheckedAtIso: input.checkedAtIso,
        nextDueAtIso: addHours(
          input.checkedAtIso,
          OPUS_CHECK_INTERVAL_HOURS[checksCompleted],
        ),
        consecutiveFailedChecks: 0,
      };
};
import type { PendingFollowUp } from '../../entities/inboundMessage/InboundPendingFollowUp';
