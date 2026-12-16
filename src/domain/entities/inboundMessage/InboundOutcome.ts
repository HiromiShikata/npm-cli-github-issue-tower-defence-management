export type InboundOutcome =
  | 'skipped'
  | 'calendarNotificationExcluded'
  | 'recordedWithoutDestination'
  | 'recorded'
  | 'actionOnExistingTask'
  | 'taskCreated'
  | 'threadMatchedWoken'
  | 'threadMatchedNotWoken'
  | 'ignored'
  | 'unjudged'
  | 'failed';
