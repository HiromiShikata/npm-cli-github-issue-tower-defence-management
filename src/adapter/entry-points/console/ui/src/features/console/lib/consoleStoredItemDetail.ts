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
  if (!isRecord(detail) || !isRecord(detail.payloads)) {
    return values;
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
