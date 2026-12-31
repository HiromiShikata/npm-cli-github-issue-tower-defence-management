import type { Story } from '../../../../domain/Story';

const STORY_COLOR_ORDER: readonly string[] = [
  'RED',
  'YELLOW',
  'BLUE',
  'GREEN',
  'ORANGE',
  'PINK',
  'PURPLE',
  'GRAY',
];

const colorRank = (color: string): number => {
  const index = STORY_COLOR_ORDER.indexOf(color);
  return index === -1 ? STORY_COLOR_ORDER.length : index;
};

export const storiesOrderedByColor = (stories: Story[]): Story[] =>
  [...stories]
    .sort(
      (left, right) =>
        colorRank(left.color) - colorRank(right.color) ||
        left.order - right.order,
    )
    .map((story, order) => ({ ...story, order }));
