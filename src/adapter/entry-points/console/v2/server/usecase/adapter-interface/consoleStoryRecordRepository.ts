import type { ConsoleStory } from '../../domain/consoleStory';

export type ConsoleStoryRecordRepository = {
  load: (projectCode: string) => Promise<ConsoleStory[] | undefined>;
  save: (projectCode: string, stories: ConsoleStory[]) => Promise<void>;
};
