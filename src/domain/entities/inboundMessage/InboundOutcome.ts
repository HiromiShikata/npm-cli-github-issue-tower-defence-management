export type InboundOutcome =
  | 'skipped'
  | 'recordedWithoutDestination'
  | 'recorded'
  | 'actionOnExistingTask'
  | 'taskCreated'
  | 'threadMatchedWoken'
  | 'threadMatchedNotWoken'
  | 'ignored'
  | 'unjudged'
  | 'failed';
