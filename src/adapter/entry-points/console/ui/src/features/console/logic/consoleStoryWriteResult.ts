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
    const storyOptionId =
      typeof rawStory === 'object' && rawStory !== null && 'id' in rawStory
        ? rawStory.id
        : typeof rawStory === 'object' &&
            rawStory !== null &&
            'storyOptionId' in rawStory
          ? rawStory.storyOptionId
          : null;
    const storyName =
      typeof rawStory === 'object' && rawStory !== null && 'name' in rawStory
        ? rawStory.name
        : typeof rawStory === 'object' &&
            rawStory !== null &&
            'storyName' in rawStory
          ? rawStory.storyName
          : null;
    if (
      typeof rawStory !== 'object' ||
      rawStory === null ||
      typeof storyOptionId !== 'string' ||
      typeof storyName !== 'string' ||
      !('color' in rawStory) ||
      typeof rawStory.color !== 'string'
    ) {
      return null;
    }
    const confirmedStory = confirmedStories.find(
      (entry) => entry.storyOptionId === storyOptionId,
    );
    if (
      confirmedStory !== undefined &&
      confirmedStory.storyName === storyName &&
      confirmedStory.color === rawStory.color
    ) {
      entries.push(confirmedStory);
      continue;
    }
    entries.push({
      storyOptionId,
      storyName,
      color: rawStory.color as ConsoleColor,
      description: confirmedStory?.description ?? '',
      openItemCount: confirmedStory?.openItemCount ?? 0,
      storyViewUrl: confirmedStory?.storyViewUrl ?? null,
      items: confirmedStory?.items ?? [],
    });
  }
  return entries;
};
