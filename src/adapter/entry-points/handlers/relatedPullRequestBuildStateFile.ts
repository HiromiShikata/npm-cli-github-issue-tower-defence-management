import fs from 'fs';
import path from 'path';
import type { RelatedPullRequestBuildState } from './warmConsoleRelatedOpenPullRequests';

export const RELATED_PULL_REQUEST_BUILD_STATE_FILE_NAME =
  'related-pull-request-build-state.json';

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(new Date(value).getTime());

/**
 * Reads the state the previous successful build left behind.
 * A missing or unreadable file yields null, which makes the next build look every open task up again.
 */
export const readRelatedPullRequestBuildState = (
  filePath: string,
): RelatedPullRequestBuildState | null => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'searchedAt' in parsed &&
      isIsoTimestamp(parsed.searchedAt) &&
      'lastFullLookupAt' in parsed &&
      isIsoTimestamp(parsed.lastFullLookupAt) &&
      'pendingIssueUrls' in parsed &&
      Array.isArray(parsed.pendingIssueUrls) &&
      parsed.pendingIssueUrls.every(
        (url: unknown): url is string => typeof url === 'string',
      )
    ) {
      return {
        searchedAt: parsed.searchedAt,
        lastFullLookupAt: parsed.lastFullLookupAt,
        pendingIssueUrls: parsed.pendingIssueUrls,
      };
    }
    return null;
  } catch {
    return null;
  }
};

export const writeRelatedPullRequestBuildState = (
  filePath: string,
  state: RelatedPullRequestBuildState,
): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(state));
  fs.renameSync(tempPath, filePath);
};
