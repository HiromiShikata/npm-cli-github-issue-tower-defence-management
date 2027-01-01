import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleCommit,
  ConsoleCrossReference,
  ConsoleIssueState,
  ConsolePullRequestStatus,
  ConsoleRelatedPullRequest,
} from '../logic/types';
import {
  parseComments,
  parseCommits,
  parseCrossReferences,
  parseFiles,
  parsePullRequestStatus,
  parseRelatedPrs,
  parseState,
} from './consoleApi';

/**
 * Endpoint paths whose payloads a stored detail file holds. The server writer
 * (consoleItemDetailWriter.ts) stores one payload per endpoint and url under
 * `consoleStoredPayloadKey`, so the device reads the same payloads the
 * network endpoints return.
 */
export const CONSOLE_STORED_ENDPOINTS = {
  itemBody: '/api/itembody',
  comments: '/api/comments',
  issueTitle: '/api/issuetitle',
  crossReferences: '/api/crossreferences',
  prFiles: '/api/prfiles',
  prCommits: '/api/prcommits',
  pullRequestStatus: '/api/pullrequeststatus',
  relatedPrs: '/api/relatedprs',
} as const;

export const consoleStoredPayloadKey = (
  endpointPath: string,
  url: string,
): string => `${endpointPath}?url=${encodeURIComponent(url)}`;

export type ConsoleStoredItemDetailValues = {
  body?: string;
  comments?: ConsoleComment[];
  state?: ConsoleIssueState;
  crossReferences?: ConsoleCrossReference[];
  files?: ConsoleChangedFile[];
  commits?: ConsoleCommit[];
  pullRequestStatus?: ConsolePullRequestStatus;
  relatedPullRequests?: ConsoleRelatedPullRequest[];
  relatedFilesByUrl: Map<string, ConsoleChangedFile[]>;
  relatedCommitsByUrl: Map<string, ConsoleCommit[]>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * A malformed stored payload loses only its own value; the other values of the
 * same stored detail are still shown.
 */
const tryParse = <T>(parse: () => T): T | undefined => {
  try {
    return parse();
  } catch {
    return undefined;
  }
};

const relatedPullRequestUrlsOf = (payload: unknown): string[] => {
  if (!isRecord(payload) || !Array.isArray(payload.relatedPullRequests)) {
    return [];
  }
  const urls: string[] = [];
  for (const pullRequest of payload.relatedPullRequests) {
    if (isRecord(pullRequest) && typeof pullRequest.url === 'string') {
      urls.push(pullRequest.url);
    }
  }
  return urls;
};

/**
 * Reads a legacy flat stored detail, whose values sit at the top level of the
 * detail instead of under `payloads`. Each value is taken as stored, and a
 * value that is absent or of the wrong shape stays undefined.
 */
const readLegacyFlatValues = (
  detail: Record<string, unknown>,
  values: ConsoleStoredItemDetailValues,
): ConsoleStoredItemDetailValues => {
  if (typeof detail.body === 'string') values.body = detail.body;
  if (Array.isArray(detail.comments))
    values.comments = detail.comments as ConsoleComment[];
  if (isRecord(detail.state))
    values.state = detail.state as ConsoleIssueState;
  if (Array.isArray(detail.crossReferences))
    values.crossReferences = detail.crossReferences as ConsoleCrossReference[];
  if (Array.isArray(detail.files))
    values.files = detail.files as ConsoleChangedFile[];
  if (Array.isArray(detail.commits))
    values.commits = detail.commits as ConsoleCommit[];
  if (isRecord(detail.pullRequestStatus))
    values.pullRequestStatus =
      detail.pullRequestStatus as ConsolePullRequestStatus;
  return values;
};

/**
 * Reads the values of one stored item detail. A value whose payload is absent
 * from the stored detail stays undefined, so the caller does not seed it.
 */
export const readStoredItemDetailValues = (
  detail: unknown,
  itemUrl: string,
): ConsoleStoredItemDetailValues => {
  const values: ConsoleStoredItemDetailValues = {
    relatedFilesByUrl: new Map(),
    relatedCommitsByUrl: new Map(),
  };
  if (!isRecord(detail)) {
    return values;
  }
  if (!isRecord(detail.payloads)) {
    return readLegacyFlatValues(detail, values);
  }
  const payloads = detail.payloads;
  const payloadOf = (endpointPath: string, url: string): unknown =>
    payloads[consoleStoredPayloadKey(endpointPath, url)];

  const bodyPayload = payloadOf(CONSOLE_STORED_ENDPOINTS.itemBody, itemUrl);
  if (isRecord(bodyPayload) && typeof bodyPayload.body === 'string') {
    values.body = bodyPayload.body;
  }
  const commentsPayload = payloadOf(CONSOLE_STORED_ENDPOINTS.comments, itemUrl);
  if (commentsPayload !== undefined) {
    values.comments = tryParse(() => parseComments(commentsPayload));
  }
  const statePayload = payloadOf(CONSOLE_STORED_ENDPOINTS.issueTitle, itemUrl);
  if (statePayload !== undefined) {
    values.state = tryParse(() => parseState(statePayload));
  }
  const crossReferencesPayload = payloadOf(
    CONSOLE_STORED_ENDPOINTS.crossReferences,
    itemUrl,
  );
  if (crossReferencesPayload !== undefined) {
    values.crossReferences = tryParse(() =>
      parseCrossReferences(crossReferencesPayload),
    );
  }
  const filesPayload = payloadOf(CONSOLE_STORED_ENDPOINTS.prFiles, itemUrl);
  if (filesPayload !== undefined) {
    values.files = tryParse(() => parseFiles(filesPayload));
  }
  const commitsPayload = payloadOf(CONSOLE_STORED_ENDPOINTS.prCommits, itemUrl);
  if (commitsPayload !== undefined) {
    values.commits = tryParse(() => parseCommits(commitsPayload));
  }
  const statusPayload = payloadOf(
    CONSOLE_STORED_ENDPOINTS.pullRequestStatus,
    itemUrl,
  );
  if (statusPayload !== undefined) {
    values.pullRequestStatus = tryParse(() =>
      parsePullRequestStatus(statusPayload),
    );
  }
  const relatedPayload = payloadOf(
    CONSOLE_STORED_ENDPOINTS.relatedPrs,
    itemUrl,
  );
  if (relatedPayload !== undefined) {
    values.relatedPullRequests = tryParse(() =>
      parseRelatedPrs(relatedPayload),
    );
    for (const relatedUrl of relatedPullRequestUrlsOf(relatedPayload)) {
      const relatedFiles = payloadOf(
        CONSOLE_STORED_ENDPOINTS.prFiles,
        relatedUrl,
      );
      if (relatedFiles !== undefined) {
        const files = tryParse(() => parseFiles(relatedFiles));
        if (files !== undefined)
          values.relatedFilesByUrl.set(relatedUrl, files);
      }
      const relatedCommits = payloadOf(
        CONSOLE_STORED_ENDPOINTS.prCommits,
        relatedUrl,
      );
      if (relatedCommits !== undefined) {
        const commits = tryParse(() => parseCommits(relatedCommits));
        if (commits !== undefined)
          values.relatedCommitsByUrl.set(relatedUrl, commits);
      }
    }
  }
  return values;
};
