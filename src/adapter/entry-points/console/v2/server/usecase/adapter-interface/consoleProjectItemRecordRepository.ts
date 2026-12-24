import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';

export type ConsoleProjectItemRecordRepository = {
  load: (projectCode: string) => Promise<ConsoleProjectItem[] | undefined>;
  save: (
    projectCode: string,
    projectItems: ConsoleProjectItem[],
  ) => Promise<void>;
};
