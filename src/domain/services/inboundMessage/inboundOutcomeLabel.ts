import type { InboundOutcome } from '../../entities/inboundMessage/InboundOutcome';
export const labelNameForOutcome = (
  outcome: InboundOutcome,
  names: { recorded: string; newTask: string; noAction: string },
): string | null =>
  outcome === 'recorded' ||
  outcome === 'actionOnExistingTask' ||
  outcome === 'threadMatchedWoken' ||
  outcome === 'threadMatchedNotWoken' ||
  outcome === 'calendarInvitationConflictRecorded' ||
  outcome === 'calendarReplyCommentRecorded'
    ? names.recorded
    : outcome === 'taskCreated' ||
        outcome === 'calendarInvitationConflictTaskCreated'
      ? names.newTask
      : outcome === 'ignored' ||
          outcome === 'consumedByAgent' ||
          outcome === 'dmarcAggregateAllPass' ||
          outcome === 'skipped' ||
          outcome === 'calendarNotificationExcluded' ||
          outcome === 'recordedWithoutDestination' ||
          outcome === 'recordedToDigest' ||
          outcome === 'calendarInvitationNoConflict' ||
          outcome === 'calendarReplyNoAction' ||
          outcome === 'calendarReplyLayoutUnverified'
        ? names.noAction
        : null;
