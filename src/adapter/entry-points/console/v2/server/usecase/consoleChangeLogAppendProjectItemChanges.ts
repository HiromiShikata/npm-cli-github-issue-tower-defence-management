import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
import type { ConsoleProject } from '../domain/consoleProject';
import type { ConsoleStory } from '../domain/consoleStory';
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
import type { ConsoleProjectRecordRepository } from './adapter-interface/consoleProjectRecordRepository';
import type { ConsoleStoryRecordRepository } from './adapter-interface/consoleStoryRecordRepository';
import { consoleProjectItemChangesCompute } from './consoleProjectItemChangesCompute';
import { consoleStoryChangesCompute } from './consoleStoryChangesCompute';
import { consoleProjectChangesCompute } from './consoleProjectChangesCompute';

const appendPromises = new WeakMap<
  ConsoleChangeLogRepository,
  Map<string, Promise<void>>
>();
export type ConsoleChangeLogAppendDependencies = {
  changeLogRepository: ConsoleChangeLogRepository;
  projectItemRecordRepository: ConsoleProjectItemRecordRepository;
  storyRecordRepository?: ConsoleStoryRecordRepository;
  projectRecordRepository?: ConsoleProjectRecordRepository;
  projectItemSource: ConsoleProjectItemSource;
};

const latestUpsertedProjectInLog = (
  log: ConsoleChangeLog<ConsoleLogChange>,
): ConsoleProject | null => {
  const entry = [...log.entries]
    .reverse()
    .find((candidate) => candidate.change.kind === 'upsertProject');
  return entry?.change.kind === 'upsertProject' ? entry.change.project : null;
};

export type ConsoleChangeLogAppendResult =
  | {
      kind: 'appended';
      latestRevision: number;
      appendedChangeCount: number;
      projectItems: ConsoleProjectItem[];
      project?: ConsoleProject;
      stories?: ConsoleStory[];
      generatedAt?: string;
    }
  | {
      kind: 'unchanged';
      latestRevision: number;
      projectItems: ConsoleProjectItem[];
      project?: ConsoleProject;
      stories?: ConsoleStory[];
      generatedAt?: string;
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
      const recordedProjectItemsById = new Map(
        recordedProjectItems.map((projectItem) => [
          projectItem.projectItemId,
          projectItem,
        ]),
      );
      for (const entry of log.entries) {
        if (entry.change.kind === 'upsert') {
          recordedProjectItemsById.set(
            entry.change.projectItem.projectItemId,
            entry.change.projectItem,
          );
        } else if (entry.change.kind === 'delete') {
          recordedProjectItemsById.delete(entry.change.projectItemId);
        }
      }
      const effectiveRecordedProjectItems = [
        ...recordedProjectItemsById.values(),
      ];
      const storyRecordRepository = dependencies.storyRecordRepository ?? {
        load: async () => undefined,
        save: async () => undefined,
      };
      const loadedStories = await storyRecordRepository.load(projectCode);
      const recordedStories = loadedStories ?? [];
      const loadedProjectRecord =
        await dependencies.projectRecordRepository?.load(projectCode);
      const recordedProject =
        loadedProjectRecord ?? latestUpsertedProjectInLog(log);
      const projectChanges =
        'project' in sourceResult
          ? consoleProjectChangesCompute(recordedProject, sourceResult.project)
          : [];
      const changes = consoleProjectItemChangesCompute(
        effectiveRecordedProjectItems,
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
        if (
          logExisted &&
          'project' in sourceResult &&
          dependencies.projectRecordRepository &&
          loadedProjectRecord === undefined
        ) {
          await dependencies.projectRecordRepository.save(
            projectCode,
            sourceResult.project,
          );
        }
        if (logExisted) {
          return {
            kind: 'unchanged',
            latestRevision: log.latestRevision,
            projectItems: sourceResult.projectItems,
            ...('project' in sourceResult
              ? {
                  project: sourceResult.project,
                  stories: sourceResult.stories,
                  generatedAt: sourceResult.generatedAt,
                }
              : {}),
          };
        }
        await dependencies.changeLogRepository.save(log);
        await dependencies.projectItemRecordRepository.save(
          projectCode,
          sourceResult.projectItems,
        );
        return {
          kind: 'appended',
          latestRevision: log.latestRevision,
          appendedChangeCount: 0,
          projectItems: sourceResult.projectItems,
          ...('project' in sourceResult
            ? {
                project: sourceResult.project,
                stories: sourceResult.stories,
                generatedAt: sourceResult.generatedAt,
              }
            : {}),
        };
      }

      const allChanges: ConsoleLogChange[] = [
        ...projectChanges,
        ...changes,
        ...storyChanges,
      ];
      log = consoleChangeLogAppend(log, allChanges);
      await dependencies.changeLogRepository.save(log);
      if (changes.length > 0 || !logExisted) {
        await dependencies.projectItemRecordRepository.save(
          projectCode,
          sourceResult.projectItems,
        );
      }
      if (storyChanges.length > 0) {
        await storyRecordRepository.save(projectCode, currentStories);
      }
      if (
        dependencies.projectRecordRepository &&
        'project' in sourceResult &&
        (projectChanges.length > 0 || loadedProjectRecord === undefined)
      ) {
        await dependencies.projectRecordRepository.save(
          projectCode,
          sourceResult.project,
        );
      }
      return {
        kind: 'appended',
        latestRevision: log.latestRevision,
        appendedChangeCount: allChanges.length,
        projectItems: sourceResult.projectItems,
        ...('project' in sourceResult
          ? {
              project: sourceResult.project,
              stories: sourceResult.stories,
              generatedAt: sourceResult.generatedAt,
            }
          : {}),
      };
    } finally {
      resolveAppend?.();
      if (projectPromises.get(projectCode) === queuedAppend) {
        projectPromises.delete(projectCode);
      }
    }
  };
