import type { ConsoleProject } from '../../domain/consoleProject';

export type ConsoleProjectRecordRepository = {
  load: (projectCode: string) => Promise<ConsoleProject | undefined>;
  save: (projectCode: string, project: ConsoleProject) => Promise<void>;
};
