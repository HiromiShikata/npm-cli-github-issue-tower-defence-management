import type { ConsoleChangeLog } from '../../domain/consoleChangeLog';

export type ConsoleChangeLogRepository = {
  load: (projectCode: string) => Promise<ConsoleChangeLog | undefined>;
  save: (log: ConsoleChangeLog) => Promise<void>;
};
