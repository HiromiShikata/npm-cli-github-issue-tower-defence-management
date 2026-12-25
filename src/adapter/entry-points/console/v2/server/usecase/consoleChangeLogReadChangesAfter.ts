import {
  consoleChangeLogReadAfter,
  type ConsoleChangeLogReadResult,
  type ConsoleLogChange,
} from '../domain/consoleChangeLog';
import type { ConsoleChangeLogAppendDependencies } from './consoleChangeLogAppendProjectItemChanges';
import {
  consoleChangeLogAppendProjectItemChanges,
  consoleChangeLogLatestAppendedLogGet,
} from './consoleChangeLogAppendProjectItemChanges';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';

type ConsoleChangeLogReadChangesAfterBaseResult = Exclude<
  ConsoleChangeLogReadResult<ConsoleLogChange>,
  { kind: 'upToDate' | 'changes' }
>;

export type ConsoleChangeLogReadChangesAfterDependencies =
  | ConsoleChangeLogAppendDependencies
  | { changeLogRepository: ConsoleChangeLogRepository };

export type ConsoleChangeLogReadChangesAfterResult =
  | { kind: 'upToDate'; latestRevision: number; generatedAt?: string }
  | {
      kind: 'changes';
      latestRevision: number;
      entries: Extract<
        ConsoleChangeLogReadResult<ConsoleLogChange>,
        { kind: 'changes' }
      >['entries'];
      generatedAt?: string;
    }
  | ConsoleChangeLogReadChangesAfterBaseResult
  | { kind: 'unknownProject' }
  | { kind: 'invalidRetainedEntryLimit' | 'recordedStateMissing' };

const consoleChangeLogReadResultWithGeneratedAt = (
  result: ConsoleChangeLogReadResult<ConsoleLogChange>,
  generatedAt: string | undefined,
): ConsoleChangeLogReadChangesAfterResult =>
  result.kind === 'upToDate'
    ? generatedAt === undefined
      ? result
      : { ...result, generatedAt }
    : result.kind === 'changes'
      ? generatedAt === undefined
        ? result
        : { ...result, generatedAt }
      : result;

export const consoleChangeLogReadChangesAfter =
  (
    dependencies: ConsoleChangeLogReadChangesAfterDependencies,
    retainedEntryLimit = 1000,
  ) =>
  async (
    projectCode: string,
    cursorRevision: number,
  ): Promise<ConsoleChangeLogReadChangesAfterResult> => {
    if ('projectItemSource' in dependencies) {
      const existingLog =
        await dependencies.changeLogRepository.load(projectCode);
      if (existingLog?.latestRevision === cursorRevision) {
        const sourceResult =
          await dependencies.projectItemSource.readCurrent(projectCode);
        if (sourceResult.kind === 'unknownProject') return sourceResult;
        return consoleChangeLogReadResultWithGeneratedAt(
          consoleChangeLogReadAfter(existingLog, cursorRevision),
          'project' in sourceResult ? sourceResult.generatedAt : undefined,
        );
      }
      const appendResult = await consoleChangeLogAppendProjectItemChanges(
        dependencies,
        retainedEntryLimit,
      )(projectCode);
      if (
        appendResult.kind === 'unknownProject' ||
        appendResult.kind === 'invalidRetainedEntryLimit' ||
        appendResult.kind === 'recordedStateMissing'
      ) {
        return appendResult;
      }
      const sourceResult =
        await dependencies.projectItemSource.readCurrent(projectCode);
      if (sourceResult.kind === 'unknownProject') return sourceResult;
      const loadedLog =
        await dependencies.changeLogRepository.load(projectCode);
      const appendedLog = consoleChangeLogLatestAppendedLogGet(
        dependencies.changeLogRepository,
        projectCode,
      );
      const log =
        appendedLog !== undefined &&
        (loadedLog === undefined ||
          appendedLog.latestRevision > loadedLog.latestRevision)
          ? appendedLog
          : loadedLog;
      if (log === undefined) return { kind: 'unknownProject' };
      const readResult = consoleChangeLogReadAfter(log, cursorRevision);
      if (readResult.kind === 'fullResyncRequired') {
        return {
          kind: 'changes',
          latestRevision: log.latestRevision,
          entries: log.entries.filter(
            (entry) => entry.revision > cursorRevision,
          ),
          ...('project' in sourceResult &&
          sourceResult.generatedAt !== undefined
            ? { generatedAt: sourceResult.generatedAt }
            : {}),
        };
      }
      return consoleChangeLogReadResultWithGeneratedAt(
        readResult,
        'project' in sourceResult ? sourceResult.generatedAt : undefined,
      );
    }
    const log = await dependencies.changeLogRepository.load(projectCode);
    if (log === undefined) {
      return { kind: 'unknownProject' };
    }
    return consoleChangeLogReadAfter(log, cursorRevision);
  };
