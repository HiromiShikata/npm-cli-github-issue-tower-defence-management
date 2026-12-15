export type InboundOutcome =
  | 'skipped'
  | 'recordedWithoutTriage'
  | 'recordedWithoutDestination'
  | 'recorded'
  | 'actionOnExistingTask'
  | 'taskCreated'
  | 'ignored'
  | 'unjudged'
  | 'failed';
