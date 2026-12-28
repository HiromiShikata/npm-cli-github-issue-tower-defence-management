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
  fs.writeFileSync(tmpPath, JSON.stringify(data));
  fs.renameSync(tmpPath, filePath);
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

export const writeConsoleLists = (params: ConsoleListsWriterParams): void => {
  const { consoleDataOutputDir, pjcode, assigneeLogin } = params;
  if (!consoleDataOutputDir || !pjcode || !assigneeLogin) {
    return;
  }

  const nowMs = params.nowMs ?? Date.now();

  const lockDir = path.join(consoleDataOutputDir, pjcode);
  fs.mkdirSync(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, '.console-list-write.lock');

  const generatedAt =
    params.generatedAt ?? formatConsoleGeneratedAt(new Date());
  const lists: ConsoleLists = new GenerateConsoleListsUseCase().run({
    project: params.project,
    issues: params.issues,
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
    writeLists(consoleDataOutputDir, pjcode, lists);
    return;
  }

  try {
    recordNewlyClosedItems(consoleDataOutputDir, pjcode, params.issues, nowMs);
    writeLists(consoleDataOutputDir, pjcode, lists);
  } finally {
    fs.unlinkSync(lockPath);
  }
};
