import type {
  ConsoleChangeLogEntry,
  ConsoleChangeLogReadResult,
} from '../../domain/consoleChangeLog';
import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleProject } from '../../domain/consoleProject';
import type { ConsoleStory } from '../../domain/consoleStory';
import type { ConsoleProjectItemDetail } from '../../domain/consoleProjectItemDetail';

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
  isClosed: boolean;
  assigneeLogins: string[];
  dependedIssueUrls: string[];
  statusLabelTargetStatus: string | null;
  hasStatusLabelMismatch: boolean;
};

export type ConsoleV2ChangeDto =
  | { kind: 'upsert'; projectItem: ConsoleV2ProjectItemDto }
  | { kind: 'delete'; projectItemId: string }
  | { kind: 'upsertStory'; story: ConsoleStory }
  | { kind: 'deleteStory'; storyOptionId: string };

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
  latestRevision: number;
  project: ConsoleProject;
  stories: ConsoleStory[];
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
  isClosed: projectItem.isClosed ?? false,
  assigneeLogins: projectItem.assigneeLogins ?? [],
  dependedIssueUrls: projectItem.dependedIssueUrls ?? [],
  statusLabelTargetStatus: projectItem.statusLabelTargetStatus ?? null,
  hasStatusLabelMismatch: projectItem.hasStatusLabelMismatch ?? false,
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
      : entry.change.kind === 'delete'
        ? { kind: 'delete', projectItemId: entry.change.projectItemId }
        : entry.change.kind === 'upsertStory'
          ? { kind: 'upsertStory', story: entry.change.story }
          : { kind: 'deleteStory', storyOptionId: entry.change.storyOptionId },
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
  project: ConsoleProject;
  stories: ConsoleStory[];
  projectItems: ConsoleProjectItem[];
}): ConsoleV2SnapshotBody => ({
  latestRevision: snapshot.latestRevision,
  project: snapshot.project,
  stories: snapshot.stories,
  projectItems: snapshot.projectItems.map(consoleV2ProjectItemDtoOf),
});

export const consoleV2ProjectItemDetailDtoOf = (
  detail: ConsoleProjectItemDetail,
) => ({
  ...detail,
  pullRequest:
    detail.pullRequest === null
      ? null
      : {
          ...detail.pullRequest,
          commits: detail.pullRequest.commits.map((commit) => ({
            ...commit,
            authoredAt: commit.authoredAt.toISOString(),
          })),
        },
  comments: detail.comments.map((comment) => ({
    ...comment,
    createdAt: comment.createdAt.toISOString(),
  })),
  crossReferences: detail.crossReferences.map((reference) => ({
    ...reference,
    referencedAt: reference.referencedAt.toISOString(),
  })),
  relatedPullRequests: detail.relatedPullRequests.map((pullRequest) => ({
    ...pullRequest,
    createdAt: pullRequest.createdAt.toISOString(),
    commits: pullRequest.commits.map((commit) => ({
      ...commit,
      authoredAt: commit.authoredAt.toISOString(),
    })),
  })),
  updatedAt: detail.updatedAt.toISOString(),
});
