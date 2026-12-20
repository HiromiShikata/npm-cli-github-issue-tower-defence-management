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
  relatedOpenPullRequestUrls: string[];
  pullRequests?: Record<string, ConsoleSyncPullRequestInfo>;
};

export type ConsoleSyncPayload = {
  schemaVersion: 1;
  pjcode: string;
  syncedAt: string;
  revision: number;
  sinceRevision: number | null;
  syncTag?: string;
  lists: Record<string, unknown>;
  details: readonly ConsoleSyncDetail[];
  detailProjectItemIds: string[];
  completeness: {
    itemCount: number;
    commentsCompleteCount: number;
    relatedPullRequestLookupFailedCount?: number;
  };
};

export type ConsoleSyncParseError = { kind: 'invalid'; reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseConsoleSyncPayload = (
  json: unknown,
): ConsoleSyncPayload | ConsoleSyncParseError => {
  if (!isRecord(json))
    return { kind: 'invalid', reason: 'payload is not an object' };
  if (json.schemaVersion !== 1)
    return { kind: 'invalid', reason: 'unsupported schema version' };
  if (typeof json.pjcode !== 'string' || typeof json.syncedAt !== 'string') {
    return { kind: 'invalid', reason: 'missing project or sync timestamp' };
  }
  if (
    typeof json.revision !== 'number' ||
    (json.sinceRevision !== null && typeof json.sinceRevision !== 'number') ||
    !Array.isArray(json.detailProjectItemIds) ||
    !json.detailProjectItemIds.every((id) => typeof id === 'string')
  )
    return {
      kind: 'invalid',
      reason: 'payload revision metadata has invalid shape',
    };
  if (json.syncTag !== undefined && typeof json.syncTag !== 'string')
    return { kind: 'invalid', reason: 'payload sync tag has invalid shape' };
  if (
    !isRecord(json.lists) ||
    !Array.isArray(json.details) ||
    !isRecord(json.completeness)
  ) {
    return { kind: 'invalid', reason: 'payload sections have invalid shapes' };
  }
  if (
    typeof json.completeness.itemCount !== 'number' ||
    typeof json.completeness.commentsCompleteCount !== 'number'
  ) {
    return {
      kind: 'invalid',
      reason: 'payload completeness has invalid shape',
    };
  }
  const details = json.details.map((detail) => {
    if (!isRecord(detail)) return detail;
    return {
      ...detail,
      relatedOpenPullRequestUrls: Array.isArray(
        detail.relatedOpenPullRequestUrls,
      )
        ? detail.relatedOpenPullRequestUrls.filter(
            (url): url is string => typeof url === 'string',
          )
        : [],
    };
  });
  if (
    details.some(
      (detail) => !isRecord(detail) || typeof detail.revision !== 'number',
    )
  )
    return { kind: 'invalid', reason: 'detail revision has invalid shape' };
  return { ...json, details } as unknown as ConsoleSyncPayload;
};
