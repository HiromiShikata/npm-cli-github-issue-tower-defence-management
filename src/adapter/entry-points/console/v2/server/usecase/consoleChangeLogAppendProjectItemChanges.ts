import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import type {
  ConsoleChangeLog,
  ConsoleLogChange,
} from '../domain/consoleChangeLog';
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
import { consoleProjectChangesCompute } from './consoleProjectChangesCompute';

const appendPromises = new WeakMap<
  ConsoleChangeLogRepository,
  Map<string, Promise<void>>
>();
const latestAppendedLogs = new WeakMap<
  ConsoleChangeLogRepository,
  Map<string, ConsoleChangeLog<ConsoleLogChange>>
>();

export const consoleChangeLogLatestAppendedLogGet = (
  repository: ConsoleChangeLogRepository,
  projectCode: string,
): ConsoleChangeLog<ConsoleLogChange> | undefined =>
  latestAppendedLogs.get(repository)?.get(projectCode);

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
    const projectPromises =
      appendPromises.get(dependencies.changeLogRepository) ??
      new Map<string, Promise<void>>();
    appendPromises.set(dependencies.changeLogRepository, projectPromises);
    const previousAppend =
      projectPromises.get(projectCode) ?? Promise.resolve();
    let resolveAppend: (() => void) | undefined;
    const currentAppend = new Promise<void>((resolve) => {
      resolveAppend = resolve;
    });
    const queuedAppend = previousAppend.then(() => currentAppend);
    projectPromises.set(projectCode, queuedAppend);
    await previousAppend;
    try {
      const sourceResult =
        await dependencies.projectItemSource.readCurrent(projectCode);
      if (sourceResult.kind === 'unknownProject') {
        return { kind: 'unknownProject' };
      }
      const currentStories =
        'stories' in sourceResult ? sourceResult.stories : [];

      const loadedLog =
        await dependencies.changeLogRepository.load(projectCode);
      const logExisted = loadedLog !== undefined;
      let log = loadedLog;
      if (log === undefined) {
        const creation = consoleChangeLogCreate(
          projectCode,
          retainedEntryLimit,
        );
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
      const recordedProjectEntry = [...log.entries]
        .reverse()
        .find((entry) => entry.change.kind === 'upsertProject');
      const recordedProject =
        recordedProjectEntry?.change.kind === 'upsertProject'
          ? recordedProjectEntry.change.project
          : null;
      const projectChanges =
        'project' in sourceResult
          ? consoleProjectChangesCompute(recordedProject, sourceResult.project)
          : [];
      const changes = consoleProjectItemChangesCompute(
        recordedProjectItems,
        sourceResult.projectItems,
      );
      const storyChanges = consoleStoryChangesCompute(
        recordedStories,
        currentStories,
      );
      if (
        projectChanges.length === 0 &&
        changes.length === 0 &&
        storyChanges.length === 0
      ) {
        if (logExisted) {
          return {
            kind: 'unchanged',
            latestRevision: log.latestRevision,
            projectItems: sourceResult.projectItems,
          };
        }
        await dependencies.changeLogRepository.save(log);
        const latestLogs =
          latestAppendedLogs.get(dependencies.changeLogRepository) ??
          new Map<string, ConsoleChangeLog<ConsoleLogChange>>();
        latestAppendedLogs.set(dependencies.changeLogRepository, latestLogs);
        latestLogs.set(projectCode, log);
        await dependencies.projectItemRecordRepository.save(
          projectCode,
          sourceResult.projectItems,
        );
        return {
          kind: 'appended',
          latestRevision: log.latestRevision,
          appendedChangeCount: 0,
          projectItems: sourceResult.projectItems,
        };
      }

      const allChanges: ConsoleLogChange[] = [
        ...projectChanges,
        ...changes,
        ...storyChanges,
      ];
      log = consoleChangeLogAppend(log, allChanges);
      await dependencies.changeLogRepository.save(log);
      const latestLogs =
        latestAppendedLogs.get(dependencies.changeLogRepository) ??
        new Map<string, ConsoleChangeLog<ConsoleLogChange>>();
      latestAppendedLogs.set(dependencies.changeLogRepository, latestLogs);
      latestLogs.set(projectCode, log);
      if (changes.length > 0 || !logExisted) {
        await dependencies.projectItemRecordRepository.save(
          projectCode,
          sourceResult.projectItems,
        );
      }
      if (storyChanges.length > 0) {
        await storyRecordRepository.save(projectCode, currentStories);
      }
      return {
        kind: 'appended',
        latestRevision: log.latestRevision,
        appendedChangeCount: allChanges.length,
        projectItems: sourceResult.projectItems,
      };
    } finally {
      resolveAppend?.();
      if (projectPromises.get(projectCode) === queuedAppend) {
        projectPromises.delete(projectCode);
      }
    }
  };
