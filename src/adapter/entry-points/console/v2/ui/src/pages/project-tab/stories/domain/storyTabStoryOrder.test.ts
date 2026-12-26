import { describe, expect, it } from 'vitest';
import type { Story } from '../../../../domain/Story';
import { storiesOrderedByColor } from './storyTabStoryOrder';

const story = (storyOptionId: string, color: string, order: number): Story => ({
  storyOptionId,
  name: storyOptionId,
  color,
  description: '',
  order,
});

describe('storiesOrderedByColor', () => {
  it.each([
    {
      name: 'orders by the field colour sequence and renumbers from zero',
      input: [
        story('planning', 'BLUE', 0),
        story('triggered', 'RED', 1),
        story('empty', 'GREEN', 2),
      ],
      expected: [
        { storyOptionId: 'triggered', order: 0 },
        { storyOptionId: 'planning', order: 1 },
        { storyOptionId: 'empty', order: 2 },
      ],
    },
    {
      name: 'keeps the existing order between stories of the same colour',
      input: [story('second-blue', 'BLUE', 1), story('first-blue', 'BLUE', 0)],
      expected: [
        { storyOptionId: 'first-blue', order: 0 },
        { storyOptionId: 'second-blue', order: 1 },
      ],
    },
    {
      name: 'places a colour outside the sequence after the known colours',
      input: [story('unknown', 'TEAL', 0), story('red', 'RED', 1)],
      expected: [
        { storyOptionId: 'red', order: 0 },
        { storyOptionId: 'unknown', order: 1 },
      ],
    },
  ])('$name', ({ input, expected }) => {
    expect(
      storiesOrderedByColor(input).map(({ storyOptionId, order }) => ({
        storyOptionId,
        order,
      })),
    ).toEqual(expected);
  });
});
