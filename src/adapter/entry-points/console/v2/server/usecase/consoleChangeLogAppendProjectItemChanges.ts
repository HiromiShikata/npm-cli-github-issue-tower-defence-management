import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import {
  consoleChangeLogAppend,
  consoleChangeLogCreate,
} from '../domain/consoleChangeLog';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';
import type { ConsoleProjectItemRecordRepository } from './adapter-interface/consoleProjectItemRecordRepository';
import type { ConsoleProjectItemSource } from './adapter-interface/consoleProjectItemSource';
import type { ConsoleStoryRecordRepository } from './adapter-interface/consoleStoryRecordRepository';
import { consoleProjectItemChangesCompute } from './consoleProjectItemChangesCompute';
import { consoleStoryChangesCompute } from './consoleStoryChangesCompute';

export type ConsoleChangeLogAppendDependencies = {
  changeLogRepository: ConsoleChangeLogRepository;
  projectItemRecordRepository: ConsoleProjectItemRecordRepository;
  storyRecordRepository?: ConsoleStoryRecordRepository;
  projectItemSource: ConsoleProjectItemSource;
};

export type ConsoleChangeLogAppendResult =
  | {
      kind: 'appended';
      latestRevision: number;
      appendedChangeCount: number;
      projectItems: ConsoleProjectItem[];
    }
  | {
      kind: 'unchanged';
      latestRevision: number;
      projectItems: ConsoleProjectItem[];
    }
  | { kind: 'unknownProject' }
  | { kind: 'invalidRetainedEntryLimit' }
  | { kind: 'recordedStateMissing' };

export const consoleChangeLogAppendProjectItemChanges =
  (
    dependencies: ConsoleChangeLogAppendDependencies,
    retainedEntryLimit: number,
  ) =>
  async (projectCode: string): Promise<ConsoleChangeLogAppendResult> => {
    const sourceResult =
      await dependencies.projectItemSource.readCurrent(projectCode);
    if (sourceResult.kind === 'unknownProject') {
      return { kind: 'unknownProject' };
    }
    const currentStories =
      'stories' in sourceResult ? sourceResult.stories : [];

    const loadedLog = await dependencies.changeLogRepository.load(projectCode);
    const logExisted = loadedLog !== undefined;
    let log = loadedLog;
    if (log === undefined) {
      const creation = consoleChangeLogCreate(projectCode, retainedEntryLimit);
      if (creation.kind !== 'created') {
        return { kind: 'invalidRetainedEntryLimit' };
      }
      log = creation.log;
    }

    const loadedRecord =
      await dependencies.projectItemRecordRepository.load(projectCode);
    if (logExisted && loadedRecord === undefined) {
      return { kind: 'recordedStateMissing' };
    }
    const recordedProjectItems = loadedRecord ?? [];
    const storyRecordRepository = dependencies.storyRecordRepository ?? {
      load: async () => undefined,
      save: async () => undefined,
    };
    const loadedStories = await storyRecordRepository.load(projectCode);
    const recordedStories = loadedStories ?? [];
    const changes = consoleProjectItemChangesCompute(
      recordedProjectItems,
      sourceResult.projectItems,
    );
    const storyChanges = consoleStoryChangesCompute(
      recordedStories,
      currentStories,
    );
    const allChanges = [...changes, ...storyChanges];
    if (logExisted && allChanges.length === 0) {
      await dependencies.projectItemRecordRepository.save(
        projectCode,
        sourceResult.projectItems,
      );
      await storyRecordRepository.save(projectCode, currentStories);
      return {
        kind: 'unchanged',
        latestRevision: log.latestRevision,
        projectItems: sourceResult.projectItems,
      };
    }

    log = consoleChangeLogAppend(log, allChanges);
    await dependencies.changeLogRepository.save(log);
    await dependencies.projectItemRecordRepository.save(
      projectCode,
      sourceResult.projectItems,
    );
    await storyRecordRepository.save(projectCode, currentStories);
    return {
      kind: 'appended',
      latestRevision: log.latestRevision,
      appendedChangeCount: allChanges.length,
      projectItems: sourceResult.projectItems,
    };
  };
