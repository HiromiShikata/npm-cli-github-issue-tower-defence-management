import * as fs from 'node:fs';
import * as path from 'node:path';

import { CONSOLE_LIST_TAB_NAMES, isRecord } from './consoleTabNames';

export const CONSOLE_ITEM_DETAIL_FORMAT_VERSION = 1;

/**
 * Core REST quota that a detail pass leaves untouched for the rest of the
 * fleet. GitHub grants 5,000 core requests per hour; one item costs roughly
 * 4 to 12 of them, so 1,000 (20%) keeps room for the fleet's own calls. The
 * pass stops below it and resumes on a later pass after the hourly reset.
 */
export const CONSOLE_ITEM_DETAIL_CORE_RATE_LIMIT_RESERVE = 1000;

/**
 * GraphQL points kept for the rest of the fleet. Cross-reference and related
 * pull request reads spend GraphQL points, which GitHub grants at 5,000 per
 * hour; 500 (10%) is the floor below which the pass stops.
 */
export const CONSOLE_ITEM_DETAIL_GRAPHQL_RATE_LIMIT_RESERVE = 500;

/**
 * Wait before a target with a failed or null-updatedAt fetch is tried again
 * in a later pass. The wait doubles per consecutive failure of the same
 * updatedAt and stops at the cap. A changed updatedAt is tried at once.
 */
export const CONSOLE_ITEM_DETAIL_BACKOFF_BASE_MS = 60_000;
export const CONSOLE_ITEM_DETAIL_BACKOFF_CAP_MS = 3_600_000;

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

export type ConsoleItemDetailBudget = { core: number; graphql: number };

/**
 * Returns the REST core and GraphQL quota left for the token that serves
 * `url`, or null when it is unknown. A null budget stops the pass.
 */
export type ConsoleItemDetailBudgetReader = (
  url: string,
) => Promise<ConsoleItemDetailBudget | null>;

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

const readJsonFileOrNull = async (filePath: string): Promise<unknown> => {
  try {
    const parsed: unknown = JSON.parse(
      await fs.promises.readFile(filePath, 'utf8'),
    );
    return parsed;
  } catch {
    return null;
  }
};

const yieldToEventLoop = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

/**
 * Lists every board item once, across all tabs and stories. An item that
 * appears in several tabs keeps its first occurrence.
 */
export const collectConsoleItemDetailTargets = async (
  dataDirectory: string,
  pjcode: string,
): Promise<ConsoleItemDetailTarget[]> =>
  (await readConsoleItemDetailBoard(dataDirectory, pjcode)).targets;

type ConsoleItemDetailBoard = {
  targets: ConsoleItemDetailTarget[];
  readableTabs: number;
};

const readConsoleItemDetailBoard = async (
  dataDirectory: string,
  pjcode: string,
): Promise<ConsoleItemDetailBoard> => {
  const seen = new Set<string>();
  const targets: ConsoleItemDetailTarget[] = [];
  let readableTabs = 0;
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
    const list = await readJsonFileOrNull(
      path.join(dataDirectory, pjcode, tab, 'list.json'),
    );
    if (!isRecord(list)) continue;
    readableTabs += 1;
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
  return { targets, readableTabs };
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
  if (result.statusCode === 429) {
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

const writeFileAtomically = async (
  filePath: string,
  content: string,
): Promise<void> => {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp.${process.pid}`;
  await fs.promises.writeFile(temporaryPath, content);
  await fs.promises.rename(temporaryPath, filePath);
};

export type ConsoleItemDetailPassResult = {
  written: number;
  current: number;
  failed: number;
  stoppedByRateLimit: boolean;
};

/**
 * One stored copy of an item's detail: the tab folder that holds it and the
 * `sourceUpdatedAt` it was built from (null when the file is not usable).
 */
type DetailCopy = { tab: string; sourceUpdatedAt: string | null };

type DetailCopyIndex = Map<string, DetailCopy[]>;

const storedCopyOf = (tab: string, stored: unknown): DetailCopy => {
  const usable =
    isRecord(stored) &&
    stored.formatVersion === CONSOLE_ITEM_DETAIL_FORMAT_VERSION;
  return {
    tab,
    sourceUpdatedAt:
      usable && typeof stored.sourceUpdatedAt === 'string'
        ? stored.sourceUpdatedAt
        : null,
  };
};

/**
 * Reads every stored detail file once, asynchronously, yielding between
 * files. The result is kept in memory for the life of the process, so later
 * passes do not read the detail files again.
 */
const buildDetailCopyIndex = async (
  dataDirectory: string,
  pjcode: string,
): Promise<DetailCopyIndex> => {
  const index: DetailCopyIndex = new Map();
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const directory = detailDirectoryOf(dataDirectory, pjcode, tab);
    let names: string[];
    try {
      names = await fs.promises.readdir(directory);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      await yieldToEventLoop();
      const projectItemId = name.slice(0, -'.json'.length);
      const stored = await readJsonFileOrNull(path.join(directory, name));
      const copies = index.get(projectItemId) ?? [];
      copies.push(storedCopyOf(tab, stored));
      index.set(projectItemId, copies);
    }
  }
  return index;
};

const detailCopyIndexCache = new Map<string, Promise<DetailCopyIndex>>();

const detailCopyIndexOf = (
  dataDirectory: string,
  pjcode: string,
): Promise<DetailCopyIndex> => {
  const key = `${dataDirectory}\u0000${pjcode}`;
  const cached = detailCopyIndexCache.get(key);
  if (cached !== undefined) return cached;
  const built = buildDetailCopyIndex(dataDirectory, pjcode);
  detailCopyIndexCache.set(key, built);
  built.catch(() => detailCopyIndexCache.delete(key));
  return built;
};

const removeDetailFile = async (
  dataDirectory: string,
  pjcode: string,
  projectItemId: string,
  tab: string,
): Promise<void> => {
  await fs.promises.rm(
    consoleItemDetailFilePath(dataDirectory, pjcode, tab, projectItemId),
    { force: true },
  );
};

const hasApiBudget = async (
  budget: ConsoleItemDetailBudgetReader | undefined,
  url: string,
): Promise<boolean> => {
  if (budget === undefined) return true;
  let quota: ConsoleItemDetailBudget | null;
  try {
    quota = await budget(url);
  } catch {
    quota = null;
  }
  return (
    quota !== null &&
    quota.core >= CONSOLE_ITEM_DETAIL_CORE_RATE_LIMIT_RESERVE &&
    quota.graphql >= CONSOLE_ITEM_DETAIL_GRAPHQL_RATE_LIMIT_RESERVE
  );
};

/**
 * The last fetch of one item that failed or had no updatedAt. Kept across
 * passes so that a target is not fetched again before its wait is over.
 */
type ItemBackoff = {
  updatedAt: string | null;
  failures: number;
  nextAttemptAt: number;
};

const backoffCache = new Map<string, Map<string, ItemBackoff>>();

const backoffOf = (
  dataDirectory: string,
  pjcode: string,
): Map<string, ItemBackoff> => {
  const key = `${dataDirectory}\u0000${pjcode}`;
  const existing = backoffCache.get(key);
  if (existing !== undefined) return existing;
  const created = new Map<string, ItemBackoff>();
  backoffCache.set(key, created);
  return created;
};

const backoffDelayOf = (failures: number): number =>
  failures === 0
    ? CONSOLE_ITEM_DETAIL_BACKOFF_BASE_MS
    : Math.min(
        CONSOLE_ITEM_DETAIL_BACKOFF_BASE_MS * 2 ** (failures - 1),
        CONSOLE_ITEM_DETAIL_BACKOFF_CAP_MS,
      );

const findCurrentCopy = (
  copies: DetailCopy[],
  target: ConsoleItemDetailTarget,
): DetailCopy | null => {
  if (target.updatedAt === null) return null;
  const matching = copies.filter(
    (copy) => copy.sourceUpdatedAt === target.updatedAt,
  );
  return (
    matching.find((copy) => copy.tab === target.tab) ?? matching[0] ?? null
  );
};

/**
 * Keeps exactly one stored copy of a current item, in the tab it is on now.
 * A copy in another tab is moved instead of being fetched again.
 */
const adoptCurrentCopy = async (
  dataDirectory: string,
  pjcode: string,
  copies: DetailCopyIndex,
  target: ConsoleItemDetailTarget,
): Promise<boolean> => {
  const entries = copies.get(target.projectItemId) ?? [];
  const current = findCurrentCopy(entries, target);
  if (current === null) return false;
  if (current.tab !== target.tab) {
    try {
      await fs.promises.mkdir(
        detailDirectoryOf(dataDirectory, pjcode, target.tab),
        { recursive: true },
      );
      await fs.promises.rename(
        consoleItemDetailFilePath(
          dataDirectory,
          pjcode,
          current.tab,
          target.projectItemId,
        ),
        consoleItemDetailFilePath(
          dataDirectory,
          pjcode,
          target.tab,
          target.projectItemId,
        ),
      );
    } catch {
      return false;
    }
  }
  for (const copy of entries) {
    if (copy.tab === target.tab) continue;
    await removeDetailFile(
      dataDirectory,
      pjcode,
      target.projectItemId,
      copy.tab,
    );
  }
  copies.set(target.projectItemId, [
    { tab: target.tab, sourceUpdatedAt: target.updatedAt },
  ]);
  return true;
};

/**
 * Deletes the stored detail of every item that is no longer on the board.
 * Skipped when no list file could be read, so that a broken board read does
 * not delete the whole cache.
 */
const pruneDetailsOffBoard = async (
  dataDirectory: string,
  pjcode: string,
  copies: DetailCopyIndex,
  backoff: Map<string, ItemBackoff>,
  board: ConsoleItemDetailBoard,
): Promise<void> => {
  if (board.readableTabs === 0) return;
  const onBoard = new Set(board.targets.map((target) => target.projectItemId));
  for (const projectItemId of [...backoff.keys()]) {
    if (!onBoard.has(projectItemId)) backoff.delete(projectItemId);
  }
  for (const [projectItemId, entries] of copies) {
    if (onBoard.has(projectItemId)) continue;
    for (const copy of entries) {
      await removeDetailFile(dataDirectory, pjcode, projectItemId, copy.tab);
    }
    copies.delete(projectItemId);
  }
};

const logItemFailure = (
  target: ConsoleItemDetailTarget,
  error: unknown,
): void => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    `Console item detail write failed for ${target.url}: ${message}`,
  );
};

/**
 * Writes the detail file of every board item whose stored detail is not
 * current. A pass re-reads the board after each round, so an item updated
 * during a fetch is fetched again; it ends when no item needs a fetch. Each
 * item is fetched at most once per (projectItemId, updatedAt) in a pass, and a
 * failed item is not retried in the same pass. Items are fetched one at a
 * time, most recently updated first, and the event loop is yielded between
 * them. A rate limit, or a core budget below the reserve, stops the pass; the
 * files already written are kept and the next pass resumes.
 */
export const writeConsoleItemDetailFiles = async (params: {
  dataDirectory: string;
  pjcode: string;
  read: ConsoleItemDetailReader;
  now?: () => number;
  budget?: ConsoleItemDetailBudgetReader;
  onItemFailed?: (target: ConsoleItemDetailTarget, error: unknown) => void;
}): Promise<ConsoleItemDetailPassResult> => {
  const now = params.now ?? (() => Date.now());
  const onItemFailed = params.onItemFailed ?? logItemFailure;
  const copies = await detailCopyIndexOf(params.dataDirectory, params.pjcode);
  const backoff = backoffOf(params.dataDirectory, params.pjcode);
  const failedIds = new Set<string>();
  const attempted = new Map<string, string | null>();
  const result: ConsoleItemDetailPassResult = {
    written: 0,
    current: 0,
    failed: 0,
    stoppedByRateLimit: false,
  };
  for (;;) {
    const board = await readConsoleItemDetailBoard(
      params.dataDirectory,
      params.pjcode,
    );
    await pruneDetailsOffBoard(
      params.dataDirectory,
      params.pjcode,
      copies,
      backoff,
      board,
    );
    const pending: ConsoleItemDetailTarget[] = [];
    let currentInRound = 0;
    for (const target of board.targets) {
      if (
        await adoptCurrentCopy(
          params.dataDirectory,
          params.pjcode,
          copies,
          target,
        )
      ) {
        currentInRound += 1;
        continue;
      }
      if (failedIds.has(target.projectItemId)) continue;
      if (
        attempted.has(target.projectItemId) &&
        attempted.get(target.projectItemId) === target.updatedAt
      ) {
        continue;
      }
      const wait = backoff.get(target.projectItemId);
      if (
        wait !== undefined &&
        wait.updatedAt === target.updatedAt &&
        now() < wait.nextAttemptAt
      ) {
        continue;
      }
      pending.push(target);
    }
    result.current = currentInRound;
    if (pending.length === 0) return result;
    pending.sort((left, right) =>
      (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''),
    );
    for (const target of pending) {
      if (!(await hasApiBudget(params.budget, target.url))) {
        result.stoppedByRateLimit = true;
        return result;
      }
      await yieldToEventLoop();
      attempted.set(target.projectItemId, target.updatedAt);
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
        await writeFileAtomically(
          consoleItemDetailFilePath(
            params.dataDirectory,
            params.pjcode,
            target.tab,
            target.projectItemId,
          ),
          JSON.stringify(detail),
        );
        const previous = copies.get(target.projectItemId) ?? [];
        for (const copy of previous) {
          if (copy.tab === target.tab) continue;
          await removeDetailFile(
            params.dataDirectory,
            params.pjcode,
            target.projectItemId,
            copy.tab,
          );
        }
        copies.set(target.projectItemId, [
          { tab: target.tab, sourceUpdatedAt: target.updatedAt },
        ]);
        if (target.updatedAt === null) {
          backoff.set(target.projectItemId, {
            updatedAt: null,
            failures: 0,
            nextAttemptAt: now() + backoffDelayOf(0),
          });
        } else {
          backoff.delete(target.projectItemId);
        }
        result.written += 1;
      } catch (error: unknown) {
        if (error instanceof ConsoleItemDetailRateLimitedError) {
          result.stoppedByRateLimit = true;
          return result;
        }
        result.failed += 1;
        failedIds.add(target.projectItemId);
        const previous = backoff.get(target.projectItemId);
        const sameStreak =
          previous !== undefined &&
          previous.updatedAt === target.updatedAt &&
          previous.failures > 0;
        const failures = sameStreak ? previous.failures + 1 : 1;
        backoff.set(target.projectItemId, {
          updatedAt: target.updatedAt,
          failures,
          nextAttemptAt: now() + backoffDelayOf(failures),
        });
        if (!sameStreak) onItemFailed(target, error);
      }
    }
  }
};
