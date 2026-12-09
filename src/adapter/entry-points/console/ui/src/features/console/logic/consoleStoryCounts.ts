import {
  buildConsoleStoryRenderEntries,
  type ConsoleStoryRenderEntry,
} from './consoleStoryHideFilters';
import type { ConsoleStoryEntry } from './types';

export type ConsoleStoryCountPair = {
  filtered: number;
  total: number;
};

export type ConsoleStoryCounts = {
  tasks: ConsoleStoryCountPair;
  stories: ConsoleStoryCountPair;
};

export type ComputeConsoleStoryCountsInput = {
  allStories: ConsoleStoryEntry[];
  showDone: boolean;
  displayedStories: ConsoleStoryRenderEntry[];
};

const sumBadgeCounts = (entries: ConsoleStoryRenderEntry[]): number =>
  entries.reduce((sum, entry) => sum + entry.badgeCount, 0);

export const computeConsoleStoryCounts = ({
  allStories,
  showDone,
  displayedStories,
}: ComputeConsoleStoryCountsInput): ConsoleStoryCounts => {
  const unfilteredStories = buildConsoleStoryRenderEntries({
    stories: allStories,
    effectiveStatusSelection: [],
    showDone,
    hideTriggered: false,
    hideEmptyStories: false,
  });
  return {
    tasks: {
      filtered: sumBadgeCounts(displayedStories),
      total: sumBadgeCounts(unfilteredStories),
    },
    stories: {
      filtered: displayedStories.length,
      total: unfilteredStories.length,
    },
  };
};
