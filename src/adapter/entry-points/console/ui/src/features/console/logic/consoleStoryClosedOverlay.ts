import { overlayKeyForItem } from './overlay';
import type { ConsoleOverlay, ConsoleStoryEntry } from './types';

export const consoleStoryEntriesWithClosedOverlay = (
  stories: ConsoleStoryEntry[],
  overlay: ConsoleOverlay,
  storiesGeneratedAt: string | null,
): ConsoleStoryEntry[] => {
  const storiesGeneratedAtMs =
    storiesGeneratedAt === null ? null : Date.parse(storiesGeneratedAt);
  return stories.map((story) => {
    let openItemCount = story.openItemCount;
    let items = story.items;
    let hasChanged = false;
    const mappedItems = (story.items ?? []).map((item) => {
      const entry = overlay[overlayKeyForItem(item)];
      const closedAtMs = entry?.closedAtMs;
      const hasCloseTime =
        typeof closedAtMs === 'number' && Number.isFinite(closedAtMs);
      const shouldApply =
        hasCloseTime &&
        (storiesGeneratedAtMs === null ||
          (!Number.isNaN(storiesGeneratedAtMs) &&
            storiesGeneratedAtMs < closedAtMs));
      if (!shouldApply || item.isClosed === true) return item;
      hasChanged = true;
      openItemCount = Math.max(0, openItemCount - 1);
      return { ...item, isClosed: true };
    });
    if (hasChanged) items = mappedItems;
    return hasChanged ? { ...story, items, openItemCount } : story;
  });
};
