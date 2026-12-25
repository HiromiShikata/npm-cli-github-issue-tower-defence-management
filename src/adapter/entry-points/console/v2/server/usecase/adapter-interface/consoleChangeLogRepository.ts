import type {
  ConsoleChangeLog,
  ConsoleLogChange,
} from '../../domain/consoleChangeLog';

export type ConsoleChangeLogRepository = {
  load: (
    projectCode: string,
  ) => Promise<ConsoleChangeLog<ConsoleLogChange> | undefined>;
  save: (log: ConsoleChangeLog<ConsoleLogChange>) => Promise<void>;
};
