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
