import type { ConsoleStoryEntry } from './types';

const storyEntryWriteFields = (story: ConsoleStoryEntry) => [
  story.storyOptionId,
  story.storyName,
  story.color,
  story.description,
];

export const storyEntriesMatchWrittenFields = (
  left: readonly ConsoleStoryEntry[],
  right: readonly ConsoleStoryEntry[],
): boolean =>
  left.length === right.length &&
  left.every(
    (story, index) =>
      JSON.stringify(storyEntryWriteFields(story)) ===
      JSON.stringify(storyEntryWriteFields(right[index])),
  );
