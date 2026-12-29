import { overlayKeyForItem } from './overlay';
import type { ConsoleOverlay, ConsoleStoryEntry } from './types';

const storyClosedOverlayCache = new WeakMap<
  ConsoleStoryEntry,
  { closedItemIndexes: string; result: ConsoleStoryEntry }
>();

export const consoleStoryEntriesWithClosedOverlay = (
  stories: ConsoleStoryEntry[],
  overlay: ConsoleOverlay,
  storiesGeneratedAt: string | null,
): ConsoleStoryEntry[] => {
  const storiesGeneratedAtMs =
    storiesGeneratedAt === null ? null : Date.parse(storiesGeneratedAt);
  return stories.map((story) => {
    let openItemCount = story.openItemCount;
    const closedItemIndexes: number[] = [];
    const items = (story.items ?? []).map((item, itemIndex) => {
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
        return { ...item, isClosed: item.isClosed };
      }
      closedItemIndexes.push(itemIndex);
      openItemCount = Math.max(0, openItemCount - 1);
      return { ...item, isClosed: true };
    });
    const closedItemsSignature = closedItemIndexes.join(',');
    const cached = storyClosedOverlayCache.get(story);
    if (cached?.closedItemIndexes === closedItemsSignature)
      return cached.result;
    const result = { ...story, items, openItemCount };
    storyClosedOverlayCache.set(story, {
      closedItemIndexes: closedItemsSignature,
      result,
    });
    return result;
  });
};
