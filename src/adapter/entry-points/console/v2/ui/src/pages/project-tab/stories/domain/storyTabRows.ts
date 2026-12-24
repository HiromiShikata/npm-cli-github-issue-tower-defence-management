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
};

const isVisibleStory = (story: Story): boolean =>
  story.color !== HIDDEN_STORY_COLOR;

const isVisibleItem = (item: ProjectItem): boolean =>
  !item.isClosed && item.status !== DONE_ITEM_STATUS;

const isItemOfStory = (item: ProjectItem, story: Story): boolean =>
  item.storyOptionId === story.storyOptionId;

const visibleItemsOfStory = (
  story: Story,
  items: ProjectItem[],
): ProjectItem[] =>
  items.filter((item) => isItemOfStory(item, story) && isVisibleItem(item));

export const buildStoryTabRows = ({
  stories,
  items,
}: StoryTabInput): StoryTabRow[] =>
  [...stories]
    .sort((leftStory, rightStory) => leftStory.order - rightStory.order)
    .filter(isVisibleStory)
    .map((story) => {
      const storyItems = visibleItemsOfStory(story, items);
      return {
        storyOptionId: story.storyOptionId,
        name: story.name,
        color: story.color,
        description: story.description,
        badgeCount: storyItems.length,
        items: storyItems,
      };
    });

export const buildStoryTabSummary = ({
  stories,
  items,
}: StoryTabInput): StoryTabSummary => {
  const visibleStories = stories.filter(isVisibleStory);
  const totalTaskCount = items.filter((item) =>
    stories.some((story) => isItemOfStory(item, story)),
  ).length;
  const visibleTaskCount = visibleStories.reduce(
    (count, story) => count + visibleItemsOfStory(story, items).length,
    0,
  );
  return {
    visibleStoryCount: visibleStories.length,
    totalStoryCount: stories.length,
    visibleTaskCount,
    totalTaskCount,
  };
};
