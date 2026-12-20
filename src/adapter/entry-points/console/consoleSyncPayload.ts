import type { Issue } from '../../../domain/entities/Issue';
import type { IssueComment } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

export type ConsoleSyncComment = {
  id: number;
  authorLogin: string;
  body: string;
  createdAt: string;
  updatedAt: string;
};

export type ConsoleSyncPullRequestInfo = {
  files: unknown;
  commits: unknown;
  status: unknown;
};

export type ConsoleSyncDetail = {
  revision: number;
  projectItemId: string;
  url: string;
  isPr: boolean;
  body: string;
  commentCount: number;
  lastCommentId: number | null;
  lastCommentUpdatedAt: string | null;
  comments: ConsoleSyncComment[];
  commentsComplete: boolean;
  relatedOpenPullRequestUrls?: string[];
  pullRequests?: Record<string, ConsoleSyncPullRequestInfo>;
};

export type ConsoleSyncPayload = {
  schemaVersion: 1;
  pjcode: string;
  syncedAt: string;
  revision: number;
  sinceRevision: number | null;
  lists: Record<string, unknown>;
  details: ConsoleSyncDetail[];
  detailProjectItemIds: string[];
  completeness: {
    itemCount: number;
    commentsCompleteCount: number;
    relatedPullRequestLookupFailedCount: number;
  };
};

type ConsoleSyncIssue = Pick<Issue, 'url' | 'isPr' | 'body'> & {
  relatedOpenPullRequestUrls?: string[];
  commentCount?: number;
  lastCommentId?: number | null;
  lastCommentUpdatedAt?: Date | string | null;
};

type ConsoleSyncCommentRecord = {
  comments: readonly (IssueComment | ConsoleSyncComment)[];
  commentCount?: number;
  lastCommentId?: number | null;
  lastCommentUpdatedAt?: string | null;
  commentsComplete?: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export type BuildConsoleSyncPayloadInput = {
  pjcode: string;
  syncedAt: string;
  lists: Record<string, unknown>;
  issues:
    Record<string, ConsoleSyncIssue | undefined> | readonly ConsoleSyncIssue[];
  commentsByUrl: Record<string, ConsoleSyncCommentRecord | undefined>;
  pullRequestInfoByUrl?: Record<string, ConsoleSyncPullRequestInfo | undefined>;
  previousRevision?: number | null;
  revisionFloor?: number;
  previousDetails?: readonly ConsoleSyncDetail[];
  relatedPullRequestLookupFailedCount?: number;
  issueRepository?: {
    getIssueOrPullRequestComments?: (
      url: string,
      options?: { issueUpdatedAt?: Date | null },
    ) => Promise<readonly (IssueComment | ConsoleSyncComment)[]>;
    getStoredIssueOrPullRequestComments: (
      url: string,
      options?: { issueUpdatedAt?: Date | string | null },
    ) => Promise<{
      comments: readonly (IssueComment | ConsoleSyncComment)[];
      isCurrent: boolean;
    }>;
  };
};

const asIso = (value: Date | string | null | undefined): string | null =>
  value === null || value === undefined
    ? null
    : value instanceof Date
      ? value.toISOString()
      : value;

const commentUpdatedAt = (
  comment: IssueComment | ConsoleSyncComment,
): string | null =>
  'updatedAt' in comment ? comment.updatedAt : comment.createdAt.toISOString();

const issueMapOf = (
  issues: BuildConsoleSyncPayloadInput['issues'],
): Map<string, ConsoleSyncIssue> =>
  Array.isArray(issues)
    ? new Map<string, ConsoleSyncIssue>(
        issues.map((issue: ConsoleSyncIssue): [string, ConsoleSyncIssue] => [
          issue.url,
          issue,
        ]),
      )
    : new Map(
        Object.entries(issues).filter(
          (entry): entry is [string, ConsoleSyncIssue] =>
            entry[1] !== undefined,
        ),
      );

const listItems = (
  lists: Record<string, unknown>,
): {
  url: string;
  projectItemId: string;
  relatedOpenPullRequestUrls: string[];
}[] => {
  const result: {
    url: string;
    projectItemId: string;
    relatedOpenPullRequestUrls: string[];
  }[] = [];
  const addItems = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (typeof item !== 'object' || item === null) continue;
      const value = isRecord(item) ? item : {};
      if (
        typeof value.url === 'string' &&
        typeof (value.projectItemId ?? value.itemId) === 'string'
      ) {
        result.push({
          url: value.url,
          projectItemId: String(value.projectItemId ?? value.itemId),
          relatedOpenPullRequestUrls: Array.isArray(
            value.relatedOpenPullRequestUrls,
          )
            ? value.relatedOpenPullRequestUrls.filter(
                (url): url is string => typeof url === 'string',
              )
            : [],
        });
      }
    }
  };
  for (const [tabName, list] of Object.entries(lists)) {
    if (typeof list !== 'object' || list === null) continue;
    const listRecord = isRecord(list) ? list : {};
    addItems(listRecord.items);
    if (tabName === 'stories' && Array.isArray(listRecord.stories)) {
      for (const story of listRecord.stories)
        if (isRecord(story)) addItems(story.items);
    }
  }
  return result;
};

const detailContent = (detail: ConsoleSyncDetail): string => {
  const content = Object.fromEntries(
    Object.entries(detail).filter(([key]) => key !== 'revision'),
  );
  return JSON.stringify(content);
};

export function buildConsoleSyncPayload(
  input: BuildConsoleSyncPayloadInput,
): ConsoleSyncPayload;
export function buildConsoleSyncPayload(
  input: BuildConsoleSyncPayloadInput & {
    issueRepository: NonNullable<
      BuildConsoleSyncPayloadInput['issueRepository']
    >;
  },
): Promise<ConsoleSyncPayload>;
export function buildConsoleSyncPayload(
  input: BuildConsoleSyncPayloadInput,
): ConsoleSyncPayload | Promise<ConsoleSyncPayload> {
  if (input.issueRepository !== undefined) {
    return Promise.all(
      [...issueMapOf(input.issues).values()].map(async (issue) => {
        const cached =
          await input.issueRepository?.getStoredIssueOrPullRequestComments(
            issue.url,
            { issueUpdatedAt: issue.lastCommentUpdatedAt ?? null },
          );
        return [
          issue.url,
          {
            comments: cached?.comments ?? [],
            commentCount: issue.commentCount ?? 0,
            lastCommentId: issue.lastCommentId ?? null,
            lastCommentUpdatedAt: asIso(issue.lastCommentUpdatedAt),
            commentsComplete: cached?.isCurrent === true,
          },
        ] as const;
      }),
    ).then((entries) =>
      buildConsoleSyncPayload({
        ...input,
        issueRepository: undefined,
        commentsByUrl: Object.fromEntries(entries),
      }),
    );
  }
  const issues = issueMapOf(input.issues);
  const itemReferences = listItems(input.lists);
  const revision = Math.max(
    (input.previousRevision ?? 0) + 1,
    input.revisionFloor ?? 0,
  );
  const previousDetailsById = new Map(
    (input.previousDetails ?? []).map((detail) => [
      detail.projectItemId,
      detail,
    ]),
  );
  const seen = new Set<string>();
  const details: ConsoleSyncDetail[] = [];
  for (const reference of itemReferences) {
    if (seen.has(reference.projectItemId)) continue;
    seen.add(reference.projectItemId);
    const issue = issues.get(reference.url);
    if (issue === undefined) continue;
    const commentCount = issue.commentCount ?? 0;
    const lastCommentId = issue.lastCommentId ?? null;
    const lastCommentUpdatedAt = asIso(issue.lastCommentUpdatedAt);
    const record = input.commentsByUrl[issue.url];
    const recordMatches =
      record !== undefined &&
      (record.commentCount ?? record.comments.length) === commentCount &&
      (record.lastCommentId === undefined ||
        record.lastCommentId === lastCommentId) &&
      (record.lastCommentUpdatedAt === undefined ||
        record.lastCommentUpdatedAt === lastCommentUpdatedAt);
    const comments =
      record === undefined
        ? []
        : record.comments.map((comment) => ({
            id: comment.id,
            authorLogin:
              'authorLogin' in comment ? comment.authorLogin : comment.author,
            body: comment.body,
            createdAt: asIso(comment.createdAt) ?? '',
            updatedAt: commentUpdatedAt(comment) ?? '',
          }));
    const relatedOpenPullRequestUrls =
      issue.relatedOpenPullRequestUrls ?? reference.relatedOpenPullRequestUrls;
    const pullRequests: Record<string, ConsoleSyncPullRequestInfo> = {};
    for (const pullRequestUrl of issue.isPr
      ? [issue.url, ...relatedOpenPullRequestUrls]
      : relatedOpenPullRequestUrls) {
      const info = input.pullRequestInfoByUrl?.[pullRequestUrl];
      if (info !== undefined) pullRequests[pullRequestUrl] = info;
    }
    const detail = {
      projectItemId: reference.projectItemId,
      url: issue.url,
      isPr: issue.isPr,
      body: issue.body,
      commentCount,
      lastCommentId,
      lastCommentUpdatedAt,
      comments,
      commentsComplete:
        recordMatches &&
        record?.commentsComplete !== false &&
        comments.length === commentCount,
      relatedOpenPullRequestUrls,
      ...(Object.keys(pullRequests).length > 0 ? { pullRequests } : {}),
    } satisfies Omit<ConsoleSyncDetail, 'revision'>;
    const previous = previousDetailsById.get(detail.projectItemId);
    details.push({
      ...detail,
      revision:
        previous !== undefined &&
        typeof previous.revision === 'number' &&
        detailContent(previous) === JSON.stringify(detail)
          ? previous.revision
          : revision,
    });
  }
  return {
    schemaVersion: 1,
    pjcode: input.pjcode,
    syncedAt: input.syncedAt,
    revision,
    sinceRevision: null,
    lists: input.lists,
    details,
    detailProjectItemIds: details.map((detail) => detail.projectItemId),
    completeness: {
      itemCount: seen.size,
      commentsCompleteCount: details.filter((detail) => detail.commentsComplete)
        .length,
      relatedPullRequestLookupFailedCount:
        input.relatedPullRequestLookupFailedCount ?? 0,
    },
  };
}

export const selectConsoleSyncDelta = (
  payload: ConsoleSyncPayload,
  sinceRevision: number | null,
): ConsoleSyncPayload => {
  if (sinceRevision === null || sinceRevision > payload.revision)
    return payload;
  return {
    ...payload,
    sinceRevision,
    details: payload.details.filter(
      (detail) => detail.revision > sinceRevision,
    ),
  };
};
