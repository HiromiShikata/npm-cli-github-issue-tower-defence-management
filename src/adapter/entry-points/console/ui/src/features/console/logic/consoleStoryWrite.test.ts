import { applyConsoleStoryWrite } from './consoleStoryWrite';
import type { ConsoleStoryEntry } from './types';

const story = (
  storyOptionId: string,
  storyName: string,
  color: ConsoleStoryEntry['color'],
): ConsoleStoryEntry => ({
  storyName,
  storyOptionId,
  color,
  description: '',
  openItemCount: 0,
  storyViewUrl: null,
  items: [],
});

describe('applyConsoleStoryWrite', () => {
  const stories = [
    story('red', 'Red story', 'RED'),
    story('blue', 'Blue story', 'BLUE'),
    story('green', 'Green story', 'GREEN'),
  ];

  const cases: {
    name: string;
    write: Parameters<typeof applyConsoleStoryWrite>[1];
    expected: ConsoleStoryEntry[];
  }[] = [
    {
      name: 'moves a story up using its adjacent index',
      write: { type: 'reorder', storyOptionId: 'green', direction: 'up' },
      expected: [stories[0], stories[2], stories[1]],
    },
    {
      name: 'moves a story down to a target index',
      write: {
        type: 'reorder',
        storyOptionId: 'red',
        direction: 'down',
        targetStoryOptionId: 'green',
      },
      expected: [stories[1], stories[2], stories[0]],
    },
    {
      name: 'sorts stories in field color order',
      write: { type: 'sort_by_color' },
      expected: [stories[0], stories[1], stories[2]],
    },
    {
      name: 'deletes the identified story',
      write: { type: 'delete', storyOptionId: 'blue' },
      expected: [stories[0], stories[2]],
    },
    {
      name: 'renames the identified story',
      write: {
        type: 'rename',
        storyOptionId: 'blue',
        newName: 'Renamed story',
      },
      expected: [
        stories[0],
        story('blue', 'Renamed story', 'BLUE'),
        stories[2],
      ],
    },
    {
      name: 'updates the identified story description',
      write: {
        type: 'update_description',
        storyOptionId: 'blue',
        newDescription: 'Updated description',
      },
      expected: [
        stories[0],
        { ...stories[1], description: 'Updated description' },
        stories[2],
      ],
    },
    {
      name: 'changes the identified story color',
      write: { type: 'color', storyOptionId: 'blue', color: 'GREEN' },
      expected: [stories[0], { ...stories[1], color: 'GREEN' }, stories[2]],
    },
    {
      name: 'leaves the list unchanged for an unknown story id',
      write: { type: 'delete', storyOptionId: 'missing' },
      expected: stories,
    },
  ];

  it('applies every supported story write without mutating the input list', () => {
    for (const { write, expected } of cases) {
      const result = applyConsoleStoryWrite(stories, write);

      expect(result).toEqual(expected);
      expect(result).not.toBe(stories);
    }
  });
});
