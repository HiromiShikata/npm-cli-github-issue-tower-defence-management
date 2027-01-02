import type {
  ConsoleChangeLogEntry,
  ConsoleLogChange,
} from '../../domain/consoleChangeLog';
import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleProject } from '../../domain/consoleProject';
import type { ConsoleStory } from '../../domain/consoleStory';
import type { ConsoleProjectChange } from '../../domain/consoleProjectChange';
import type { ConsoleProjectItemDetail } from '../../domain/consoleProjectItemDetail';
import type { ConsoleChangeLogReadChangesAfterResult } from '../../usecase/consoleChangeLogReadChangesAfter';
import type { ConsoleProjectPreparationLimit } from '../../domain/consoleProjectPreparationLimit';

export type ConsoleV2ProjectsBody = {
  projects: {
    pjcode: string;
    maximumPreparingIssuesCount: number | null;
  }[];
};

export const consoleV2ProjectsBodyOf = (
  limits: ConsoleProjectPreparationLimit[],
): ConsoleV2ProjectsBody => ({
  projects: limits.map((limit) => ({ ...limit })),
});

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
  url?: string;
  repositoryNameWithOwner?: string;
  labels?: string[];
  relatedOpenPullRequestUrls?: string[];
  createdAt?: string;
  executiveSummary?: string | null;
};

export type ConsoleV2ChangeDto =
  | { kind: 'upsert'; projectItem: ConsoleV2ProjectItemDto }
  | { kind: 'delete'; projectItemId: string }
  | { kind: 'upsertStory'; story: ConsoleStory }
  | { kind: 'deleteStory'; storyOptionId: string }
  | ConsoleProjectChange;

export type ConsoleV2ChangeEntryDto = {
  revision: number;
  change: ConsoleV2ChangeDto;
};

export type ConsoleV2ChangesBody =
  | { kind: 'upToDate'; latestRevision: number; generatedAt?: string }
  | {
      kind: 'changes';
      latestRevision: number;
      entries: ConsoleV2ChangeEntryDto[];
      generatedAt?: string;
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
  generatedAt?: string;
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
  isClosed: projectItem.isClosed,
  assigneeLogins: projectItem.assigneeLogins,
  dependedIssueUrls: projectItem.dependedIssueUrls,
  statusLabelTargetStatus: projectItem.statusLabelTargetStatus,
  hasStatusLabelMismatch: projectItem.hasStatusLabelMismatch,
  url: projectItem.url,
  repositoryNameWithOwner: projectItem.repositoryNameWithOwner,
  labels: projectItem.labels,
  relatedOpenPullRequestUrls: projectItem.relatedOpenPullRequestUrls,
  createdAt: projectItem.createdAt,
  executiveSummary: projectItem.executiveSummary,
});

export const consoleV2ChangeEntryDtoOf = (
  entry: ConsoleChangeLogEntry<ConsoleLogChange>,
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
          : entry.change.kind === 'deleteStory'
            ? { kind: 'deleteStory', storyOptionId: entry.change.storyOptionId }
            : { kind: 'upsertProject', project: entry.change.project },
});

export const consoleV2ChangesBodyOf = (
  result: Exclude<
    ConsoleChangeLogReadChangesAfterResult,
    {
      kind:
        | 'invalidCursorRevision'
        | 'unknownProject'
        | 'invalidRetainedEntryLimit'
        | 'recordedStateMissing';
    }
  >,
): ConsoleV2ChangesBody => {
  if (result.kind === 'changes') {
    return {
      kind: 'changes',
      latestRevision: result.latestRevision,
      entries: result.entries.map(consoleV2ChangeEntryDtoOf),
      ...(result.generatedAt === undefined
        ? {}
        : { generatedAt: result.generatedAt }),
    };
  }
  return result;
};

export const consoleV2SnapshotBodyOf = (snapshot: {
  latestRevision: number;
  project: ConsoleProject;
  stories: ConsoleStory[];
  projectItems: ConsoleProjectItem[];
  generatedAt?: string;
}): ConsoleV2SnapshotBody => ({
  latestRevision: snapshot.latestRevision,
  project: snapshot.project,
  stories: snapshot.stories,
  projectItems: snapshot.projectItems.map(consoleV2ProjectItemDtoOf),
  ...(snapshot.generatedAt === undefined
    ? {}
    : { generatedAt: snapshot.generatedAt }),
});

export const consoleV2ProjectItemDetailDtoOf = (
  detail: ConsoleProjectItemDetail,
  options: { issueOperationsEnabled?: boolean } = {},
) => ({
  ...detail,
  ...(options.issueOperationsEnabled === undefined
    ? {}
    : { issueOperationsEnabled: options.issueOperationsEnabled }),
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
