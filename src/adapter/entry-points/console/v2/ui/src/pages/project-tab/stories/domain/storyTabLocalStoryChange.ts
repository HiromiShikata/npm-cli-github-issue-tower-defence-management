import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { Story } from '../../../../domain/Story';

export const storiesAfterDeletion = (
  stories: Story[],
  deletedStoryOptionId: string,
): Story[] =>
  stories.filter((story) => story.storyOptionId !== deletedStoryOptionId);

export const itemsAfterStoryDeletion = (
  items: ProjectItem[],
  deletedStoryOptionId: string,
): ProjectItem[] =>
  items.map((item) =>
    item.storyOptionId === deletedStoryOptionId
      ? { ...item, storyOptionId: null }
      : item,
  );
