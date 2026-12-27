import type { ConsoleStory } from '../domain/consoleStory';
import { consoleStoryChangesCompute } from './consoleStoryChangesCompute';

const story = (storyOptionId: string, name = 'Story'): ConsoleStory => ({
  storyOptionId,
  name,
  color: 'BLUE',
  description: 'Description',
  order: 0,
});

describe('consoleStoryChangesCompute', () => {
  it('upserts a story when an optional overview field differs', () => {
    const cases: Array<keyof ConsoleStory> = ['openItemCount', 'storyViewUrl'];
    const changedValues: Record<
      keyof ConsoleStory,
      string | number | undefined
    > = {
      storyOptionId: undefined,
      name: undefined,
      color: undefined,
      description: undefined,
      order: undefined,
      openItemCount: 2,
      storyViewUrl: 'https://github.com/orgs/owner/projects/1/views/1',
    };

    for (const field of cases) {
      expect(
        consoleStoryChangesCompute(
          [story('story-1')],
          [{ ...story('story-1'), [field]: changedValues[field] }],
        ),
      ).toEqual([
        {
          kind: 'upsertStory',
          story: { ...story('story-1'), [field]: changedValues[field] },
        },
      ]);
    }
  });

  it('upserts current stories that are new or differ, then deletes missing recorded stories', () => {
    const recordedStories = [story('same'), story('removed')];
    const currentStories = [story('same', 'Changed'), story('new')];

    expect(consoleStoryChangesCompute(recordedStories, currentStories)).toEqual(
      [
        { kind: 'upsertStory', story: currentStories[0] },
        { kind: 'upsertStory', story: currentStories[1] },
        { kind: 'deleteStory', storyOptionId: 'removed' },
      ],
    );
  });

  it('returns no changes for identical lists and upserts every current story when recording is empty', () => {
    const currentStories = [story('first'), { ...story('second'), order: 1 }];

    expect(consoleStoryChangesCompute(currentStories, currentStories)).toEqual(
      [],
    );
    expect(consoleStoryChangesCompute([], currentStories)).toEqual(
      currentStories.map((currentStory) => ({
        kind: 'upsertStory',
        story: currentStory,
      })),
    );
  });
});
