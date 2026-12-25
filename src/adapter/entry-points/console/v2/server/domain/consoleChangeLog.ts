import type { ConsoleProjectItem } from './consoleProjectItem';
import type { ConsoleProjectChange } from './consoleProjectChange';
import type { ConsoleStoryChange } from './consoleStoryChange';

export type ConsoleChange =
  | { kind: 'upsert'; projectItem: ConsoleProjectItem }
  | { kind: 'delete'; projectItemId: string }
  | ConsoleStoryChange;

export type ConsoleLogChange = ConsoleChange | ConsoleProjectChange;

export type ConsoleChangeLogEntry<
  Change extends ConsoleLogChange = ConsoleChange,
> = { revision: number; change: Change };

export type ConsoleChangeLog<Change extends ConsoleLogChange = ConsoleChange> =
  {
    projectCode: string;
    retainedEntryLimit: number;
    latestRevision: number;
    entries: ConsoleChangeLogEntry<Change>[];
  };

export type ConsoleChangeLogCreation<
  Change extends ConsoleLogChange = ConsoleChange,
> =
  | { kind: 'created'; log: ConsoleChangeLog<Change> }
  | { kind: 'emptyProjectCode' }
  | { kind: 'invalidRetainedEntryLimit' };

export const consoleChangeLogCreate = <
  Change extends ConsoleLogChange = ConsoleChange,
>(
  projectCode: string,
  retainedEntryLimit: number,
): ConsoleChangeLogCreation<Change> => {
  if (projectCode.trim() === '') {
    return { kind: 'emptyProjectCode' };
  }
  if (!Number.isInteger(retainedEntryLimit) || retainedEntryLimit < 1) {
    return { kind: 'invalidRetainedEntryLimit' };
  }
  return {
    kind: 'created',
    log: { projectCode, retainedEntryLimit, latestRevision: 0, entries: [] },
  };
};

export const consoleChangeLogAppend = <
  Change extends ConsoleLogChange = ConsoleChange,
>(
  log: ConsoleChangeLog<Change>,
  changes: Change[],
): ConsoleChangeLog<Change> => {
  const appendedEntries = changes.map((change, changeIndex) => ({
    revision: log.latestRevision + changeIndex + 1,
    change,
  }));
  const entries = [...log.entries, ...appendedEntries].slice(
    -log.retainedEntryLimit,
  );
  return {
    projectCode: log.projectCode,
    retainedEntryLimit: log.retainedEntryLimit,
    latestRevision: log.latestRevision + changes.length,
    entries,
  };
};

export type ConsoleChangeLogReadResult<
  Change extends ConsoleLogChange = ConsoleChange,
> =
  | { kind: 'upToDate'; latestRevision: number }
  | {
      kind: 'changes';
      latestRevision: number;
      entries: ConsoleChangeLogEntry<Change>[];
    }
  | {
      kind: 'fullResyncRequired';
      latestRevision: number;
      reason: 'cursorOlderThanRetainedRange' | 'cursorAheadOfLatestRevision';
    }
  | { kind: 'invalidCursorRevision' };

export const consoleChangeLogReadAfter = <
  Change extends ConsoleLogChange = ConsoleChange,
>(
  log: ConsoleChangeLog<Change>,
  cursorRevision: number,
): ConsoleChangeLogReadResult<Change> => {
  if (!Number.isInteger(cursorRevision) || cursorRevision < 0) {
    return { kind: 'invalidCursorRevision' };
  }
  if (cursorRevision > log.latestRevision) {
    return {
      kind: 'fullResyncRequired',
      latestRevision: log.latestRevision,
      reason: 'cursorAheadOfLatestRevision',
    };
  }
  if (cursorRevision === log.latestRevision) {
    return { kind: 'upToDate', latestRevision: log.latestRevision };
  }

  const firstRetainedRevision =
    log.entries[0]?.revision ?? log.latestRevision + 1;
  if (log.entries.length > 0 && cursorRevision + 1 < firstRetainedRevision) {
    return {
      kind: 'fullResyncRequired',
      latestRevision: log.latestRevision,
      reason: 'cursorOlderThanRetainedRange',
    };
  }
  if (log.entries.length === 0 && cursorRevision + 1 < log.latestRevision) {
    return {
      kind: 'fullResyncRequired',
      latestRevision: log.latestRevision,
      reason: 'cursorOlderThanRetainedRange',
    };
  }
  return {
    kind: 'changes',
    latestRevision: log.latestRevision,
    entries: log.entries.filter((entry) => entry.revision > cursorRevision),
  };
};
