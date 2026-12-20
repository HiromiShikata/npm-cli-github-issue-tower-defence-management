import fs from 'fs';
import path from 'path';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import {
  ConsoleLists,
  GenerateConsoleListsUseCase,
} from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { appendCloseEventCount } from '../console/consoleCloseEventStore';
import {
  CONSOLE_DONE_TAB_NAMES,
  readDoneProjectItemIds,
  resetDoneProjectItemIdsAcrossTabs,
} from '../console/consoleDoneStore';
import { CONSOLE_LIST_TAB_NAMES, isRecord } from '../console/consoleTabNames';
import {
  buildConsoleSyncPayload,
  type ConsoleSyncDetail,
  type ConsoleSyncPullRequestInfo,
} from '../console/consoleSyncPayload';
import type { IssueComment } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

export const CONSOLE_WRITE_LOCK_STALE_TIMEOUT_MS = 30 * 1000;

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
  pullRequestInfoByUrl?: Record<string, ConsoleSyncPullRequestInfo>;
  commentsByUrl?: Record<
    string,
    {
      comments: readonly IssueComment[];
      commentCount?: number;
      lastCommentId?: number | null;
      lastCommentUpdatedAt?: string | null;
      commentsComplete?: boolean;
    }
  >;
  relatedOpenPullRequestUrlsByIssueUrl?: Record<string, readonly string[]>;
  relatedPullRequestLookupFailedCount?: number;
};

export const readPreviousPullRequestInfo = (
  syncPath: string,
): Record<string, ConsoleSyncPullRequestInfo> => {
  try {
    const previous: unknown = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
    if (!isRecord(previous) || !Array.isArray(previous.details)) return {};
    const carried: Record<string, ConsoleSyncPullRequestInfo> = {};
    for (const detail of previous.details) {
      if (!isRecord(detail) || !isRecord(detail.pullRequests)) continue;
      for (const [url, info] of Object.entries(detail.pullRequests)) {
        if (isRecord(info)) {
          carried[url] = {
            files: info.files,
            commits: info.commits,
            status: info.status,
          };
        }
      }
    }
    return carried;
  } catch {
    return {};
  }
};

const readPreviousSync = (
  syncPath: string,
): { revision: number | null; details: ConsoleSyncDetail[] } => {
  try {
    const previous: unknown = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
    if (!isRecord(previous) || !Array.isArray(previous.details))
      return { revision: null, details: [] };
    return {
      revision:
        typeof previous.revision === 'number' &&
        Number.isFinite(previous.revision)
          ? previous.revision
          : null,
      details: previous.details.filter(isConsoleSyncDetail),
    };
  } catch {
    return { revision: null, details: [] };
  }
};

export { readPreviousSync };

const readSidecarRevision = (syncPath: string): number | null => {
  try {
    const sidecar: unknown = JSON.parse(
      fs.readFileSync(
        path.join(path.dirname(syncPath), 'console-sync-revision.json'),
        'utf8',
      ),
    );
    return isRecord(sidecar) &&
      typeof sidecar.revision === 'number' &&
      Number.isFinite(sidecar.revision)
      ? sidecar.revision
      : null;
  } catch {
    return null;
  }
};

const isConsoleSyncDetail = (value: unknown): value is ConsoleSyncDetail =>
  isRecord(value) &&
  typeof value.projectItemId === 'string' &&
  typeof value.url === 'string' &&
  typeof value.revision === 'number' &&
  typeof value.isPr === 'boolean' &&
  typeof value.body === 'string' &&
  Array.isArray(value.comments);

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

const writeJsonAtomic = (filePath: string, data: unknown): void => {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data));
  fs.renameSync(tmpPath, filePath);
};

const readItemIdsFromTabList = (listPath: string): string[] => {
  let raw: string;
  try {
    raw = fs.readFileSync(listPath, 'utf-8');
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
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

export const writeConsoleLists = (params: ConsoleListsWriterParams): void => {
  const { consoleDataOutputDir, pjcode, assigneeLogin } = params;
  if (!consoleDataOutputDir || !pjcode || !assigneeLogin) {
    return;
  }

  const nowMs = params.nowMs ?? Date.now();

  const lockDir = path.join(consoleDataOutputDir, pjcode);
  fs.mkdirSync(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, '.console-list-write.lock');

  let lockAcquired = tryCreateLock(lockPath);
  if (!lockAcquired) {
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs >= CONSOLE_WRITE_LOCK_STALE_TIMEOUT_MS) {
        fs.unlinkSync(lockPath);
        lockAcquired = tryCreateLock(lockPath);
      }
    } catch {}
  }

  if (lockAcquired) {
    try {
      recordNewlyClosedItems(
        consoleDataOutputDir,
        pjcode,
        params.issues,
        nowMs,
      );
    } finally {
      fs.unlinkSync(lockPath);
    }
  }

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
    relatedOpenPullRequestUrlsByIssueUrl:
      params.relatedOpenPullRequestUrlsByIssueUrl,
  });

  for (const tab of CONSOLE_LIST_TAB_NAMES) {
    writeJsonAtomic(
      path.join(consoleDataOutputDir, pjcode, tab, 'list.json'),
      lists[tab],
    );
  }

  const issuesByUrl = Object.fromEntries(
    params.issues.map((issue) => [issue.url, issue]),
  );
  const syncPath = path.join(consoleDataOutputDir, pjcode, 'sync.json');
  const previousSync = readPreviousSync(syncPath);
  const previousRevision =
    previousSync.revision ?? readSidecarRevision(syncPath);
  const payload = buildConsoleSyncPayload({
    pjcode,
    syncedAt: generatedAt,
    lists: Object.fromEntries(Object.entries(lists)),
    issues: issuesByUrl,
    commentsByUrl: params.commentsByUrl ?? {},
    pullRequestInfoByUrl: {
      ...readPreviousPullRequestInfo(syncPath),
      ...(params.pullRequestInfoByUrl ?? {}),
    },
    previousRevision,
    previousDetails: previousSync.details,
    revisionFloor: nowMs,
    relatedPullRequestLookupFailedCount:
      params.relatedPullRequestLookupFailedCount ?? 0,
  });
  writeJsonAtomic(syncPath, payload);
  writeJsonAtomic(
    path.join(path.dirname(syncPath), 'console-sync-revision.json'),
    { revision: payload.revision },
  );

  resetDoneProjectItemIdsAcrossTabs(consoleDataOutputDir, pjcode);
};
