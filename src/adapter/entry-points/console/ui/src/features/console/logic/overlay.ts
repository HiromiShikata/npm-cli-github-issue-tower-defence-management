import type {
  ConsoleListItem,
  ConsoleOverlay,
  ConsoleOverlayEntry,
  ConsoleOverlayPatch,
  ConsoleOverlayStatus,
  ConsoleTabName,
} from './types';

export const overlayStorageKey = (pjcode: string): string =>
  `pv_overlay_${pjcode}`;

export const overlayKeyForItem = (item: ConsoleListItem): string =>
  item.projectItemId !== '' ? item.projectItemId : item.itemId;

export const isOverlayEntryActed = (
  entry: ConsoleOverlayEntry | undefined,
): boolean => entry !== undefined && entry.done === true;

const isActedInTab = (
  entry: ConsoleOverlayEntry | undefined,
  currentTab: ConsoleTabName,
): boolean =>
  entry !== undefined && entry.done === true && entry.mode === currentTab;

export const countPendingItems = (
  items: ConsoleListItem[],
  overlay: ConsoleOverlay,
  currentTab: ConsoleTabName,
): number =>
  items.filter(
    (item) => !isActedInTab(overlay[overlayKeyForItem(item)], currentTab),
  ).length;

export const filterPendingItems = (
  items: ConsoleListItem[],
  overlay: ConsoleOverlay,
  currentTab: ConsoleTabName,
): ConsoleListItem[] =>
  items.filter(
    (item) => !isActedInTab(overlay[overlayKeyForItem(item)], currentTab),
  );

export const overlayEntriesActedSinceSnapshot = (
  overlay: ConsoleOverlay,
  snapshotGeneratedAt: string,
): ConsoleOverlay => {
  const snapshotGeneratedAtMs = Date.parse(snapshotGeneratedAt);
  if (Number.isNaN(snapshotGeneratedAtMs)) {
    return {};
  }
  const acted: ConsoleOverlay = {};
  for (const [key, entry] of Object.entries(overlay)) {
    if (entry.ts >= snapshotGeneratedAtMs) {
      acted[key] = entry;
    }
  }
  return acted;
};

export const overlayStatusSinceSnapshot = (
  overlay: ConsoleOverlay,
  item: ConsoleListItem,
  snapshotGeneratedAt: string | null,
): ConsoleOverlayStatus | null => {
  if (snapshotGeneratedAt === null) {
    return null;
  }
  const snapshotGeneratedAtMs = Date.parse(snapshotGeneratedAt);
  if (Number.isNaN(snapshotGeneratedAtMs)) {
    return null;
  }
  const entry = overlay[overlayKeyForItem(item)];
  if (entry === undefined || entry.ts < snapshotGeneratedAtMs) {
    return null;
  }
  return entry.status ?? null;
};

export const writeOverlayEntry = (
  overlay: ConsoleOverlay,
  key: string,
  patch: ConsoleOverlayPatch,
  mode: ConsoleTabName,
  now: number,
): ConsoleOverlay => {
  const { closed, ...fields } = patch;
  const existing = overlay[key];
  const next: ConsoleOverlayEntry = {
    ...(existing ?? {}),
    ...fields,
    ...(closed === true ? { closedAtMs: now } : {}),
    ts: now,
    mode,
  };
  return { ...overlay, [key]: next };
};

export const overlayEntryClosedAtUpdate = (
  overlay: ConsoleOverlay,
  key: string,
  closedAtMs: number,
): ConsoleOverlay => {
  const existing = overlay[key];
  if (existing === undefined || !Number.isFinite(existing.closedAtMs)) {
    return overlay;
  }
  return { ...overlay, [key]: { ...existing, closedAtMs } };
};

export const overlayEntryDeliveryStamp = (
  overlay: ConsoleOverlay,
  key: string,
  deliveredAtMs: number,
): ConsoleOverlay => {
  const existing = overlay[key];
  if (existing === undefined || existing.done !== true) {
    return overlay;
  }
  return { ...overlay, [key]: { ...existing, ts: deliveredAtMs } };
};

export type OverlayCloseSuccess = {
  pjcode: string;
  key: string;
  closedAtMs: number;
};

export const overlayCloseSuccessRead = (
  request: Record<string, unknown>,
  response: unknown,
): OverlayCloseSuccess | null => {
  const { pjcode, projectItemId } = request;
  if (typeof pjcode !== 'string' || pjcode === '') {
    return null;
  }
  if (typeof projectItemId !== 'string' || projectItemId === '') {
    return null;
  }
  if (response === null || typeof response !== 'object') {
    return null;
  }
  const { closedAtMs } = response as { closedAtMs?: unknown };
  if (typeof closedAtMs !== 'number' || !Number.isFinite(closedAtMs)) {
    return null;
  }
  return { pjcode, key: projectItemId, closedAtMs };
};

export const removeOverlayEntry = (
  overlay: ConsoleOverlay,
  key: string,
): ConsoleOverlay => {
  const next = { ...overlay };
  delete next[key];
  return next;
};

export const computeEffectiveOverlay = (
  overlay: ConsoleOverlay,
  snapshotsByTab: Record<
    ConsoleTabName,
    { items: ConsoleListItem[]; generatedAt: string } | null
  >,
  unsettledItemKeys: ReadonlySet<string> = new Set(),
): ConsoleOverlay => {
  const effective: ConsoleOverlay = {};
  for (const [key, entry] of Object.entries(overlay)) {
    if (entry.done !== true) {
      effective[key] = entry;
      continue;
    }
    if (unsettledItemKeys.has(key)) {
      effective[key] = entry;
      continue;
    }
    const snapshot = snapshotsByTab[entry.mode];
    if (snapshot === null || snapshot === undefined) {
      effective[key] = entry;
      continue;
    }
    const snapshotGeneratedAtMs = Date.parse(snapshot.generatedAt);
    if (
      Number.isNaN(snapshotGeneratedAtMs) ||
      entry.ts >= snapshotGeneratedAtMs
    ) {
      effective[key] = entry;
      continue;
    }
    const isStillInSnapshot = snapshot.items.some(
      (snapshotItem) => overlayKeyForItem(snapshotItem) === key,
    );
    if (!isStillInSnapshot) {
      effective[key] = entry;
    }
  }
  return effective;
};
