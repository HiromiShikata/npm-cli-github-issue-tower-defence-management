export type StatusTransitionRecord = {
  issueUrl: string;
  fromStatus: string;
  toStatus: string;
  transitionedAt: string;
};

export const statusTransitionRecordKeyOf = (
  record: StatusTransitionRecord,
): string =>
  JSON.stringify([
    record.issueUrl,
    record.fromStatus,
    record.toStatus,
    record.transitionedAt,
  ]);
