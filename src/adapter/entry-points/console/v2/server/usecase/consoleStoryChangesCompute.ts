import type { ConsoleStoryChange } from '../domain/consoleStoryChange';
import type { ConsoleStory } from '../domain/consoleStory';

const consoleStoryEquals = (left: ConsoleStory, right: ConsoleStory): boolean =>
  left.storyOptionId === right.storyOptionId &&
  left.name === right.name &&
  left.color === right.color &&
  left.description === right.description &&
  left.order === right.order &&
  left.openItemCount === right.openItemCount &&
  left.storyViewUrl === right.storyViewUrl;

export const consoleStoryChangesCompute = (
  recordedStories: ConsoleStory[],
  currentStories: ConsoleStory[],
): ConsoleStoryChange[] => {
  const recordedById = new Map(
    recordedStories.map((story) => [story.storyOptionId, story]),
  );
  const currentIds = new Set(
    currentStories.map((story) => story.storyOptionId),
  );
  const changes: ConsoleStoryChange[] = [];
  for (const story of currentStories) {
    const recordedStory = recordedById.get(story.storyOptionId);
    if (
      recordedStory === undefined ||
      !consoleStoryEquals(recordedStory, story)
    )
      changes.push({ kind: 'upsertStory', story });
  }
  for (const story of recordedStories) {
    if (!currentIds.has(story.storyOptionId))
      changes.push({ kind: 'deleteStory', storyOptionId: story.storyOptionId });
  }
  return changes;
};
