import {
  DONE_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  PREPARATION_STATUS_NAME,
  TODO_STATUS_NAME,
  ICEBOX_STATUS_NAME,
  DISABLED_STATUS_NAME,
} from '../../entities/WorkflowStatus';
export const inboundHourStartIsoOf = (nowIso: string): string => {
  const date = new Date(nowIso);
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      date.getUTCHours(),
    ),
  ).toISOString();
};
export const splitWakePendingDue = (
  pending: { issueUrl: string; recordedAtIso: string }[],
  nowIso: string,
) => {
  const hour = Date.parse(inboundHourStartIsoOf(nowIso));
  return {
    due: pending.filter((item) => Date.parse(item.recordedAtIso) < hour),
    notDue: pending.filter((item) => Date.parse(item.recordedAtIso) >= hour),
  };
};
export type WakeIssueSnapshot = {
  url: string;
  status: string | null;
  isClosed: boolean;
  isPr: boolean;
};
export type WakeDecision =
  | { kind: 'wake' }
  | { kind: 'skip'; reason: 'icebox' | 'disabled' }
  | {
      kind:
        | 'notFound'
        | 'closed'
        | 'pullRequest'
        | 'todoByHuman'
        | 'inTmuxByHuman'
        | 'done'
        | 'preparation'
        | 'icebox'
        | 'disabled';
      reason:
        | 'notFound'
        | 'closed'
        | 'pullRequest'
        | 'todoByHuman'
        | 'inTmuxByHuman'
        | 'done'
        | 'preparation'
        | 'icebox'
        | 'disabled';
    };
export const wakeDecisionOf = (
  issue: WakeIssueSnapshot | null,
): WakeDecision => {
  if (issue === null) return { kind: 'notFound', reason: 'notFound' };
  if (issue.isClosed) return { kind: 'closed', reason: 'closed' };
  if (issue.isPr) return { kind: 'pullRequest', reason: 'pullRequest' };
  if (issue.status === TODO_STATUS_NAME)
    return { kind: 'todoByHuman', reason: 'todoByHuman' };
  if (issue.status === IN_TMUX_STATUS_NAME)
    return { kind: 'inTmuxByHuman', reason: 'inTmuxByHuman' };
  if (issue.status === DONE_STATUS_NAME)
    return { kind: 'done', reason: 'done' };
  if (issue.status === PREPARATION_STATUS_NAME)
    return { kind: 'preparation', reason: 'preparation' };
  if (issue.status === ICEBOX_STATUS_NAME)
    return { kind: 'skip', reason: 'icebox' };
  if (issue.status === DISABLED_STATUS_NAME)
    return { kind: 'skip', reason: 'disabled' };
  return { kind: 'wake' };
};
