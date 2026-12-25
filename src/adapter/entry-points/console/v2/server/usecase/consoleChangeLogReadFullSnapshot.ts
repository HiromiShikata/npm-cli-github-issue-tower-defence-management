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
    const sourceResult =
      await dependencies.projectItemSource.readCurrent(projectCode);
    if (sourceResult.kind === 'unknownProject') return sourceResult;
    if (!('project' in sourceResult)) return { kind: 'recordedStateMissing' };
    const result: ConsoleChangeLogAppendResult =
      await consoleChangeLogAppendProjectItemChanges(
        dependencies,
        retainedEntryLimit,
      )(projectCode);
    if (result.kind === 'appended' || result.kind === 'unchanged') {
      return {
        kind: 'snapshot',
        latestRevision: result.latestRevision,
        project: sourceResult.project,
        stories: sourceResult.stories,
        projectItems: result.projectItems,
        generatedAt: sourceResult.generatedAt,
      };
    }
    return result;
  };
