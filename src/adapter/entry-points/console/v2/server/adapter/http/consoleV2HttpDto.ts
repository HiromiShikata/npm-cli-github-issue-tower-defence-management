import type {
  ConsoleChangeLogEntry,
  ConsoleChangeLogReadResult,
} from '../../domain/consoleChangeLog';
import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';

export type ConsoleV2ProjectItemDto = {
  projectItemId: string;
  kind: 'Issue' | 'PullRequest';
  number: number;
  title: string;
  status: string;
  storyOptionId: string | null;
  agent: string | null;
  nextActionDate: string | null;
  nextActionHour: number | null;
  updatedAt: string;
};

export type ConsoleV2ChangeDto =
  | { kind: 'upsert'; projectItem: ConsoleV2ProjectItemDto }
  | { kind: 'delete'; projectItemId: string };

export type ConsoleV2ChangeEntryDto = {
  revision: number;
  change: ConsoleV2ChangeDto;
};

export type ConsoleV2ChangesBody =
  | { kind: 'upToDate'; latestRevision: number }
  | {
      kind: 'changes';
      latestRevision: number;
      entries: ConsoleV2ChangeEntryDto[];
    }
  | {
      kind: 'fullResyncRequired';
      latestRevision: number;
      reason: 'cursorOlderThanRetainedRange' | 'cursorAheadOfLatestRevision';
    };

export type ConsoleV2SnapshotBody = {
  revision: number;
  projectItems: ConsoleV2ProjectItemDto[];
};

export const consoleV2ProjectItemDtoOf = (
  projectItem: ConsoleProjectItem,
): ConsoleV2ProjectItemDto => ({
  projectItemId: projectItem.projectItemId,
  kind: projectItem.kind,
  number: projectItem.number,
  title: projectItem.title,
  status: projectItem.status,
  storyOptionId: projectItem.storyOptionId,
  agent: projectItem.agent,
  nextActionDate: projectItem.nextActionDate,
  nextActionHour: projectItem.nextActionHour,
  updatedAt: projectItem.updatedAt,
});

export const consoleV2ChangeEntryDtoOf = (
  entry: ConsoleChangeLogEntry,
): ConsoleV2ChangeEntryDto => ({
  revision: entry.revision,
  change:
    entry.change.kind === 'upsert'
      ? {
          kind: 'upsert',
          projectItem: consoleV2ProjectItemDtoOf(entry.change.projectItem),
        }
      : { kind: 'delete', projectItemId: entry.change.projectItemId },
});

export const consoleV2ChangesBodyOf = (
  result: Exclude<
    ConsoleChangeLogReadResult,
    { kind: 'invalidCursorRevision' }
  >,
): ConsoleV2ChangesBody => {
  if (result.kind === 'changes') {
    return {
      kind: 'changes',
      latestRevision: result.latestRevision,
      entries: result.entries.map(consoleV2ChangeEntryDtoOf),
    };
  }
  return result;
};

export const consoleV2SnapshotBodyOf = (snapshot: {
  latestRevision: number;
  projectItems: ConsoleProjectItem[];
}): ConsoleV2SnapshotBody => ({
  revision: snapshot.latestRevision,
  projectItems: snapshot.projectItems.map(consoleV2ProjectItemDtoOf),
});
