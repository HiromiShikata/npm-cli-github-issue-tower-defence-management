import type { ProjectItem } from './ProjectItem';

export type Story = {
  storyOptionId: string;
  name: string;
  color: string;
  description: string;
  order: number;
};

export type StoryGroup = {
  story: Story;
  items: ProjectItem[];
};

export type ProjectItemStoryArrangement = {
  story: Story | null;
  items: ProjectItem[];
};

export const groupProjectItemsByStory = (
  stories: Story[],
  items: ProjectItem[],
): StoryGroup[] =>
  [...stories]
    .sort((leftStory, rightStory) => leftStory.order - rightStory.order)
    .map((story) => ({
      story,
      items: items.filter((item) => item.storyOptionId === story.storyOptionId),
    }));

export const projectItemsArrangeByStory = (
  stories: readonly Story[],
  items: readonly ProjectItem[],
): ProjectItemStoryArrangement[] => {
  const storyByOptionId = new Map(
    stories.map((story) => [story.storyOptionId, story]),
  );
  const arrangedItemsByStory = new Map<string, ProjectItem[]>();
  const unassignedItems: ProjectItem[] = [];

  items.forEach((item) => {
    const story =
      item.storyOptionId === null
        ? null
        : (storyByOptionId.get(item.storyOptionId) ?? null);
    if (story === null) {
      unassignedItems.push(item);
      return;
    }

    const storyItems = arrangedItemsByStory.get(story.storyOptionId) ?? [];
    storyItems.push(item);
    arrangedItemsByStory.set(story.storyOptionId, storyItems);
  });

  const arrangeItemsByBoardPosition = (storyItems: ProjectItem[]) =>
    storyItems
      .map((item, inputIndex) => ({ item, inputIndex }))
      .sort((left, right) => {
        if (left.item.boardPosition === undefined) {
          return right.item.boardPosition === undefined
            ? left.inputIndex - right.inputIndex
            : 1;
        }
        if (right.item.boardPosition === undefined) {
          return -1;
        }
        return (
          left.item.boardPosition - right.item.boardPosition ||
          left.inputIndex - right.inputIndex
        );
      })
      .map(({ item }) => item);

  const arrangements = [...stories]
    .sort((leftStory, rightStory) => leftStory.order - rightStory.order)
    .flatMap((story) => {
      const storyItems = arrangedItemsByStory.get(story.storyOptionId);
      return storyItems === undefined
        ? []
        : [{ story, items: arrangeItemsByBoardPosition(storyItems) }];
    });

  return unassignedItems.length === 0
    ? arrangements
    : [
        ...arrangements,
        { story: null, items: arrangeItemsByBoardPosition(unassignedItems) },
      ];
};
