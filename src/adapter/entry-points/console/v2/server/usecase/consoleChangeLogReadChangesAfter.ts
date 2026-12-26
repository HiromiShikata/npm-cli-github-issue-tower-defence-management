import {
  consoleChangeLogReadAfter,
  type ConsoleChangeLogReadResult,
  type ConsoleLogChange,
} from '../domain/consoleChangeLog';
import type { ConsoleChangeLogAppendDependencies } from './consoleChangeLogAppendProjectItemChanges';
import { consoleChangeLogAppendProjectItemChanges } from './consoleChangeLogAppendProjectItemChanges';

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
    dependencies: ConsoleChangeLogAppendDependencies,
    retainedEntryLimit: number,
  ) =>
  async (
    projectCode: string,
    cursorRevision: number,
  ): Promise<ConsoleChangeLogReadChangesAfterResult> => {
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
    const log = await dependencies.changeLogRepository.load(projectCode);
    if (log === undefined) {
      return { kind: 'unknownProject' };
    }
    return consoleChangeLogReadResultWithGeneratedAt(
      consoleChangeLogReadAfter(log, cursorRevision),
      appendResult.kind === 'unknownProject'
        ? undefined
        : appendResult.generatedAt,
    );
  };
