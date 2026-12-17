export type InboundOutcome =
  | 'skipped'
  | 'calendarNotificationExcluded'
  | 'recordedWithoutDestination'
  | 'recordedToDigest'
  | 'recorded'
  | 'actionOnExistingTask'
  | 'taskCreated'
  | 'threadMatchedWoken'
  | 'threadMatchedNotWoken'
  | 'ignored'
  | 'unjudged'
  | 'failed';
