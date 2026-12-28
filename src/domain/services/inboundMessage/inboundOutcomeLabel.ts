import type { InboundOutcome } from '../../entities/inboundMessage/InboundOutcome';
export const labelNameForOutcome = (
  outcome: InboundOutcome,
  names: { recorded: string; newTask: string; noAction: string },
): string | null =>
  outcome === 'ownerReplyTaskRouted'
    ? '確認済み/タスクに記録'
    : outcome === 'recorded' ||
        outcome === 'actionOnExistingTask' ||
        outcome === 'threadMatchedWoken' ||
        outcome === 'threadMatchedNotWoken'
      ? names.recorded
      : outcome === 'taskCreated'
        ? names.newTask
        : outcome === 'ignored' ||
            outcome === 'consumedByAgent' ||
            outcome === 'dmarcAggregateAllPass' ||
            outcome === 'skipped' ||
            outcome === 'calendarNotificationExcluded' ||
            outcome === 'recordedWithoutDestination' ||
            outcome === 'recordedToDigest'
          ? names.noAction
          : null;

export const gmailLabelNameForOutcome = (
  outcome: InboundOutcome | 'rateLimited' | 'searchRateLimited',
  names: { recorded: string; newTask: string; noAction: string },
): string | null =>
  outcome !== 'rateLimited' &&
  outcome !== 'searchRateLimited' &&
  outcome !== 'skipped'
    ? labelNameForOutcome(outcome, names)
    : null;
