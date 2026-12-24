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
