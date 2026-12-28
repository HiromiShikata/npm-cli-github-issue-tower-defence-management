import fs from 'fs';
import path from 'path';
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

const cloneJsonValue = <Value>(value: Value): Value =>
  structuredClone(value);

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

const writeJsonAtomic = (filePath: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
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
    return cloneJsonValue(cached.value);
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
      value: cloneJsonValue(parsed),
    });
    return cloneJsonValue(parsed);
  } catch (error) {
    if (!isMissingFileError(error))
      console.error(`Failed to read ${filePath}`, error);
    consoleTabListCache.delete(filePath);
    return null;
  }
};

const cacheConsoleTabListJson = (
  filePath: string,
  value: Record<string, unknown>,
): void => {
  const metadata = getConsoleTabListFileMetadata(filePath);
  if (metadata !== null) {
    consoleTabListCache.set(filePath, {
      metadata,
      value: cloneJsonValue(value),
    });
  }
};

const consoleTabListContainsUrl = (
  value: Record<string, unknown>,
  urls: Set<string>,
): boolean => {
  const containsUrl = (items: unknown): boolean =>
    Array.isArray(items) &&
    items.some(
      (item) => isRecord(item) && typeof item.url === 'string' && urls.has(item.url),
    );
  if (containsUrl(value.items)) return true;
  return (
    Array.isArray(value.stories) &&
    value.stories.some(
      (story) => isRecord(story) && containsUrl(story.items),
    )
  );
};

const isMissingFileError = (error: unknown): boolean =>
  isRecord(error) && error.code === 'ENOENT';

const issueUpdateWatermarksFileName = '.issue-update-watermarks.json';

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

  patchIssueUpdates = (updates: IssueUpdate[]): void => {
    const updatesByUrl = new Map(updates.map((update) => [update.url, update]));
    const updateUrls = new Set(updates.map((update) => update.url));
    for (const tabName of CONSOLE_LIST_TAB_NAMES) {
      const filePath = path.join(
        this.consoleDataOutputDir,
        this.pjcode,
        tabName,
        'list.json',
      );
      const existing = readConsoleTabListJson(filePath);
      if (existing === null) continue;
      if (
        updates.length === 0 ||
        !consoleTabListContainsUrl(existing, updateUrls)
      ) {
        continue;
      }
      let changed = false;
      const patch = (value: unknown): unknown => {
        if (!Array.isArray(value)) return value;
        return value.map((item: unknown) => {
          if (!isRecord(item) || typeof item.url !== 'string') return item;
          const update = updatesByUrl.get(item.url);
          const current =
            typeof item.updatedAt === 'string'
              ? new Date(item.updatedAt)
              : null;
          if (
            update === undefined ||
            (current !== null &&
              current.getTime() >= update.updatedAt.getTime())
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
      if (changed) {
        const patched = { ...existing, items, stories };
        writeJsonAtomic(filePath, patched);
        cacheConsoleTabListJson(filePath, patched);
      }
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
    const filePath = path.join(
      this.consoleDataOutputDir,
      this.pjcode,
      issueUpdateWatermarksFileName,
    );
    const existing = readIssueUpdateWatermarks(filePath) ?? {};
    writeJsonAtomic(filePath, {
      ...existing,
      [repositoryNameWithOwner]: watermark.toISOString(),
    });
  };

  moveItemToQueuedTab(
    projectItemId: string,
    canonicalStatusName: string,
  ): void {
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
  }

  patchIssueTabTransition(params: {
    projectItemId: string;
    item: ConsoleListItem;
    targetTabName: ConsoleTabName | null;
  }): void {
    const { projectItemId, item, targetTabName } = params;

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
  }
}
