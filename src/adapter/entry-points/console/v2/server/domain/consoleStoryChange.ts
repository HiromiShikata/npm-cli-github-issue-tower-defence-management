import type { ConsoleStory } from './consoleStory';

export type ConsoleStoryChange =
  | { kind: 'upsertStory'; story: ConsoleStory }
  | { kind: 'deleteStory'; storyOptionId: string };
