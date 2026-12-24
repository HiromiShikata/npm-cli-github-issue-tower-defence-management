export type ScreenSnapshot = {
  screenUrl: string;
  revision: number;
  pinnedAt: Date;
};

export const SCREEN_SNAPSHOT_ADVANCE_TRIGGERS = ['Submit', 'Reload'] as const;
export const BACKGROUND_SCREEN_SNAPSHOT_TRIGGER = 'BackgroundSync' as const;
export type ScreenSnapshotTrigger =
  | (typeof SCREEN_SNAPSHOT_ADVANCE_TRIGGERS)[number]
  | typeof BACKGROUND_SCREEN_SNAPSHOT_TRIGGER;

export const pinScreenSnapshot = (
  screenUrl: string,
  latestRevision: number,
  now: Date,
): ScreenSnapshot => ({ screenUrl, revision: latestRevision, pinnedAt: now });

export const advanceScreenSnapshot = (
  snapshot: ScreenSnapshot,
  trigger: ScreenSnapshotTrigger,
  latestRevision: number,
  now: Date,
): ScreenSnapshot =>
  trigger === BACKGROUND_SCREEN_SNAPSHOT_TRIGGER
    ? snapshot
    : pinScreenSnapshot(snapshot.screenUrl, latestRevision, now);
