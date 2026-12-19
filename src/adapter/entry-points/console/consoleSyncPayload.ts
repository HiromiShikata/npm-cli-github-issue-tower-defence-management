import type { Issue } from '../../../domain/entities/Issue';
import type { IssueComment } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

export type ConsoleSyncComment = {
  id: number;
  authorLogin: string;
  body: string;
  createdAt: string;
  updatedAt: string;
};

export type ConsoleSyncDetail = {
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
};

export type ConsoleSyncPayload = {
  schemaVersion: 1;
  pjcode: string;
  syncedAt: string;
  lists: Record<string, unknown>;
  details: ConsoleSyncDetail[];
  completeness: { itemCount: number; commentsCompleteCount: number };
};

type ConsoleSyncIssue = Pick<Issue, 'itemId' | 'url' | 'isPr' | 'body'> & {
  relatedOpenPullRequestUrls?: string[];
  commentCount?: number;
  lastCommentId?: number | null;
  lastCommentUpdatedAt?: Date | null;
};

type ConsoleSyncCommentRecord = {
  comments: readonly (IssueComment | ConsoleSyncComment)[];
  commentCount?: number;
  lastCommentId?: number | null;
  lastCommentUpdatedAt?: string | null;
};

export type BuildConsoleSyncPayloadInput = {
  pjcode: string;
  syncedAt: string;
  lists: Record<string, unknown>;
  issues: Record<string, ConsoleSyncIssue> | readonly ConsoleSyncIssue[];
  commentsByUrl: Record<string, ConsoleSyncCommentRecord | undefined>;
};

const asIso = (value: Date | string | null | undefined): string | null =>
  value === null || value === undefined
    ? null
    : value instanceof Date
      ? value.toISOString()
      : value;

const commentUpdatedAt = (comment: IssueComment | ConsoleSyncComment): string | null =>
  'updatedAt' in comment ? comment.updatedAt : comment.createdAt.toISOString();

const issueMapOf = (
  issues: BuildConsoleSyncPayloadInput['issues'],
): Map<string, ConsoleSyncIssue> =>
  Array.isArray(issues)
    ? new Map(issues.map((issue) => [issue.url, issue]))
    : new Map(Object.entries(issues));

const listItems = (lists: Record<string, unknown>): { url: string; projectItemId: string; relatedOpenPullRequestUrls: string[] }[] => {
  const result: { url: string; projectItemId: string; relatedOpenPullRequestUrls: string[] }[] = [];
  for (const list of Object.values(lists)) {
    if (typeof list !== 'object' || list === null) continue;
    const items = (list as { items?: unknown }).items;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (typeof item !== 'object' || item === null) continue;
      const value = item as { url?: unknown; projectItemId?: unknown; itemId?: unknown; relatedOpenPullRequestUrls?: unknown };
      if (typeof value.url === 'string' && typeof (value.projectItemId ?? value.itemId) === 'string') {
        result.push({ url: value.url, projectItemId: String(value.projectItemId ?? value.itemId), relatedOpenPullRequestUrls: Array.isArray(value.relatedOpenPullRequestUrls) ? value.relatedOpenPullRequestUrls.filter((url): url is string => typeof url === 'string') : [] });
      }
    }
  }
  return result;
};

export const buildConsoleSyncPayload = (
  input: BuildConsoleSyncPayloadInput,
): ConsoleSyncPayload => {
  const issues = issueMapOf(input.issues);
  const itemReferences = listItems(input.lists);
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
      (record.lastCommentId === undefined || record.lastCommentId === lastCommentId) &&
      (record.lastCommentUpdatedAt === undefined || record.lastCommentUpdatedAt === lastCommentUpdatedAt);
    const comments = recordMatches
      ? record.comments.map((comment) => ({
          id: comment.id,
          authorLogin: 'authorLogin' in comment ? comment.authorLogin : comment.author,
          body: comment.body,
          createdAt: asIso(comment.createdAt) ?? '',
          updatedAt: commentUpdatedAt(comment) ?? '',
        }))
      : [];
    details.push({
      projectItemId: reference.projectItemId,
      url: issue.url,
      isPr: issue.isPr,
      body: issue.body,
      commentCount,
      lastCommentId,
      lastCommentUpdatedAt,
      comments,
      commentsComplete: comments.length === commentCount,
      relatedOpenPullRequestUrls: issue.relatedOpenPullRequestUrls ?? reference.relatedOpenPullRequestUrls,
    });
  }
  return {
    schemaVersion: 1,
    pjcode: input.pjcode,
    syncedAt: input.syncedAt,
    lists: input.lists,
    details,
    completeness: {
      itemCount: details.length,
      commentsCompleteCount: details.filter((detail) => detail.commentsComplete).length,
    },
  };
};
