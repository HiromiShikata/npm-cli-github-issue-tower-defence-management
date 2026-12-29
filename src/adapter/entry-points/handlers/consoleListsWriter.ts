import fs from 'fs';
import path from 'path';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import {
  ConsoleLists,
  ConsoleListItem,
  ConsoleQueuedTab,
  ConsoleStatusTab,
  GenerateConsoleListsUseCase,
} from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { appendCloseEventCount } from '../console/consoleCloseEventStore';
import { summarizeLastCommentBodies } from '../console/consoleExecutiveSummary';
import {
  CONSOLE_DONE_TAB_NAMES,
  readDoneProjectItemIds,
  resetDoneProjectItemIdsAcrossTabs,
} from '../console/consoleDoneStore';
import { CONSOLE_LIST_TAB_NAMES, isRecord } from '../console/consoleTabNames';
import {
  listConsoleOwnerMoves,
  type ConsoleOwnerMove,
} from '../console/consoleOwnerMoveStore';
import { readConsoleTabListJson } from './FileSystemConsoleTabsRepository';

export const CONSOLE_WRITE_LOCK_STALE_TIMEOUT_MS = 30 * 1000;
const CONSOLE_WRITE_LOCK_WAIT_TIMEOUT_MS = 2 * 1000;
const CONSOLE_WRITE_LOCK_WAIT_INTERVAL_MS = 10;

export type ConsoleListsWriterParams = {
  consoleDataOutputDir: string | null | undefined;
  pjcode: string | null | undefined;
  assigneeLogin: string | null | undefined;
  project: Project;
  issues: Issue[];
  workflowBlockerStoryName?: string | null | undefined;
  consoleVisibleAssigneeLogins?: string[] | null;
  urlOfStoryView?: string | null;
  generatedAt?: string;
  nowMs?: number;
  defaultTaskNameWithOwner?: string | null;
};

export const formatConsoleGeneratedAt = (date: Date): string =>
  date.toISOString().replace(/\.\d{3}Z$/, 'Z');

const errorCode = (err: unknown): string | null => {
  if (!isRecord(err)) return null;
  const code = err.code;
  return typeof code === 'string' ? code : null;
};

const tryCreateLock = (lockPath: string): boolean => {
  try {
    const fd = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    );
    fs.closeSync(fd);
    return true;
  } catch (err) {
    if (errorCode(err) === 'EEXIST') return false;
    throw err;
  }
};

const acquireLock = (lockPath: string): boolean => {
  const deadline = Date.now() + CONSOLE_WRITE_LOCK_WAIT_TIMEOUT_MS;
  while (Date.now() <= deadline) {
    if (tryCreateLock(lockPath)) return true;
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs >= CONSOLE_WRITE_LOCK_STALE_TIMEOUT_MS) {
        fs.unlinkSync(lockPath);
        continue;
      }
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue;
      throw error;
    }
    Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      CONSOLE_WRITE_LOCK_WAIT_INTERVAL_MS,
    );
  }
  return false;
};

const writeJsonAtomic = (filePath: string, data: unknown): void => {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data));
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(tmpPath);
    } catch (cleanupError) {
      if (errorCode(cleanupError) !== 'ENOENT') throw cleanupError;
    }
    throw error;
  }
};

const readItemIdsFromTabList = (listPath: string): string[] => {
  const parsed = readConsoleTabListJson(listPath);
  if (parsed === null || !Array.isArray(parsed.items)) {
    return [];
  }
  const ids: string[] = [];
  for (const item of parsed.items) {
    if (isRecord(item) && typeof item.itemId === 'string') {
      ids.push(item.itemId);
    }
  }
  return ids;
};

const readTabListJson = (listPath: string): Record<string, unknown> | null => {
  return readConsoleTabListJson(listPath);
};

const preserveNewerIssueUpdates = (
  consoleDataOutputDir: string,
  pjcode: string,
  lists: ConsoleLists,
): ConsoleLists => {
  const existingUpdates = new Map<
    string,
    { updatedAt: string; commentCount?: number }
  >();
  const collect = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      if (!isRecord(item) || typeof item.url !== 'string') continue;
      if (typeof item.updatedAt !== 'string') continue;
      existingUpdates.set(item.url, {
        updatedAt: item.updatedAt,
        commentCount:
          typeof item.commentCount === 'number' ? item.commentCount : undefined,
      });
    }
  };
  for (const tabName of CONSOLE_LIST_TAB_NAMES) {
    const existing = readTabListJson(
      path.join(consoleDataOutputDir, pjcode, tabName, 'list.json'),
    );
    if (existing === null) continue;
    collect(existing.items);
    if (Array.isArray(existing.stories)) {
      for (const story of existing.stories) {
        if (isRecord(story)) collect(story.items);
      }
    }
  }
  const preserveItems = (items: ConsoleListItem[]): ConsoleListItem[] =>
    items.map((item) => {
      const existing = existingUpdates.get(item.url);
      if (
        existing === undefined ||
        item.updatedAt === null ||
        new Date(existing.updatedAt).getTime() <=
          new Date(item.updatedAt).getTime()
      ) {
        return item;
      }
      return {
        ...item,
        updatedAt: existing.updatedAt,
        ...(existing.commentCount === undefined
          ? {}
          : { commentCount: existing.commentCount }),
      };
    });
  const preserveStatusTab = (tab: ConsoleStatusTab): ConsoleStatusTab => ({
    ...tab,
    items: preserveItems(tab.items),
  });
  const preserveQueuedTab = (tab: ConsoleQueuedTab): ConsoleQueuedTab => ({
    ...tab,
    items: preserveItems(tab.items),
  });
  return {
    'workflow-blocker': preserveStatusTab(lists['workflow-blocker']),
    prs: preserveStatusTab(lists.prs),
    'failed-preparation': preserveStatusTab(lists['failed-preparation']),
    'todo-by-human': preserveStatusTab(lists['todo-by-human']),
    queued: preserveQueuedTab(lists.queued),
    stories: {
      ...lists.stories,
      stories: lists.stories.stories.map((story) => ({
        ...story,
        items: preserveItems(story.items),
      })),
    },
  };
};

const recordNewlyClosedItems = (
  consoleDataOutputDir: string,
  pjcode: string,
  issues: Issue[],
  nowMs: number,
): void => {
  const closedItemIds = new Set(
    issues.filter((issue) => issue.isClosed).map((issue) => issue.itemId),
  );
  const previouslyOpenItemIds = new Set<string>();
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const listPath = path.join(consoleDataOutputDir, pjcode, tab, 'list.json');
    for (const itemId of readItemIdsFromTabList(listPath)) {
      previouslyOpenItemIds.add(itemId);
    }
  }
  const alreadyCountedItemIds = new Set<string>();
  for (const tab of CONSOLE_DONE_TAB_NAMES) {
    for (const itemId of readDoneProjectItemIds(
      consoleDataOutputDir,
      pjcode,
      tab,
    )) {
      alreadyCountedItemIds.add(itemId);
    }
  }
  let newlyClosedCount = 0;
  for (const itemId of previouslyOpenItemIds) {
    if (closedItemIds.has(itemId) && !alreadyCountedItemIds.has(itemId)) {
      newlyClosedCount++;
    }
  }
  appendCloseEventCount(consoleDataOutputDir, pjcode, newlyClosedCount, nowMs);
};

const writeLists = (
  consoleDataOutputDir: string,
  pjcode: string,
  lists: ConsoleLists,
): void => {
  const listsWithPreservedUpdates = preserveNewerIssueUpdates(
    consoleDataOutputDir,
    pjcode,
    lists,
  );

  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    writeJsonAtomic(
      path.join(consoleDataOutputDir, pjcode, tab, 'list.json'),
      listsWithPreservedUpdates[tab],
    );
  }

  resetDoneProjectItemIdsAcrossTabs(consoleDataOutputDir, pjcode);
};

const generatedAtMsOf = (generatedAt: string): number =>
  Date.parse(generatedAt);

const newestGeneratedAtMsOnDisk = (
  consoleDataOutputDir: string,
  pjcode: string,
): number | null => {
  let newest: number | null = null;
  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    const list = readTabListJson(
      path.join(consoleDataOutputDir, pjcode, tab, 'list.json'),
    );
    if (list === null || typeof list.generatedAt !== 'string') continue;
    const generatedAtMs = generatedAtMsOf(list.generatedAt);
    if (
      !Number.isNaN(generatedAtMs) &&
      (newest === null || generatedAtMs > newest)
    ) {
      newest = generatedAtMs;
    }
  }
  return newest;
};

const itemIdOf = (item: unknown): string | null => {
  if (!isRecord(item)) return null;
  if (typeof item.projectItemId === 'string') return item.projectItemId;
  return typeof item.itemId === 'string' ? item.itemId : null;
};

const isConsoleListItem = (item: unknown): item is ConsoleListItem =>
  isRecord(item) && itemIdOf(item) !== null;

const filterMovedItems = (
  lists: ConsoleLists,
  moves: ConsoleOwnerMove[],
  generatedAt: string,
  consoleDataOutputDir: string,
  pjcode: string,
): ConsoleLists => {
  const generatedAtMs = generatedAtMsOf(generatedAt);
  const movedByTab = new Map<string, Set<string>>();
  for (const move of moves) {
    if (move.movedAtMs < generatedAtMs) continue;
    for (const tab of move.tabs) {
      const ids = movedByTab.get(tab) ?? new Set<string>();
      ids.add(move.projectItemId);
      movedByTab.set(tab, ids);
    }
  }
  if (movedByTab.size === 0) return lists;
  const removeItems = (items: ConsoleListItem[], tab: string) => {
    const movedIds = movedByTab.get(tab);
    return movedIds === undefined
      ? items
      : items.filter((item) => {
          const itemId = itemIdOf(item);
          return itemId === null || !movedIds.has(itemId);
        });
  };
  const filtered: ConsoleLists = {
    'workflow-blocker': {
      ...lists['workflow-blocker'],
      items: removeItems(lists['workflow-blocker'].items, 'workflow-blocker'),
    },
    prs: { ...lists.prs, items: removeItems(lists.prs.items, 'prs') },
    'failed-preparation': {
      ...lists['failed-preparation'],
      items: removeItems(
        lists['failed-preparation'].items,
        'failed-preparation',
      ),
    },
    'todo-by-human': {
      ...lists['todo-by-human'],
      items: removeItems(lists['todo-by-human'].items, 'todo-by-human'),
    },
    queued: {
      ...lists.queued,
      items: removeItems(lists.queued.items, 'queued'),
    },
    stories: {
      ...lists.stories,
      stories: lists.stories.stories.map((story) => ({
        ...story,
        items: removeItems(story.items, 'stories'),
      })),
    },
  };
  const existingQueued = readTabListJson(
    path.join(consoleDataOutputDir, pjcode, 'queued', 'list.json'),
  );
  if (existingQueued !== null && Array.isArray(existingQueued.items)) {
    const queuedIds = new Set(filtered.queued.items.map(itemIdOf));
    const preservedQueuedItems = existingQueued.items.filter(
      (item): item is ConsoleListItem => {
        const itemId = itemIdOf(item);
        return (
          isConsoleListItem(item) &&
          itemId !== null &&
          movedByTab.get('queued')?.has(itemId) === true &&
          !queuedIds.has(itemId)
        );
      },
    );
    filtered.queued = {
      ...filtered.queued,
      items: [...filtered.queued.items, ...preservedQueuedItems],
    };
  }
  return filtered;
};

export const writeConsoleLists = (
  params: ConsoleListsWriterParams,
): boolean => {
  const { consoleDataOutputDir, pjcode, assigneeLogin } = params;
  if (!consoleDataOutputDir || !pjcode || !assigneeLogin) {
    return false;
  }

  const nowMs = params.nowMs ?? Date.now();

  const lockDir = path.join(consoleDataOutputDir, pjcode);
  fs.mkdirSync(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, '.console-list-write.lock');

  const generatedAt =
    params.generatedAt ?? formatConsoleGeneratedAt(new Date());
  const normalizedIssues = params.issues.map((issue) => ({
    ...issue,
    assignees: Array.isArray(issue.assignees) ? issue.assignees : [],
    labels: Array.isArray(issue.labels) ? issue.labels : [],
    nextActionDate:
      issue.nextActionDate instanceof Date ? issue.nextActionDate : null,
    nextActionHour:
      typeof issue.nextActionHour === 'number' ? issue.nextActionHour : null,
    dependedIssueUrls: Array.isArray(issue.dependedIssueUrls)
      ? issue.dependedIssueUrls
      : [],
    closingIssueReferenceUrls: Array.isArray(issue.closingIssueReferenceUrls)
      ? issue.closingIssueReferenceUrls
      : [],
    plainCrossRepoIssueReferenceUrls: Array.isArray(
      issue.plainCrossRepoIssueReferenceUrls,
    )
      ? issue.plainCrossRepoIssueReferenceUrls
      : [],
    body: typeof issue.body === 'string' ? issue.body : '',
    createdAt: issue.createdAt instanceof Date ? issue.createdAt : new Date(0),
    lastCommentBodies: Array.isArray(issue.lastCommentBodies)
      ? issue.lastCommentBodies
      : [],
  }));
  const lists: ConsoleLists = new GenerateConsoleListsUseCase().run({
    project: params.project,
    issues: normalizedIssues,
    pjcode,
    assigneeLogin,
    generatedAt,
    workflowBlockerStoryName: params.workflowBlockerStoryName ?? null,
    visibleAssigneeLogins: params.consoleVisibleAssigneeLogins ?? null,
    urlOfStoryView: params.urlOfStoryView ?? null,
    now: new Date(nowMs),
    defaultTaskNameWithOwner: params.defaultTaskNameWithOwner ?? null,
    summarizeLastComments: summarizeLastCommentBodies,
  });
  const lockAcquired = acquireLock(lockPath);
  if (!lockAcquired) {
    return false;
  }

  try {
    const newestGeneratedAtMs = newestGeneratedAtMsOnDisk(
      consoleDataOutputDir,
      pjcode,
    );
    if (
      newestGeneratedAtMs !== null &&
      generatedAtMsOf(generatedAt) < newestGeneratedAtMs
    ) {
      return false;
    }
    const listsWithOwnerMoves = filterMovedItems(
      lists,
      listConsoleOwnerMoves(consoleDataOutputDir, pjcode),
      generatedAt,
      consoleDataOutputDir,
      pjcode,
    );
    recordNewlyClosedItems(consoleDataOutputDir, pjcode, params.issues, nowMs);
    writeLists(consoleDataOutputDir, pjcode, listsWithOwnerMoves);
    return true;
  } finally {
    fs.unlinkSync(lockPath);
  }
};
