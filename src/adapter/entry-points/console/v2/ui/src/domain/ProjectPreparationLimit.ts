import type { ProjectOrItemPendingOperation } from './PendingOperation';
import { FULL_SYNC_INTERVAL_MS } from './SyncCursor';

export type ProjectPreparationLimit = {
  pjcode: string;
  repositoryNameWithOwner?: string;
  maximumPreparingIssuesCount: number | null;
};

export type ProjectPreparationLimitInput =
  | { kind: 'empty' }
  | { kind: 'count'; maximumPreparingIssuesCount: number }
  | { kind: 'invalid' };

export const parseProjectPreparationLimitInput = (
  text: string,
): ProjectPreparationLimitInput => {
  if (text === '') {
    return { kind: 'empty' };
  }

  if (!/^\d+$/.test(text)) {
    return { kind: 'invalid' };
  }

  const maximumPreparingIssuesCount = Number(text);
  return maximumPreparingIssuesCount <= 999
    ? { kind: 'count', maximumPreparingIssuesCount }
    : { kind: 'invalid' };
};

export const overlayProjectPreparationLimit = (
  limit: ProjectPreparationLimit,
  operations: ProjectOrItemPendingOperation[],
): ProjectPreparationLimit => {
  const latestOperation = operations
    .filter(
      (operation) =>
        operation.kind === 'ProjectMaximumPreparingIssues' &&
        (operation.state === 'Queued' || operation.state === 'Sending'),
    )
    .reduce<ProjectOrItemPendingOperation | null>((latest, operation) => {
      if (latest === null) {
        return operation;
      }

      const createdAtComparison =
        operation.createdAt.getTime() - latest.createdAt.getTime();
      return createdAtComparison > 0 ||
        (createdAtComparison === 0 &&
          operation.operationId.localeCompare(latest.operationId) > 0)
        ? operation
        : latest;
    }, null);

  if (
    latestOperation?.kind !== 'ProjectMaximumPreparingIssues' ||
    latestOperation.value === undefined ||
    !('maximumPreparingIssuesCount' in latestOperation.value)
  ) {
    return limit;
  }

  return {
    ...limit,
    maximumPreparingIssuesCount:
      latestOperation.value.maximumPreparingIssuesCount,
  };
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
