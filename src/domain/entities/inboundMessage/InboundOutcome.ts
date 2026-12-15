export type InboundOutcome =
  | 'skipped'
  | 'recordedWithoutDestination'
  | 'recorded'
  | 'actionOnExistingTask'
  | 'taskCreated'
  | 'ignored'
  | 'unjudged'
  | 'failed';
