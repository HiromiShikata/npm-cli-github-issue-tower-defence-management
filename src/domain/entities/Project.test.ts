import { buildStoryListWithNew, isUserOwnedProjectUrl } from './Project';
import type { FieldOption, StoryListEntry } from './Project';

const story = (
  id: string,
  name: string,
  color: FieldOption['color'],
): StoryListEntry => ({ id, name, color, description: '' });

describe('buildStoryListWithNew', () => {
  it.each<{
    name: string;
    existingStories: StoryListEntry[];
    newName: string;
    color: FieldOption['color'];
    expectedIndex: number;
  }>([
    {
      name: 'inserts before the first matching color',
      existingStories: [
        story('regular', 'No story', 'GRAY'),
        story('red', 'Red', 'RED'),
        story('yellow', 'Yellow', 'YELLOW'),
        story('blue-1', 'Blue one', 'BLUE'),
        story('blue-2', 'Blue two', 'BLUE'),
        story('gray', 'Gray', 'GRAY'),
      ],
      newName: 'New blue',
      color: 'BLUE',
      expectedIndex: 3,
    },
    {
      name: 'inserts before the first later color when the color is absent',
      existingStories: [
        story('regular', 'No story', 'GRAY'),
        story('red', 'Red', 'RED'),
        story('yellow', 'Yellow', 'YELLOW'),
        story('blue-1', 'Blue one', 'BLUE'),
        story('blue-2', 'Blue two', 'BLUE'),
        story('gray', 'Gray', 'GRAY'),
      ],
      newName: 'New green',
      color: 'GREEN',
      expectedIndex: 5,
    },
    {
      name: 'appends when no later color exists',
      existingStories: [
        story('regular', 'No story', 'GRAY'),
        story('red', 'Red', 'RED'),
        story('yellow', 'Yellow', 'YELLOW'),
      ],
      newName: 'New gray',
      color: 'GRAY',
      expectedIndex: 3,
    },
    {
      name: 'inserts before the topmost duplicate',
      existingStories: [
        story('regular', 'No story', 'GRAY'),
        story('red-1', 'Red one', 'RED'),
        story('red-2', 'Red two', 'RED'),
        story('yellow', 'Yellow', 'YELLOW'),
      ],
      newName: 'New red',
      color: 'RED',
      expectedIndex: 1,
    },
    {
      name: 'appends after the regular option when it is the only option',
      existingStories: [story('regular', 'No story', 'GRAY')],
      newName: 'New pink',
      color: 'PINK',
      expectedIndex: 1,
    },
    {
      name: 'keeps the regular option at index zero',
      existingStories: [story('regular', 'No story', 'GRAY')],
      newName: 'New red',
      color: 'RED',
      expectedIndex: 1,
    },
  ])('places $name', ({ existingStories, newName, color, expectedIndex }) => {
    const result = buildStoryListWithNew(existingStories, newName, color);
    expect(result[expectedIndex]).toEqual({
      id: null,
      name: newName,
      color,
      description: '',
    });
    expect(result.map(({ name: storyName }) => storyName)).toEqual([
      ...existingStories
        .map(({ name: storyName }) => storyName)
        .slice(0, expectedIndex),
      newName,
      ...existingStories
        .map(({ name: storyName }) => storyName)
        .slice(expectedIndex),
    ]);
  });

  it('returns only the new entry for an empty list', () => {
    expect(buildStoryListWithNew([], 'New story', 'BLUE')).toEqual([
      { id: null, name: 'New story', color: 'BLUE', description: '' },
    ]);
  });

  it('returns the existing list when the name already exists', () => {
    const existingStories = [story('existing', 'Existing story', 'BLUE')];
    expect(
      buildStoryListWithNew(existingStories, 'Existing story', 'RED'),
    ).toEqual(existingStories);
  });

  it('does not mutate the input array', () => {
    const existingStories = [
      story('regular', 'No story', 'GRAY'),
      story('red', 'Red', 'RED'),
    ];
    const snapshot = structuredClone(existingStories);
    buildStoryListWithNew(existingStories, 'New story', 'BLUE');
    expect(existingStories).toEqual(snapshot);
  });
});

describe('isUserOwnedProjectUrl', () => {
  it.each<{ projectUrl: string; expected: boolean }>([
    {
      projectUrl: 'https://github.com/users/example-user/projects/1',
      expected: true,
    },
    {
      projectUrl: 'https://github.com/orgs/example-org/projects/1',
      expected: false,
    },
    { projectUrl: 'https://github.com/users/example-user', expected: false },
    {
      projectUrl: 'https://example.com/users/example-user/projects/1',
      expected: false,
    },
    { projectUrl: '', expected: false },
  ])('returns $expected for $projectUrl', ({ projectUrl, expected }) => {
    expect(isUserOwnedProjectUrl(projectUrl)).toBe(expected);
  });
});
