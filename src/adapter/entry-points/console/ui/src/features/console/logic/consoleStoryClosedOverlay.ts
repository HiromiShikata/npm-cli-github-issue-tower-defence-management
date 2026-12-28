import { overlayKeyForItem } from './overlay';
import type { ConsoleOverlay, ConsoleStoryEntry } from './types';

const storyClosedOverlayCache = new WeakMap<
  ConsoleStoryEntry,
  {
    overlay: ConsoleOverlay;
    storiesGeneratedAt: string | null;
    closedItemKeys: string;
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
    const cached = storyClosedOverlayCache.get(story);
    if (
      cached?.overlay === overlay &&
      cached.storiesGeneratedAt === storiesGeneratedAt
    ) {
      return cached.result;
    }
    const items = story.items ?? [];
    const closedItemKeys = new Set<string>();
    items.forEach((item) => {
      const itemKey = overlayKeyForItem(item);
      const entry = overlay[itemKey];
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
      closedItemKeys.add(itemKey);
    });
    const closedItemsSignature = JSON.stringify([...closedItemKeys].sort());
    if (cached?.closedItemKeys === closedItemsSignature) {
      storyClosedOverlayCache.set(story, {
        overlay,
        storiesGeneratedAt,
        closedItemKeys: closedItemsSignature,
        result: cached.result,
      });
      return cached.result;
    }
    let openItemCount = story.openItemCount;
    const processedItems = items.map((item) => {
      if (!closedItemKeys.has(overlayKeyForItem(item))) {
        return { ...item, isClosed: item.isClosed };
      }
      openItemCount = Math.max(0, openItemCount - 1);
      return { ...item, isClosed: true };
    });
    const result = { ...story, items: processedItems, openItemCount };
    storyClosedOverlayCache.set(story, {
      overlay,
      storiesGeneratedAt,
      closedItemKeys: closedItemsSignature,
      result,
    });
    return result;
  });
};
