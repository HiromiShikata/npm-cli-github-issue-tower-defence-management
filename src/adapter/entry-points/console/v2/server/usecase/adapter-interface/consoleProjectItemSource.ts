import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleProject } from '../../domain/consoleProject';
import type { ConsoleStory } from '../../domain/consoleStory';

export type ConsoleProjectItemSourceResult =
  | {
      kind: 'found';
      project: ConsoleProject;
      stories: ConsoleStory[];
      projectItems: ConsoleProjectItem[];
      generatedAt?: string;
    }
  | { kind: 'found'; projectItems: ConsoleProjectItem[] }
  | { kind: 'unknownProject' };

export type ConsoleProjectItemSource = {
  readCurrent: (projectCode: string) => Promise<ConsoleProjectItemSourceResult>;
};
