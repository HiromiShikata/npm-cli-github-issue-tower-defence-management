import type { InboundOutcome } from '../../entities/inboundMessage/InboundOutcome';
export const labelNameForOutcome = (
  outcome: InboundOutcome,
  names: { recorded: string; newTask: string; noAction: string },
): string | null =>
  outcome === 'recorded' ||
  outcome === 'actionOnExistingTask' ||
  outcome === 'preparationTaskCommented' ||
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
