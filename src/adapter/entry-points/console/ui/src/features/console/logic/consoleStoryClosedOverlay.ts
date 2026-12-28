import { overlayKeyForItem } from './overlay';
import type { ConsoleOverlay, ConsoleStoryEntry } from './types';

const storyClosedOverlayCache = new WeakMap<
  ConsoleStoryEntry,
  {
    closedItemIndexes: string;
    result: ConsoleStoryEntry;
  }
>();

export const consoleStoryEntriesWithClosedOverlay = (
  stories: ConsoleStoryEntry[],
  overlay: ConsoleOverlay,
  storiesGeneratedAt: string | null,
): ConsoleStoryEntry[] => {
  const storiesGeneratedAtMs =
    storiesGeneratedAt === null ? null : Date.parse(storiesGeneratedAt);
  return stories.map((story) => {
    const items = story.items ?? [];
    const closedItemIndexes = new Set<number>();
    items.forEach((item, itemIndex) => {
      const entry = overlay[overlayKeyForItem(item)];
      const closedAtMs = entry?.closedAtMs;
      const hasCloseTime =
        typeof closedAtMs === 'number' && Number.isFinite(closedAtMs);
      const shouldApply =
        hasCloseTime &&
        (storiesGeneratedAtMs === null ||
          (!Number.isNaN(storiesGeneratedAtMs) &&
            storiesGeneratedAtMs < closedAtMs));
      if (!shouldApply || item.isClosed === true) {
        return;
      }
      closedItemIndexes.add(itemIndex);
    });
    const closedItemsSignature = Array.from(closedItemIndexes).join(',');
    const cached = storyClosedOverlayCache.get(story);
    if (cached?.closedItemIndexes === closedItemsSignature) {
      return cached.result;
    }
    let openItemCount = story.openItemCount;
    const processedItems = items.map((item, itemIndex) => {
      if (!closedItemIndexes.has(itemIndex)) {
        return { ...item, isClosed: item.isClosed };
      }
      openItemCount = Math.max(0, openItemCount - 1);
      return { ...item, isClosed: true };
    });
    const result = { ...story, items: processedItems, openItemCount };
    storyClosedOverlayCache.set(story, {
      closedItemIndexes: closedItemsSignature,
      result,
    });
    return result;
  });
};
