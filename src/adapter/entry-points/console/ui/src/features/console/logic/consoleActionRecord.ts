export type ConsoleActionRecord = {
  action: string;
  value?: string;
};

export const consoleActionRecordBodyFields = (
  record: ConsoleActionRecord | undefined,
): { elapsedAction?: string; elapsedValue?: string } => {
  if (record === undefined) return {};
  return record.value === undefined
    ? { elapsedAction: record.action }
    : { elapsedAction: record.action, elapsedValue: record.value };
};
