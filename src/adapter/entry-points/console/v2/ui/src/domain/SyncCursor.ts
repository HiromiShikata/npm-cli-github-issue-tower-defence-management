export type SyncCursor = {
  pjcode: string;
  revision: number;
  lastFullSyncAt: Date | null;
};

export const FULL_SYNC_INTERVAL_MS = 3_600_000;

export const isSyncCursorFullSyncDue = (
  cursor: SyncCursor,
  now: Date,
): boolean =>
  cursor.lastFullSyncAt === null ||
  now.getTime() - cursor.lastFullSyncAt.getTime() >= FULL_SYNC_INTERVAL_MS;
