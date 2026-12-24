import type { ConsoleProjectItem } from './consoleProjectItem';
import type { ConsoleStoryChange } from './consoleStoryChange';

export type ConsoleChange =
  | { kind: 'upsert'; projectItem: ConsoleProjectItem }
  | { kind: 'delete'; projectItemId: string }
  | ConsoleStoryChange;

export type ConsoleChangeLogEntry = { revision: number; change: ConsoleChange };

export type ConsoleChangeLog = {
  projectCode: string;
  retainedEntryLimit: number;
  latestRevision: number;
  entries: ConsoleChangeLogEntry[];
};

export type ConsoleChangeLogCreation =
  | { kind: 'created'; log: ConsoleChangeLog }
  | { kind: 'emptyProjectCode' }
  | { kind: 'invalidRetainedEntryLimit' };

export const consoleChangeLogCreate = (
  projectCode: string,
  retainedEntryLimit: number,
): ConsoleChangeLogCreation => {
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

export const consoleChangeLogAppend = (
  log: ConsoleChangeLog,
  changes: ConsoleChange[],
): ConsoleChangeLog => {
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

export type ConsoleChangeLogReadResult =
  | { kind: 'upToDate'; latestRevision: number }
  | {
      kind: 'changes';
      latestRevision: number;
      entries: ConsoleChangeLogEntry[];
    }
  | {
      kind: 'fullResyncRequired';
      latestRevision: number;
      reason: 'cursorOlderThanRetainedRange' | 'cursorAheadOfLatestRevision';
    }
  | { kind: 'invalidCursorRevision' };

export const consoleChangeLogReadAfter = (
  log: ConsoleChangeLog,
  cursorRevision: number,
): ConsoleChangeLogReadResult => {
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
