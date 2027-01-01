import * as fs from 'node:fs';
import * as path from 'node:path';

import { CONSOLE_LIST_TAB_NAMES, isRecord } from './consoleTabNames';

export const CONSOLE_ITEM_DETAIL_FORMAT_VERSION = 1;

export const CONSOLE_ITEM_DETAIL_ENDPOINTS = {
  itemBody: '/api/itembody',
  comments: '/api/comments',
  issueTitle: '/api/issuetitle',
  crossReferences: '/api/crossreferences',
  prFiles: '/api/prfiles',
  prCommits: '/api/prcommits',
  pullRequestStatus: '/api/pullrequeststatus',
  relatedPrs: '/api/relatedprs',
} as const;

export type ConsoleItemDetailEndpointResult = {
  statusCode: number;
  body: unknown;
} | null;

export type ConsoleItemDetailReader = (
  endpointPath: string,
  url: string,
) => Promise<ConsoleItemDetailEndpointResult>;

/**
 * Key under which one endpoint payload is stored inside a detail file.
 * The client uses the same key form for every endpoint, including the
 * related pull requests' files and commits.
 */
export const consoleItemDetailPayloadKey = (
  endpointPath: string,
  url: string,
): string => `${endpointPath}?url=${encodeURIComponent(url)}`;

export type ConsoleItemDetailTarget = {
  projectItemId: string;
  tab: string;
  url: string;
  isPr: boolean;
  updatedAt: string | null;
};

export class ConsoleItemDetailRateLimitedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConsoleItemDetailRateLimitedError';
  }
}

const detailDirectoryOf = (
  dataDirectory: string,
  pjcode: string,
  tab: string,
): string => path.join(dataDirectory, pjcode, tab, 'detail');

export const consoleItemDetailFilePath = (
  dataDirectory: string,
  pjcode: string,
  tab: string,
  projectItemId: string,
): string =>
  path.join(
    detailDirectoryOf(dataDirectory, pjcode, tab),
    `${projectItemId}.json`,
  );

const readJsonFileOrNull = (filePath: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed;
  } catch {
    return null;
  }
};

const isRateLimitResult = (result: {
  statusCode: number;
  body: unknown;
}): boolean => result.statusCode === 429;

/**
 * Lists every board item once, across all tabs and stories. An item that
 * appears in several tabs keeps its first occurrence.
 */
export const collectConsoleItemDetailTargets = (
  dataDirectory: string,
  pjcode: string,
): ConsoleItemDetailTarget[] => {
  const seen = new Set<string>();
  const targets: ConsoleItemDetailTarget[] = [];
  const addItem = (tab: string, item: unknown): void => {
    if (!isRecord(item)) return;
    const projectItemId = item.projectItemId;
    const url = item.url;
    if (typeof projectItemId !== 'string' || typeof url !== 'string') return;
    if (seen.has(projectItemId)) return;
    seen.add(projectItemId);
    targets.push({
      projectItemId,
      tab,
      url,
      isPr: item.isPr === true,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
    });
  };
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const list = readJsonFileOrNull(
      path.join(dataDirectory, pjcode, tab, 'list.json'),
    );
    if (!isRecord(list)) continue;
    if (Array.isArray(list.items)) {
      for (const item of list.items) addItem(tab, item);
    }
    if (Array.isArray(list.stories)) {
      for (const story of list.stories) {
        if (isRecord(story) && Array.isArray(story.items)) {
          for (const item of story.items) addItem(tab, item);
        }
      }
    }
  }
  return targets;
};

/**
 * A stored detail is current when it was built from the item's current
 * `updatedAt`. An item without `updatedAt` is never considered current.
 */
export const isConsoleItemDetailCurrent = (
  dataDirectory: string,
  pjcode: string,
  target: ConsoleItemDetailTarget,
): boolean => {
  if (target.updatedAt === null) return false;
  const stored = readJsonFileOrNull(
    consoleItemDetailFilePath(
      dataDirectory,
      pjcode,
      target.tab,
      target.projectItemId,
    ),
  );
  return (
    isRecord(stored) &&
    stored.formatVersion === CONSOLE_ITEM_DETAIL_FORMAT_VERSION &&
    stored.sourceUpdatedAt === target.updatedAt
  );
};

const readEndpoint = async (
  read: ConsoleItemDetailReader,
  endpointPath: string,
  url: string,
  payloads: Record<string, unknown>,
): Promise<void> => {
  const result = await read(endpointPath, url);
  if (result === null) {
    throw new Error(`endpoint unavailable: ${endpointPath}`);
  }
  if (isRateLimitResult(result)) {
    throw new ConsoleItemDetailRateLimitedError(
      `rate limited while reading ${endpointPath} for ${url}`,
    );
  }
  if (result.statusCode !== 200) {
    throw new Error(`endpoint ${endpointPath} returned ${result.statusCode}`);
  }
  payloads[consoleItemDetailPayloadKey(endpointPath, url)] = result.body;
};

/**
 * Builds every endpoint payload one item's detail page needs, including the
 * changed files and commits of its related pull requests.
 */
export const buildConsoleItemDetailPayloads = async (
  read: ConsoleItemDetailReader,
  target: ConsoleItemDetailTarget,
): Promise<Record<string, unknown>> => {
  const payloads: Record<string, unknown> = {};
  const endpoints: string[] = [
    CONSOLE_ITEM_DETAIL_ENDPOINTS.itemBody,
    CONSOLE_ITEM_DETAIL_ENDPOINTS.comments,
    CONSOLE_ITEM_DETAIL_ENDPOINTS.issueTitle,
    CONSOLE_ITEM_DETAIL_ENDPOINTS.crossReferences,
  ];
  if (target.isPr) {
    endpoints.push(
      CONSOLE_ITEM_DETAIL_ENDPOINTS.prFiles,
      CONSOLE_ITEM_DETAIL_ENDPOINTS.prCommits,
      CONSOLE_ITEM_DETAIL_ENDPOINTS.pullRequestStatus,
    );
  } else {
    endpoints.push(CONSOLE_ITEM_DETAIL_ENDPOINTS.relatedPrs);
  }
  for (const endpoint of endpoints) {
    await readEndpoint(read, endpoint, target.url, payloads);
  }
  if (!target.isPr) {
    const related =
      payloads[
        consoleItemDetailPayloadKey(
          CONSOLE_ITEM_DETAIL_ENDPOINTS.relatedPrs,
          target.url,
        )
      ];
    const relatedUrls: string[] = [];
    if (isRecord(related) && Array.isArray(related.relatedPullRequests)) {
      for (const pullRequest of related.relatedPullRequests) {
        if (isRecord(pullRequest) && typeof pullRequest.url === 'string') {
          relatedUrls.push(pullRequest.url);
        }
      }
    }
    for (const relatedUrl of relatedUrls) {
      await readEndpoint(
        read,
        CONSOLE_ITEM_DETAIL_ENDPOINTS.prFiles,
        relatedUrl,
        payloads,
      );
      await readEndpoint(
        read,
        CONSOLE_ITEM_DETAIL_ENDPOINTS.prCommits,
        relatedUrl,
        payloads,
      );
    }
  }
  return payloads;
};

const writeFileAtomically = (filePath: string, content: string): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(temporaryPath, content);
  fs.renameSync(temporaryPath, filePath);
};

export type ConsoleItemDetailPassResult = {
  written: number;
  current: number;
  failed: number;
  stoppedByRateLimit: boolean;
};

const yieldToEventLoop = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

/**
 * Writes the detail file of every board item whose stored detail is not
 * current. Items are fetched one at a time, most recently updated first, and
 * the event loop is yielded between items. The board is re-read after each
 * round, so an item updated during a fetch is fetched again. A rate limit
 * stops the pass; the files already written are kept and the next pass
 * resumes from the remaining items.
 */
export const writeConsoleItemDetailFiles = async (params: {
  dataDirectory: string;
  pjcode: string;
  read: ConsoleItemDetailReader;
  now?: () => number;
}): Promise<ConsoleItemDetailPassResult> => {
  const now = params.now ?? (() => Date.now());
  const failedIds = new Set<string>();
  const result: ConsoleItemDetailPassResult = {
    written: 0,
    current: 0,
    failed: 0,
    stoppedByRateLimit: false,
  };
  for (;;) {
    const targets = collectConsoleItemDetailTargets(
      params.dataDirectory,
      params.pjcode,
    );
    const pending: ConsoleItemDetailTarget[] = [];
    let currentInRound = 0;
    for (const target of targets) {
      if (
        isConsoleItemDetailCurrent(params.dataDirectory, params.pjcode, target)
      ) {
        currentInRound += 1;
      } else if (!failedIds.has(target.projectItemId)) {
        pending.push(target);
      }
    }
    result.current = currentInRound;
    if (pending.length === 0) return result;
    pending.sort((left, right) =>
      (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''),
    );
    let writtenThisRound = 0;
    for (const target of pending) {
      await yieldToEventLoop();
      try {
        const payloads = await buildConsoleItemDetailPayloads(
          params.read,
          target,
        );
        const detail = {
          formatVersion: CONSOLE_ITEM_DETAIL_FORMAT_VERSION,
          projectItemId: target.projectItemId,
          url: target.url,
          isPr: target.isPr,
          sourceUpdatedAt: target.updatedAt,
          revision: now(),
          payloads,
        };
        writeFileAtomically(
          consoleItemDetailFilePath(
            params.dataDirectory,
            params.pjcode,
            target.tab,
            target.projectItemId,
          ),
          JSON.stringify(detail),
        );
        result.written += 1;
        writtenThisRound += 1;
      } catch (error: unknown) {
        if (error instanceof ConsoleItemDetailRateLimitedError) {
          result.stoppedByRateLimit = true;
          return result;
        }
        result.failed += 1;
        failedIds.add(target.projectItemId);
      }
    }
    if (writtenThisRound === 0) return result;
  }
};
