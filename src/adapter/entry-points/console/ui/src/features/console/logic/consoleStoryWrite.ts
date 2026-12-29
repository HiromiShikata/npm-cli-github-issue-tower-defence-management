import { sortFieldOptionsByColor } from '../../../../../../../../domain/entities/FieldOptionColorOrder';
import type { ConsoleColor, ConsoleStoryEntry } from './types';

export type ConsoleStoryWrite =
  | {
      type: 'reorder';
      storyOptionId: string;
      direction: 'up' | 'down';
      targetStoryOptionId?: string;
    }
  | { type: 'sort_by_color' }
  | { type: 'color'; storyOptionId: string; color: ConsoleColor }
  | { type: 'delete'; storyOptionId: string }
  | { type: 'rename'; storyOptionId: string; newName: string }
  | {
      type: 'update_description';
      storyOptionId: string;
      newDescription: string;
    };

export const applyConsoleStoryWrite = (
  stories: ConsoleStoryEntry[],
  write: ConsoleStoryWrite,
): ConsoleStoryEntry[] => {
  if (write.type === 'sort_by_color') {
    return sortFieldOptionsByColor(stories);
  }
  if (write.type === 'delete') {
    return stories.filter(
      (story) => story.storyOptionId !== write.storyOptionId,
    );
  }
  if (write.type === 'color') {
    const storyIndex = stories.findIndex(
      (story) => story.storyOptionId === write.storyOptionId,
    );
    if (storyIndex < 0) {
      return [...stories];
    }
    return stories.map((story, index) =>
      index === storyIndex ? { ...story, color: write.color } : story,
    );
  }
  if (write.type === 'rename' || write.type === 'update_description') {
    const storyIndex = stories.findIndex(
      (story) => story.storyOptionId === write.storyOptionId,
    );
    if (storyIndex < 0) {
      return [...stories];
    }
    return stories.map((story, index) =>
      index === storyIndex
        ? write.type === 'rename'
          ? { ...story, storyName: write.newName }
          : { ...story, description: write.newDescription }
        : story,
    );
  }
  const storyIndex = stories.findIndex(
    (story) => story.storyOptionId === write.storyOptionId,
  );
  const targetIndex =
    write.targetStoryOptionId === undefined
      ? storyIndex + (write.direction === 'up' ? -1 : 1)
      : stories.findIndex(
          (story) => story.storyOptionId === write.targetStoryOptionId,
        );
  if (
    storyIndex < 0 ||
    targetIndex < 0 ||
    targetIndex >= stories.length ||
    targetIndex === storyIndex
  ) {
    return [...stories];
  }
  const reorderedStories = [...stories];
  const [storyToMove] = reorderedStories.splice(storyIndex, 1);
  const adjustedTargetIndex = targetIndex - (targetIndex > storyIndex ? 1 : 0);
  const insertionIndex =
    write.direction === 'up' ? adjustedTargetIndex : adjustedTargetIndex + 1;
  reorderedStories.splice(insertionIndex, 0, storyToMove);
  return reorderedStories;
};
