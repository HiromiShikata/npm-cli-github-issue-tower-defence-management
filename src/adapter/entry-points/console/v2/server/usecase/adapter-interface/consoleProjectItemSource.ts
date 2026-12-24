import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';

export type ConsoleProjectItemSourceResult =
  | { kind: 'found'; projectItems: ConsoleProjectItem[] }
  | { kind: 'unknownProject' };

export type ConsoleProjectItemSource = {
  readCurrent: (projectCode: string) => Promise<ConsoleProjectItemSourceResult>;
};
