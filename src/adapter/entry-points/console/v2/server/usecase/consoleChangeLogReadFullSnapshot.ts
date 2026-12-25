import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import type { ConsoleProject } from '../domain/consoleProject';
import type { ConsoleStory } from '../domain/consoleStory';
import type {
  ConsoleChangeLogAppendDependencies,
  ConsoleChangeLogAppendResult,
} from './consoleChangeLogAppendProjectItemChanges';
import { consoleChangeLogAppendProjectItemChanges } from './consoleChangeLogAppendProjectItemChanges';

export type ConsoleChangeLogReadFullSnapshotResult =
  | {
      kind: 'snapshot';
      latestRevision: number;
      project: ConsoleProject;
      stories: ConsoleStory[];
      projectItems: ConsoleProjectItem[];
      generatedAt?: string;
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
      if (result.project === undefined || result.stories === undefined)
        return { kind: 'recordedStateMissing' };
      return {
        kind: 'snapshot',
        latestRevision: result.latestRevision,
        project: result.project,
        stories: result.stories,
        projectItems: result.projectItems,
        generatedAt: result.generatedAt,
      };
    }
    return result;
  };
