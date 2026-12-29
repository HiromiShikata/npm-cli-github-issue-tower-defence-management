import type { ConsoleColor, ConsoleStoryEntry } from './types';

export const consoleStoryEntriesFromWriteResult = (
  result: unknown,
  confirmedStories: ConsoleStoryEntry[],
): ConsoleStoryEntry[] | null => {
  const rawStories = Array.isArray(result)
    ? result
    : typeof result === 'object' &&
        result !== null &&
        'stories' in result &&
        Array.isArray(result.stories)
      ? result.stories
      : null;
  if (rawStories === null) return null;
  const entries: ConsoleStoryEntry[] = [];
  for (const rawStory of rawStories) {
    if (
      typeof rawStory !== 'object' ||
      rawStory === null ||
      !('id' in rawStory) ||
      typeof rawStory.id !== 'string' ||
      !('name' in rawStory) ||
      typeof rawStory.name !== 'string' ||
      !('color' in rawStory) ||
      typeof rawStory.color !== 'string'
    ) {
      return null;
    }
    const confirmedStory = confirmedStories.find(
      (entry) => entry.storyOptionId === rawStory.id,
    );
    if (
      confirmedStory !== undefined &&
      confirmedStory.storyName === rawStory.name &&
      confirmedStory.color === rawStory.color
    ) {
      entries.push(confirmedStory);
      continue;
    }
    entries.push({
      storyOptionId: rawStory.id,
      storyName: rawStory.name,
      color: rawStory.color as ConsoleColor,
      description: confirmedStory?.description ?? '',
      openItemCount: confirmedStory?.openItemCount ?? 0,
      storyViewUrl: confirmedStory?.storyViewUrl ?? null,
      items: confirmedStory?.items ?? [],
    });
  }
  return entries;
};
