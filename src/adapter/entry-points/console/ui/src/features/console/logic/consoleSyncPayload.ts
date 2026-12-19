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
  lists: Record<string, unknown>;
  details: readonly ConsoleSyncDetail[];
  completeness: { itemCount: number; commentsCompleteCount: number };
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
  return { ...json, details } as unknown as ConsoleSyncPayload;
};
