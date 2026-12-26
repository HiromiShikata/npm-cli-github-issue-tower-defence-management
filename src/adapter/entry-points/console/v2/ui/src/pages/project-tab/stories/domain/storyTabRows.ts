import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { Story } from '../../../../domain/Story';

export const HIDDEN_STORY_COLOR = 'GRAY';
export const DONE_ITEM_STATUS = 'Done';

export type StoryTabRow = {
  storyOptionId: string;
  name: string;
  color: string;
  description: string;
  badgeCount: number;
  items: ProjectItem[];
  isSearchExpanded?: boolean;
};

export type StoryTabSummary = {
  visibleStoryCount: number;
  totalStoryCount: number;
  visibleTaskCount: number;
  totalTaskCount: number;
};

type StoryTabInput = {
  stories: Story[];
  items: ProjectItem[];
  filter: StoryTabFilter;
};

export type StoryTabFilter = {
  searchQuery: string;
  selectedStatuses: string[] | null;
  hideArchived: boolean;
  hideTriggered: boolean;
  hideEmpty: boolean;
};

export const DEFAULT_STORY_TAB_FILTER: StoryTabFilter = {
  searchQuery: '',
  selectedStatuses: null,
  hideArchived: true,
  hideTriggered: false,
  hideEmpty: false,
};

const isTriggered = (item: ProjectItem): boolean =>
  item.dependedIssueUrls.length > 0 ||
  item.nextActionDate !== null ||
  item.nextActionHour !== null;

const isItemOfStory = (item: ProjectItem, story: Story): boolean =>
  item.storyOptionId === story.storyOptionId;

const itemsOfStory = (
  story: Story,
  items: ProjectItem[],
  filter: StoryTabFilter,
) =>
  items.filter((item) => {
    if (!isItemOfStory(item, story) || item.isClosed) return false;
    if (filter.selectedStatuses === null && item.status === DONE_ITEM_STATUS)
      return false;
    if (
      filter.selectedStatuses !== null &&
      filter.selectedStatuses.length > 0 &&
      !filter.selectedStatuses.includes(item.status ?? '')
    )
      return false;
    return !filter.hideTriggered || !isTriggered(item);
  });

const matches = (query: string, value: string): boolean =>
  query === '' || value.toLowerCase().includes(query.toLowerCase());

export const buildStoryTabRows = ({
  stories,
  items,
  filter,
}: StoryTabInput): StoryTabRow[] =>
  [...stories]
    .sort((leftStory, rightStory) => leftStory.order - rightStory.order)
    .filter(
      (story) => !filter.hideArchived || story.color !== HIDDEN_STORY_COLOR,
    )
    .map((story) => {
      const allStoryItems = itemsOfStory(story, items, filter);
      const hasStoryItems = items.some((item) => isItemOfStory(item, story));
      const storyMatches =
        matches(filter.searchQuery, story.name) ||
        matches(filter.searchQuery, story.description);
      const storyItems = storyMatches
        ? allStoryItems
        : allStoryItems.filter((item) =>
            matches(filter.searchQuery, item.title),
          );
      if (filter.hideEmpty && storyItems.length === 0) return null;
      if (
        filter.selectedStatuses !== null &&
        filter.selectedStatuses.length > 0 &&
        hasStoryItems &&
        storyItems.length === 0
      )
        return null;
      if (!storyMatches && filter.searchQuery !== '' && storyItems.length === 0)
        return null;
      const badgeCount =
        filter.selectedStatuses !== null && filter.selectedStatuses.length > 0
          ? storyItems.length
          : storyItems.filter((item) => item.status !== DONE_ITEM_STATUS)
              .length;
      return {
        storyOptionId: story.storyOptionId,
        name: story.name,
        color: story.color,
        description: story.description,
        badgeCount,
        items: storyItems,
        isSearchExpanded: filter.searchQuery !== '' && !storyMatches,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

export const buildStoryTabSummary = ({
  stories,
  items,
  filter,
}: StoryTabInput): StoryTabSummary => {
  const visibleStories = stories.filter(
    (story) => !filter.hideArchived || story.color !== HIDDEN_STORY_COLOR,
  );
  const totalTaskCount = items.filter((item) =>
    stories.some((story) => isItemOfStory(item, story)),
  ).length;
  const visibleTaskCount = visibleStories.reduce(
    (count, story) => count + itemsOfStory(story, items, filter).length,
    0,
  );
  return {
    visibleStoryCount: visibleStories.length,
    totalStoryCount: stories.length,
    visibleTaskCount,
    totalTaskCount,
  };
};

export const isStoryTabTaskReactivationPending = (
  item: ProjectItem,
  now: Date,
): boolean =>
  item.dependedIssueUrls.length > 0 ||
  (item.nextActionDate !== null &&
    item.nextActionDate.getTime() > now.getTime()) ||
  (item.nextActionDate === null &&
    item.nextActionHour !== null &&
    item.nextActionHour > now.getUTCHours());
