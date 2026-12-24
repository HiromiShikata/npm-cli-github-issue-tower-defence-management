import type { ConsoleStoryRenderEntry } from './consoleStoryHideFilters';

export const CONSOLE_STORY_SEARCH_QUERY_PARAM = 'q';

const decodeSearchValue = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const readConsoleStorySearchQueryFromSearch = (
  search: string,
): string => {
  const parameter = search
    .replace(/^\?/, '')
    .split('&')
    .find((part) => {
      const separator = part.indexOf('=');
      return (
        (separator === -1 ? part : part.slice(0, separator)) ===
        CONSOLE_STORY_SEARCH_QUERY_PARAM
      );
    });
  if (parameter === undefined) return '';
  const separator = parameter.indexOf('=');
  return decodeSearchValue(
    separator === -1 ? '' : parameter.slice(separator + 1),
  );
};

export const writeConsoleStorySearchQueryIntoSearch = (
  search: string,
  query: string,
): string => {
  const parts = search
    .replace(/^\?/, '')
    .split('&')
    .filter((part) => part !== '');
  const firstQueryIndex = parts.findIndex((part) => {
    const separator = part.indexOf('=');
    return (
      (separator === -1 ? part : part.slice(0, separator)) ===
      CONSOLE_STORY_SEARCH_QUERY_PARAM
    );
  });
  const remainingParts = parts.filter((part) => {
    const separator = part.indexOf('=');
    return (
      (separator === -1 ? part : part.slice(0, separator)) !==
      CONSOLE_STORY_SEARCH_QUERY_PARAM
    );
  });
  if (query !== '') {
    const queryPart = `${CONSOLE_STORY_SEARCH_QUERY_PARAM}=${encodeURIComponent(query)}`;
    remainingParts.splice(
      firstQueryIndex < 0 ? remainingParts.length : firstQueryIndex,
      0,
      queryPart,
    );
  }
  return remainingParts.length === 0 ? '' : `?${remainingParts.join('&')}`;
};

export const matchesConsoleStorySearchQuery = (
  query: string,
  text: string,
): boolean => query === '' || text.toLowerCase().includes(query.toLowerCase());

export type ConsoleStorySearchRenderEntry = ConsoleStoryRenderEntry & {
  expandedBySearch: boolean;
};

export const searchConsoleStoryRenderEntries = ({
  entries,
  query,
  hideEmptyStories,
}: {
  entries: ConsoleStoryRenderEntry[];
  query: string;
  hideEmptyStories: boolean;
}): ConsoleStorySearchRenderEntry[] =>
  entries.flatMap((renderEntry) => {
    if (query === '') return [{ ...renderEntry, expandedBySearch: false }];
    const storyMatches =
      matchesConsoleStorySearchQuery(query, renderEntry.entry.storyName) ||
      matchesConsoleStorySearchQuery(
        query,
        renderEntry.entry.description ?? '',
      );
    const visibleItems = storyMatches
      ? renderEntry.visibleItems
      : renderEntry.visibleItems.filter((item) =>
          matchesConsoleStorySearchQuery(query, item.title),
        );
    if (!storyMatches && visibleItems.length === 0) return [];
    if (hideEmptyStories && visibleItems.length === 0 && !query.includes(' ')) {
      return [];
    }
    return [
      {
        ...renderEntry,
        visibleItems,
        badgeCount: storyMatches ? renderEntry.badgeCount : visibleItems.length,
        expandedBySearch: !storyMatches,
      },
    ];
  });
