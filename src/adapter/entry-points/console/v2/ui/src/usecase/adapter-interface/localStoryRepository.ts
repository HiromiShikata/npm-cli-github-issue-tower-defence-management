import type { Story } from '../../domain/Story';
export type LocalStoryRepository = {
  listByProject: (pjcode: string) => Promise<Story[]>;
  replaceAll: (pjcode: string, stories: Story[]) => Promise<void>;
};
