export type InboundOutcome =
  | 'skipped'
  | 'recordedWithoutTriage'
  | 'recorded'
  | 'actionOnExistingTask'
  | 'taskCreated'
  | 'ignored'
  | 'unjudged'
  | 'failed';
