import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import type {
  ConsoleChangeLogAppendDependencies,
  ConsoleChangeLogAppendResult,
} from './consoleChangeLogAppendProjectItemChanges';
import { consoleChangeLogAppendProjectItemChanges } from './consoleChangeLogAppendProjectItemChanges';

export type ConsoleChangeLogReadFullSnapshotResult =
  | {
      kind: 'snapshot';
      latestRevision: number;
      projectItems: ConsoleProjectItem[];
    }
  | { kind: 'unknownProject' }
  | { kind: 'invalidRetainedEntryLimit' }
  | { kind: 'recordedStateMissing' };

export const consoleChangeLogReadFullSnapshot =
  (
    dependencies: ConsoleChangeLogAppendDependencies,
    retainedEntryLimit: number,
  ) =>
  async (
    projectCode: string,
  ): Promise<ConsoleChangeLogReadFullSnapshotResult> => {
    const result: ConsoleChangeLogAppendResult =
      await consoleChangeLogAppendProjectItemChanges(
        dependencies,
        retainedEntryLimit,
      )(projectCode);
    if (result.kind === 'appended' || result.kind === 'unchanged') {
      return {
        kind: 'snapshot',
        latestRevision: result.latestRevision,
        projectItems: result.projectItems,
      };
    }
    return result;
  };
