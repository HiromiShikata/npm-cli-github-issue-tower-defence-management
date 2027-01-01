import fs from 'fs';
import path from 'path';
import { threadId } from 'node:worker_threads';
import type {
  ConsoleListItem,
  ConsoleTabName,
} from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import type { ConsoleTabsRepository } from '../../../domain/usecases/adapter-interfaces/ConsoleTabsRepository';
import type { IssueUpdate } from '../../../domain/entities/IssueUpdate';
import {
  CONSOLE_LIST_TAB_NAMES,
  sortByStoryOrder,
} from '../console/consoleTabNames';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

type ConsoleTabListFileMetadata = {
  inode: string;
  size: string;
  modifiedAtNanoseconds: string;
};

type CachedConsoleTabList = {
  metadata: ConsoleTabListFileMetadata;
  value: Record<string, unknown>;
};

const consoleTabListCache = new Map<string, CachedConsoleTabList>();

const getConsoleTabListFileMetadata = (
  filePath: string,
): ConsoleTabListFileMetadata | null => {
  try {
    const stats = fs.statSync(filePath, { bigint: true });
    return {
      inode: stats.ino.toString(),
      size: stats.size.toString(),
      modifiedAtNanoseconds: stats.mtimeNs.toString(),
    };
  } catch (error) {
    if (!isMissingFileError(error)) {
      console.error(`Failed to read ${filePath}`, error);
    }
    return null;
  }
};

const hasSameConsoleTabListFileMetadata = (
  left: ConsoleTabListFileMetadata,
  right: ConsoleTabListFileMetadata,
): boolean =>
  left.inode === right.inode &&
  left.size === right.size &&
  left.modifiedAtNanoseconds === right.modifiedAtNanoseconds;

let tmpFileSequence = 0;

const writeJsonAtomic = (filePath: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  tmpFileSequence += 1;
  const tmpPath = `${filePath}.tmp.${process.pid}.${threadId}.${tmpFileSequence}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data));
  fs.renameSync(tmpPath, filePath);
};

const readTabListJson = (filePath: string): Record<string, unknown> | null => {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
      return null;
    }
    return parsed;
  } catch (error) {
    if (!isMissingFileError(error))
      console.error(`Failed to read ${filePath}`, error);
    return null;
  }
};

export const readConsoleTabListJson = (
  filePath: string,
): Record<string, unknown> | null => {
  const metadata = getConsoleTabListFileMetadata(filePath);
  const cached = consoleTabListCache.get(filePath);
  if (
    metadata !== null &&
    cached !== undefined &&
    hasSameConsoleTabListFileMetadata(cached.metadata, metadata)
  ) {
    return structuredClone(cached.value);
  }
  if (metadata === null) {
    consoleTabListCache.delete(filePath);
    return null;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      (!Array.isArray(parsed.items) && !Array.isArray(parsed.stories))
    ) {
      throw new Error('Expected a console tab list');
    }
    consoleTabListCache.set(filePath, {
      metadata,
      value: structuredClone(parsed),
    });
    return structuredClone(parsed);
  } catch (error) {
    if (!isMissingFileError(error))
      console.error(`Failed to read ${filePath}`, error);
    consoleTabListCache.delete(filePath);
    return null;
  }
};

const isMissingFileError = (error: unknown): boolean =>
  isRecord(error) && error.code === 'ENOENT';

const issueUpdateWatermarksFileName = '.issue-update-watermarks.json';
const consoleWriteLockFileName = '.console-list-write.lock';
const consoleWriteLockStaleTimeoutMs = 30 * 1000;

const tryCreateConsoleWriteLock = (lockPath: string): boolean => {
  try {
    const fileDescriptor = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    );
    fs.closeSync(fileDescriptor);
    return true;
  } catch (error) {
    if (isRecord(error) && error.code === 'EEXIST') return false;
    throw error;
  }
};

const acquireConsoleWriteLockForPatch = (lockPath: string): boolean => {
  if (tryCreateConsoleWriteLock(lockPath)) return true;
  try {
    const stat = fs.statSync(lockPath);
    if (Date.now() - stat.mtimeMs < consoleWriteLockStaleTimeoutMs) {
      return false;
    }
    fs.unlinkSync(lockPath);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  return tryCreateConsoleWriteLock(lockPath);
};

const consoleListWriteRetryDelayMs = 5 * 1000;

const pendingConsoleWritesByStorageKey = new Map<string, Array<() => void>>();

const getConsoleWriteQueueKey = (
  consoleDataOutputDir: string,
  pjcode: string,
): string => JSON.stringify([consoleDataOutputDir, pjcode]);

const applyWhenConsoleWriteLockIsFree = (
  consoleDataOutputDir: string,
  pjcode: string,
  apply: () => void,
  onComplete: () => void = () => {},
  isDeferred = false,
): void => {
  const lockPath = path.join(
    consoleDataOutputDir,
    pjcode,
    consoleWriteLockFileName,
  );
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  if (!acquireConsoleWriteLockForPatch(lockPath)) {
    console.error(`Deferred a console list write for ${pjcode}: ${lockPath}`);
    setTimeout(() => {
      applyWhenConsoleWriteLockIsFree(
        consoleDataOutputDir,
        pjcode,
        apply,
        onComplete,
        true,
      );
    }, consoleListWriteRetryDelayMs).unref();
    return;
  }
  try {
    apply();
  } catch (error) {
    if (!isDeferred) throw error;
    console.error(
      `Failed to apply a deferred console list write for ${pjcode}: ${lockPath}`,
      error,
    );
  } finally {
    try {
      fs.unlinkSync(lockPath);
    } finally {
      onComplete();
    }
  }
};

const patchConsoleTabListValue = (
  existing: Record<string, unknown>,
  updatesByUrl: Map<string, IssueUpdate>,
): Record<string, unknown> | null => {
  let changed = false;
  const patch = (value: unknown): unknown => {
    if (!Array.isArray(value)) return value;
    return value.map((item: unknown) => {
      if (!isRecord(item) || typeof item.url !== 'string') return item;
      const update = updatesByUrl.get(item.url);
      const current =
        typeof item.updatedAt === 'string' ? new Date(item.updatedAt) : null;
      if (
        update === undefined ||
        (current !== null && current.getTime() >= update.updatedAt.getTime())
      ) {
        return item;
      }
      changed = true;
      return {
        ...item,
        updatedAt: update.updatedAt.toISOString(),
        commentCount: update.commentCount,
      };
    });
  };
  const items = patch(existing.items);
  const stories = Array.isArray(existing.stories)
    ? existing.stories.map((story: unknown) =>
        isRecord(story) ? { ...story, items: patch(story.items) } : story,
      )
    : existing.stories;
  return changed ? { ...existing, items, stories } : null;
};

const collectPatchedConsoleTabLists = (
  listFilePaths: string[],
  updatesByUrl: Map<string, IssueUpdate>,
): { filePath: string; patched: Record<string, unknown> }[] => {
  const patchedLists: { filePath: string; patched: Record<string, unknown> }[] =
    [];
  for (const filePath of listFilePaths) {
    const existing = readConsoleTabListJson(filePath);
    if (existing === null) continue;
    const patched = patchConsoleTabListValue(existing, updatesByUrl);
    if (patched !== null) patchedLists.push({ filePath, patched });
  }
  return patchedLists;
};

const readIssueUpdateWatermarks = (
  filePath: string,
): Record<string, string> | null => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (!isRecord(parsed)) throw new Error('Expected an object');
    const watermarks: Record<string, string> = {};
    for (const [repositoryNameWithOwner, value] of Object.entries(parsed)) {
      if (typeof value === 'string') {
        watermarks[repositoryNameWithOwner] = value;
      }
    }
    return watermarks;
  } catch (error) {
    if (!isMissingFileError(error)) {
      console.error(`Failed to read ${filePath}`, error);
    }
    return null;
  }
};

const clearProjectItemIdFromDoneJson = (
  doneFilePath: string,
  projectItemId: string,
): void => {
  let existingIds: string[] = [];
  try {
    const raw = fs.readFileSync(doneFilePath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) {
      const rawIds = parsed.projectItemIds;
      if (Array.isArray(rawIds)) {
        existingIds = rawIds.filter(
          (id): id is string => typeof id === 'string',
        );
      }
    }
  } catch (error) {
    if (!isMissingFileError(error)) {
      console.error(`Failed to read ${doneFilePath}`, error);
    }
  }
  writeJsonAtomic(doneFilePath, {
    projectItemIds: existingIds.filter((id) => id !== projectItemId),
  });
};

export const removeItemFromConsoleLists = (
  consoleDataOutputDir: string,
  pjcode: string,
  projectItemId: string,
): void => {
  for (const tabName of CONSOLE_LIST_TAB_NAMES) {
    const filePath = path.join(
      consoleDataOutputDir,
      pjcode,
      tabName,
      'list.json',
    );
    const existing = readTabListJson(filePath);
    if (existing === null) {
      continue;
    }
    const rawItems = existing.items;
    const items: unknown[] = Array.isArray(rawItems) ? rawItems : [];
    const withoutThisItem = items.filter(
      (i) => !(isRecord(i) && i.projectItemId === projectItemId),
    );
    if (withoutThisItem.length !== items.length) {
      writeJsonAtomic(filePath, { ...existing, items: withoutThisItem });
    }
  }
};

export class FileSystemConsoleTabsRepository implements ConsoleTabsRepository {
  constructor(
    private readonly consoleDataOutputDir: string,
    private readonly pjcode: string,
  ) {}

  private applyWhenConsoleWriteLockIsFree = (apply: () => void): void => {
    const queueKey = getConsoleWriteQueueKey(
      this.consoleDataOutputDir,
      this.pjcode,
    );
    const pending = pendingConsoleWritesByStorageKey.get(queueKey);
    if (pending !== undefined) {
      pending.push(apply);
      return;
    }

    const queue = [apply];
    pendingConsoleWritesByStorageKey.set(queueKey, queue);
    const applyNext = (isDeferred = false): void => {
      const next = queue[0];
      if (next === undefined) {
        pendingConsoleWritesByStorageKey.delete(queueKey);
        return;
      }
      applyWhenConsoleWriteLockIsFree(
        this.consoleDataOutputDir,
        this.pjcode,
        next,
        () => {
          queue.shift();
          applyNext(true);
        },
        isDeferred,
      );
    };
    applyNext();
  };

  listRepositoryNamesWithOwner = (): string[] => {
    const repositories = new Set<string>();
    for (const tabName of CONSOLE_LIST_TAB_NAMES) {
      const filePath = path.join(
        this.consoleDataOutputDir,
        this.pjcode,
        tabName,
        'list.json',
      );
      const existing = readConsoleTabListJson(filePath);
      if (existing === null) continue;
      const collect = (value: unknown): void => {
        if (!Array.isArray(value)) return;
        for (const item of value) {
          if (!isRecord(item)) continue;
          if (typeof item.repo === 'string') repositories.add(item.repo);
        }
      };
      collect(existing.items);
      if (Array.isArray(existing.stories)) {
        for (const story of existing.stories) {
          if (isRecord(story)) collect(story.items);
        }
      }
    }
    return [...repositories];
  };

  patchIssueUpdates = (updates: IssueUpdate[]): boolean => {
    const updatesByUrl = new Map(updates.map((update) => [update.url, update]));
    const listFilePaths = CONSOLE_LIST_TAB_NAMES.map((tabName) =>
      path.join(this.consoleDataOutputDir, this.pjcode, tabName, 'list.json'),
    );
    if (collectPatchedConsoleTabLists(listFilePaths, updatesByUrl).length === 0)
      return true;
    const lockPath = path.join(
      this.consoleDataOutputDir,
      this.pjcode,
      consoleWriteLockFileName,
    );
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    if (!acquireConsoleWriteLockForPatch(lockPath)) return false;
    try {
      for (const { filePath, patched } of collectPatchedConsoleTabLists(
        listFilePaths,
        updatesByUrl,
      )) {
        writeJsonAtomic(filePath, patched);
        consoleTabListCache.delete(filePath);
      }
      return true;
    } finally {
      fs.unlinkSync(lockPath);
    }
  };

  readIssueUpdateWatermark = (repositoryNameWithOwner: string): Date | null => {
    const filePath = path.join(
      this.consoleDataOutputDir,
      this.pjcode,
      issueUpdateWatermarksFileName,
    );
    const watermarks = readIssueUpdateWatermarks(filePath);
    if (watermarks === null) return null;
    const value = watermarks[repositoryNameWithOwner];
    if (value === undefined) return null;
    const watermark = new Date(value);
    return Number.isNaN(watermark.getTime()) ? null : watermark;
  };

  writeIssueUpdateWatermark = (
    repositoryNameWithOwner: string,
    watermark: Date,
  ): void => {
    this.writeIssueUpdateWatermarks(
      new Map([[repositoryNameWithOwner, watermark]]),
    );
  };

  writeIssueUpdateWatermarks = (
    watermarks: ReadonlyMap<string, Date>,
  ): void => {
    const filePath = path.join(
      this.consoleDataOutputDir,
      this.pjcode,
      issueUpdateWatermarksFileName,
    );
    const next: Record<string, string> = {
      ...(readIssueUpdateWatermarks(filePath) ?? {}),
    };
    let changed = false;
    for (const [repositoryNameWithOwner, watermark] of watermarks) {
      const stored = next[repositoryNameWithOwner];
      if (stored !== undefined && Date.parse(stored) >= watermark.getTime()) {
        continue;
      }
      next[repositoryNameWithOwner] = watermark.toISOString();
      changed = true;
    }
    if (!changed) return;
    writeJsonAtomic(filePath, next);
  };

  moveItemToQueuedTab(
    projectItemId: string,
    canonicalStatusName: string,
  ): void {
    this.applyWhenConsoleWriteLockIsFree(() => {
      let foundRawItem: Record<string, unknown> | null = null;

      for (const tabName of CONSOLE_LIST_TAB_NAMES) {
        if (tabName === 'queued') {
          continue;
        }
        const filePath = path.join(
          this.consoleDataOutputDir,
          this.pjcode,
          tabName,
          'list.json',
        );
        const existing = readTabListJson(filePath);
        if (existing === null) {
          continue;
        }

        const rawItems = existing.items;
        const items: unknown[] = Array.isArray(rawItems) ? rawItems : [];
        for (const item of items) {
          if (isRecord(item) && item.projectItemId === projectItemId) {
            foundRawItem = { ...item, status: canonicalStatusName };
            break;
          }
        }
        if (foundRawItem !== null) {
          break;
        }
      }

      if (foundRawItem === null) {
        return;
      }

      const queuedFilePath = path.join(
        this.consoleDataOutputDir,
        this.pjcode,
        'queued',
        'list.json',
      );
      const queuedExisting = readTabListJson(queuedFilePath);
      if (queuedExisting === null) {
        return;
      }

      const rawItems = queuedExisting.items;
      const queuedItems: unknown[] = Array.isArray(rawItems) ? rawItems : [];
      const withoutThisItem = queuedItems.filter(
        (i) => !(isRecord(i) && i.projectItemId === projectItemId),
      );
      const rawStoryOrder = queuedExisting.storyOrder;
      const storyOrder = Array.isArray(rawStoryOrder)
        ? rawStoryOrder.filter((s): s is string => typeof s === 'string')
        : [];
      const newItems = sortByStoryOrder(
        [...withoutThisItem, foundRawItem],
        storyOrder,
      );
      writeJsonAtomic(queuedFilePath, { ...queuedExisting, items: newItems });

      const doneFilePath = path.join(
        this.consoleDataOutputDir,
        this.pjcode,
        'queued',
        '.done.json',
      );
      clearProjectItemIdFromDoneJson(doneFilePath, projectItemId);
    });
  }

  patchIssueTabTransition(params: {
    projectItemId: string;
    item: ConsoleListItem;
    targetTabName: ConsoleTabName | null;
  }): void {
    const { projectItemId, item, targetTabName } = params;
    this.applyWhenConsoleWriteLockIsFree(() => {
      for (const tabName of CONSOLE_LIST_TAB_NAMES) {
        const filePath = path.join(
          this.consoleDataOutputDir,
          this.pjcode,
          tabName,
          'list.json',
        );
        const existing = readTabListJson(filePath);
        if (existing === null) {
          continue;
        }

        const rawItems = existing.items;
        const items: unknown[] = Array.isArray(rawItems) ? rawItems : [];
        const withoutThisItem = items.filter(
          (i) => !(isRecord(i) && i.projectItemId === projectItemId),
        );

        if (tabName === targetTabName) {
          const rawStoryOrder = existing.storyOrder;
          const storyOrder = Array.isArray(rawStoryOrder)
            ? rawStoryOrder.filter((s): s is string => typeof s === 'string')
            : [];
          const newItems = sortByStoryOrder(
            [...withoutThisItem, item],
            storyOrder,
          );
          writeJsonAtomic(filePath, { ...existing, items: newItems });
          const doneFilePath = path.join(
            this.consoleDataOutputDir,
            this.pjcode,
            tabName,
            '.done.json',
          );
          clearProjectItemIdFromDoneJson(doneFilePath, projectItemId);
        } else if (withoutThisItem.length !== items.length) {
          writeJsonAtomic(filePath, { ...existing, items: withoutThisItem });
        }
      }
    });
  }
}
