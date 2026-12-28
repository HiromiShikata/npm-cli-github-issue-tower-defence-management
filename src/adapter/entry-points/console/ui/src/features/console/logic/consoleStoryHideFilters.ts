import { isConsoleListItemDone } from './consoleListItemDone';
import { filterConsoleStoryEntriesByStatusSelection } from './consoleStoryStatusSelection';
import type { ConsoleListItem, ConsoleStoryEntry } from './types';

const consoleStoryRenderEntryCache = new WeakMap<
  ConsoleStoryEntry,
  Map<string, ConsoleStoryRenderEntry | null>
>();

export const isConsoleListItemTriggered = (item: ConsoleListItem): boolean =>
  item.dependedIssueUrls.length > 0 ||
  item.nextActionDate !== null ||
  item.nextActionHour !== null;

export type ConsoleStoryRenderEntry = {
  entry: ConsoleStoryEntry;
  visibleItems: ConsoleListItem[];
  badgeCount: number;
};

export type BuildConsoleStoryRenderEntriesInput = {
  stories: ConsoleStoryEntry[];
  effectiveStatusSelection: string[];
  showDone: boolean;
  hideTriggered: boolean;
  hideEmptyStories: boolean;
};

const countStoryBadge = (
  entry: ConsoleStoryEntry,
  items: ConsoleListItem[],
  visibleItems: ConsoleListItem[],
  hasStatusSelection: boolean,
  hideTriggered: boolean,
): number => {
  if (hasStatusSelection) {
    return visibleItems.length;
  }
  if (!hideTriggered) {
    return entry.openItemCount;
  }
  return items.filter(
    (item) => !isConsoleListItemDone(item) && !isConsoleListItemTriggered(item),
  ).length;
};

export const buildConsoleStoryRenderEntries = ({
  stories,
  effectiveStatusSelection,
  showDone,
  hideTriggered,
  hideEmptyStories,
}: BuildConsoleStoryRenderEntriesInput): ConsoleStoryRenderEntry[] => {
  return stories.flatMap((story) => {
    const cacheKey = JSON.stringify([
      showDone,
      hideTriggered,
      effectiveStatusSelection,
    ]);
    let cachedEntries = consoleStoryRenderEntryCache.get(story);
    if (cachedEntries === undefined) {
      cachedEntries = new Map();
      consoleStoryRenderEntryCache.set(story, cachedEntries);
    }
    let renderEntry: ConsoleStoryRenderEntry | null;
    if (cachedEntries.has(cacheKey)) {
      renderEntry = cachedEntries.get(cacheKey) ?? null;
    } else {
      renderEntry = deriveConsoleStoryRenderEntry(
        story,
        effectiveStatusSelection,
        showDone,
        hideTriggered,
      );
      cachedEntries.set(cacheKey, renderEntry);
    }
    if (
      renderEntry === null ||
      (hideEmptyStories && renderEntry.badgeCount === 0)
    ) {
      return [];
    }
    return [renderEntry];
  });
};

const deriveConsoleStoryRenderEntry = (
  story: ConsoleStoryEntry,
  effectiveStatusSelection: string[],
  showDone: boolean,
  hideTriggered: boolean,
): ConsoleStoryRenderEntry | null => {
  const hasStatusSelection = effectiveStatusSelection.length > 0;
  const entry = filterConsoleStoryEntriesByStatusSelection(
    [story],
    effectiveStatusSelection,
  )[0];
  if (entry === undefined) {
    return null;
  }
  const items = entry.items ?? [];
  const statusVisibleItems = hasStatusSelection
    ? items
    : items.filter((item) => showDone || !isConsoleListItemDone(item));
  const visibleItems = hideTriggered
    ? statusVisibleItems.filter((item) => !isConsoleListItemTriggered(item))
    : statusVisibleItems;
  return {
    entry,
    visibleItems,
    badgeCount: countStoryBadge(
      entry,
      items,
      visibleItems,
      hasStatusSelection,
      hideTriggered,
    ),
  };
};
