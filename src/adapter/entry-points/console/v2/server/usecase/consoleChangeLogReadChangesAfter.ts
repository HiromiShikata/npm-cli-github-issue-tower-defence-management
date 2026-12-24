import {
  consoleChangeLogReadAfter,
  type ConsoleChangeLogReadResult,
} from '../domain/consoleChangeLog';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';

export type ConsoleChangeLogReadChangesAfterDependencies = {
  changeLogRepository: ConsoleChangeLogRepository;
};

export type ConsoleChangeLogReadChangesAfterResult =
  ConsoleChangeLogReadResult | { kind: 'unknownProject' };

export const consoleChangeLogReadChangesAfter =
  (dependencies: ConsoleChangeLogReadChangesAfterDependencies) =>
  async (
    projectCode: string,
    cursorRevision: number,
  ): Promise<ConsoleChangeLogReadChangesAfterResult> => {
    const log = await dependencies.changeLogRepository.load(projectCode);
    if (log === undefined) {
      return { kind: 'unknownProject' };
    }
    return consoleChangeLogReadAfter(log, cursorRevision);
  };
