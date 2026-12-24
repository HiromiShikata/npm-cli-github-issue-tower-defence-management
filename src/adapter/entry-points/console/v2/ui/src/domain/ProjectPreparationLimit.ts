import type { PendingOperation } from './PendingOperation';
import { FULL_SYNC_INTERVAL_MS } from './SyncCursor';

export type ProjectPreparationLimit = {
  pjcode: string;
  maximumPreparingIssuesCount: number | null;
};

export type ProjectPreparationLimitList = {
  projects: ProjectPreparationLimit[];
  syncedAt: Date;
};

export const isProjectPreparationLimitListSyncDue = (
  list: ProjectPreparationLimitList | null,
  now: Date,
): boolean =>
  list === null ||
  now.getTime() - list.syncedAt.getTime() >= FULL_SYNC_INTERVAL_MS;

export const overlayProjectPreparationLimitWithPendingOperations = (
  limit: ProjectPreparationLimit,
  pendingOperations: PendingOperation[],
): ProjectPreparationLimit => {
  const operation = pendingOperations
    .filter(
      (pendingOperation) =>
        pendingOperation.kind === 'ProjectMaximumPreparingIssues' &&
        (pendingOperation.state === 'Queued' ||
          pendingOperation.state === 'Sending'),
    )
    .reduce<PendingOperation | null>(
      (latest, pendingOperation) =>
        latest === null ||
        pendingOperation.createdAt.getTime() > latest.createdAt.getTime()
          ? pendingOperation
          : latest,
      null,
    );

  if (
    operation === null ||
    !('value' in operation) ||
    operation.value === undefined ||
    !('maximumPreparingIssuesCount' in operation.value)
  ) {
    return limit;
  }

  return {
    ...limit,
    maximumPreparingIssuesCount: operation.value.maximumPreparingIssuesCount,
  };
};
