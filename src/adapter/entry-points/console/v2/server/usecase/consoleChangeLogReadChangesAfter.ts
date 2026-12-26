import {
  consoleChangeLogReadAfter,
  type ConsoleChangeLogReadResult,
  type ConsoleLogChange,
} from '../domain/consoleChangeLog';
import type { ConsoleChangeLogAppendDependencies } from './consoleChangeLogAppendProjectItemChanges';
import { consoleChangeLogAppendProjectItemChanges } from './consoleChangeLogAppendProjectItemChanges';

type ConsoleChangeLogReadChangesAfterDependencies =
  | Pick<ConsoleChangeLogAppendDependencies, 'changeLogRepository'>
  | ConsoleChangeLogAppendDependencies;

type ConsoleChangeLogReadChangesAfterBaseResult = Exclude<
  ConsoleChangeLogReadResult<ConsoleLogChange>,
  { kind: 'upToDate' | 'changes' }
>;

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
    retainedEntryLimit: number,
  ) =>
  async (
    projectCode: string,
    cursorRevision: number,
  ): Promise<ConsoleChangeLogReadChangesAfterResult> => {
    let generatedAt: string | undefined;
    if (
      'projectItemRecordRepository' in dependencies &&
      'projectItemSource' in dependencies
    ) {
      const appendResult = await consoleChangeLogAppendProjectItemChanges(
        dependencies,
        retainedEntryLimit,
      )(projectCode);
      if (
        appendResult.kind === 'invalidRetainedEntryLimit' ||
        appendResult.kind === 'recordedStateMissing'
      ) {
        return appendResult;
      }
      if (appendResult.kind !== 'unknownProject') {
        generatedAt = appendResult.generatedAt;
      }
    }
    const log = await dependencies.changeLogRepository.load(projectCode);
    if (log === undefined) {
      return { kind: 'unknownProject' };
    }
    return consoleChangeLogReadResultWithGeneratedAt(
      consoleChangeLogReadAfter(log, cursorRevision),
      generatedAt,
    );
  };
