// A console action as the elapsed-time comment records it: a stable English id
// plus, only when the action sets a value, that value.
export type ConsoleActionRecord = {
  action: string;
  value?: string;
};

// Request-body keys carrying the record. `action` itself is not reused because
// triage, review and intmux bodies already use it for the operation id.
export const consoleActionRecordBodyFields = (
  record: ConsoleActionRecord | undefined,
): { elapsedAction?: string; elapsedValue?: string } => {
  if (record === undefined) return {};
  return record.value === undefined
    ? { elapsedAction: record.action }
    : { elapsedAction: record.action, elapsedValue: record.value };
};
