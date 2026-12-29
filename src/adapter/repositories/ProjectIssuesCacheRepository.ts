import path from 'node:path';
import { Issue } from '../../domain/entities/Issue';
import { FieldOption, Project } from '../../domain/entities/Project';
import { isStoryUnset } from '../../domain/usecases/storyGate/storyValueClassify';
import {
  LocalStorageCacheRepository,
  ProjectCacheLockBusyError,
} from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';

export type StoryOptionEntry = {
  name: string;
  description: string;
};

export type CachedProjectIssues = {
  lastFetchedAt: string;
  lastFullFetchAt: string;
  project: Project;
  issues: Issue[];
  storyIssueUrlByOptionName: Record<string, string>;
  storyOptions: StoryOptionEntry[];
  itemUpdatedAtByItemId: Record<string, string>;
};

export type ProjectIssuesCacheSession = {
  readRaw(): Promise<object | null>;
  readRawWithStoredItemIds(): Promise<{
    raw: object | null;
    storedItemIds: ReadonlySet<string>;
    pendingFileNames: ReadonlySet<string>;
  }>;
  lastReadChangesStoredItem(): boolean;
  read(): Promise<CachedProjectIssues | null>;
  write(cached: CachedProjectIssues): Promise<void>;
  writeRaw(raw: object): Promise<void>;
  reapplyChangesMadeSince(
    cached: CachedProjectIssues,
    pendingFileNamesBeforeFetch: ReadonlySet<string>,
  ): CachedProjectIssues;
  discardPending(): Promise<void>;
};

export type ProjectIssuesCacheDependencies = Pick<
  LocalStorageCacheRepository,
  | 'getSingle'
  | 'setSingle'
  | 'withLock'
  | 'appendPendingPatch'
  | 'listPendingPatches'
  | 'removePendingPatches'
>;

export const isProject = (value: unknown): value is Project => {
  if (typeof value !== 'object' || value === null) return false;
  if (!('id' in value) || typeof value.id !== 'string') return false;
  if (!('url' in value) || typeof value.url !== 'string') return false;
  if (!('databaseId' in value) || typeof value.databaseId !== 'number')
    return false;
  if (!('name' in value) || typeof value.name !== 'string') return false;
  if (
    !('status' in value) ||
    typeof value.status !== 'object' ||
    value.status === null
  )
    return false;
  return true;
};

export const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

export const isStringRecord = (
  value: unknown,
): value is Record<string, string> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((v) => typeof v === 'string');

export const deserializeStoryIssueUrlByOptionName = (
  raw: object,
): Record<string, string> => {
  const rawMap =
    'storyIssueUrlByOptionName' in raw ? raw.storyIssueUrlByOptionName : null;
  return isStringRecord(rawMap) ? rawMap : {};
};

export const deserializeItemUpdatedAtByItemId = (
  raw: object,
): Record<string, string> => {
  const rawMap =
    'itemUpdatedAtByItemId' in raw ? raw.itemUpdatedAtByItemId : null;
  return isStringRecord(rawMap) ? rawMap : {};
};

const isStoryOptionsArray = (value: unknown): value is StoryOptionEntry[] =>
  Array.isArray(value) &&
  value.every(
    (item: unknown) =>
      typeof item === 'object' &&
      item !== null &&
      'name' in item &&
      typeof item.name === 'string' &&
      'description' in item &&
      typeof item.description === 'string',
  );

export const deserializeStoryOptions = (raw: object): StoryOptionEntry[] => {
  const rawArray = 'storyOptions' in raw ? raw.storyOptions : null;
  return isStoryOptionsArray(rawArray) ? rawArray : [];
};

export const isIssueArray = (value: unknown): value is Issue[] =>
  Array.isArray(value) &&
  value.every(
    (item: unknown) =>
      typeof item === 'object' &&
      item !== null &&
      'nameWithOwner' in item &&
      typeof item.nameWithOwner === 'string' &&
      'number' in item &&
      typeof item.number === 'number' &&
      'title' in item &&
      typeof item.title === 'string' &&
      'url' in item &&
      typeof item.url === 'string',
  );

export const buildStoryIssueUrlByOptionName = (
  issues: Issue[],
  storyOptions: readonly FieldOption[],
): Record<string, string> => {
  const map: Record<string, string> = {};
  const storyIssues = issues.filter((issue) =>
    issue.labels.some((l) => l.toLowerCase() === 'story'),
  );
  const titleMatchedOptionNames = new Set<string>();
  for (const issue of storyIssues) {
    const matchedOption = storyOptions.find((o) => o.name === issue.title);
    if (matchedOption !== undefined) {
      map[matchedOption.name] = issue.url;
      titleMatchedOptionNames.add(matchedOption.name);
    }
  }
  for (const issue of storyIssues) {
    if (
      issue.story !== null &&
      !isStoryUnset(issue.story) &&
      !titleMatchedOptionNames.has(issue.story)
    ) {
      map[issue.story] = issue.url;
    }
  }
  return map;
};

export type CachedIssueDateFields = Pick<
  Issue,
  | 'nextActionDate'
  | 'completionDate50PercentConfidence'
  | 'createdAt'
  | 'updatedAt'
  | 'lastCommentUpdatedAt'
  | 'statusEnteredAt'
>;

const readValidDate = (value: unknown): Date | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const restoreIssueDateFields = (
  issue: object,
): CachedIssueDateFields => ({
  nextActionDate:
    'nextActionDate' in issue ? readValidDate(issue.nextActionDate) : null,
  completionDate50PercentConfidence:
    'completionDate50PercentConfidence' in issue
      ? readValidDate(issue.completionDate50PercentConfidence)
      : null,
  createdAt:
    ('createdAt' in issue ? readValidDate(issue.createdAt) : null) ??
    new Date(),
  updatedAt:
    ('updatedAt' in issue ? readValidDate(issue.updatedAt) : null) ?? undefined,
  lastCommentUpdatedAt:
    'lastCommentUpdatedAt' in issue
      ? readValidDate(issue.lastCommentUpdatedAt)
      : undefined,
  statusEnteredAt:
    'statusEnteredAt' in issue
      ? readValidDate(issue.statusEnteredAt)
      : undefined,
});

type PendingPatchEntry = NonNullable<
  Awaited<ReturnType<LocalStorageCacheRepository['listPendingPatches']>>
>[number];

const MAX_PENDING_PATCH_READ_ATTEMPTS = 3;

const pendingPatchFileNamesTakenIn = (raw: unknown): ReadonlySet<string> => {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !('takenInPendingFileNames' in raw) ||
    !Array.isArray(raw.takenInPendingFileNames)
  ) {
    return new Set();
  }
  return new Set(
    raw.takenInPendingFileNames.filter(
      (fileName): fileName is string => typeof fileName === 'string',
    ),
  );
};

const pendingPatchesNotTakenIn = (
  raw: unknown,
  pendingPatches: readonly PendingPatchEntry[],
): PendingPatchEntry[] => {
  const takenInFileNames = pendingPatchFileNamesTakenIn(raw);
  return pendingPatches.filter(
    ({ fileName }) => !takenInFileNames.has(fileName),
  );
};

const foldPendingPatches = (
  raw: unknown,
  pending: readonly PendingPatchEntry[],
): object | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const rawIssues: unknown = 'issues' in raw ? raw.issues : null;
  const rawWithoutTakenInPendingFileNames = Object.fromEntries(
    Object.entries(raw).filter(([key]) => key !== 'takenInPendingFileNames'),
  );
  if (!isUnknownArray(rawIssues)) return rawWithoutTakenInPendingFileNames;
  const issues: unknown[] = [...rawIssues];
  let storyFieldPatched = false;
  for (const { payload } of pending) {
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('kind' in payload) ||
      !('itemId' in payload) ||
      typeof payload.itemId !== 'string'
    )
      continue;
    if (payload.kind === 'removeIssue') {
      for (let index = issues.length - 1; index >= 0; index -= 1) {
        const issue = issues[index];
        if (
          typeof issue === 'object' &&
          issue !== null &&
          'itemId' in issue &&
          issue.itemId === payload.itemId
        )
          issues.splice(index, 1);
      }
    } else if (
      payload.kind === 'replaceIssue' &&
      'issue' in payload &&
      typeof payload.issue === 'object' &&
      payload.issue !== null
    ) {
      const issueIndex = issues.findIndex(
        (candidate) =>
          typeof candidate === 'object' &&
          candidate !== null &&
          'itemId' in candidate &&
          candidate.itemId === payload.itemId,
      );
      if (issueIndex >= 0) {
        const existingIssue = issues[issueIndex];
        if (typeof existingIssue === 'object' && existingIssue !== null)
          issues[issueIndex] = { ...existingIssue, ...payload.issue };
      } else {
        issues.push(payload.issue);
      }
    } else if (
      payload.kind === 'issueFields' &&
      'patch' in payload &&
      typeof payload.patch === 'object' &&
      payload.patch !== null
    ) {
      const issue = issues.find(
        (candidate) =>
          typeof candidate === 'object' &&
          candidate !== null &&
          'itemId' in candidate &&
          candidate.itemId === payload.itemId,
      );
      if (issue && typeof issue === 'object')
        Object.assign(issue, payload.patch);
      if ('story' in payload.patch) storyFieldPatched = true;
    }
  }
  const rawProject: unknown = 'project' in raw ? raw.project : null;
  if (pending.length === 0 || !isIssueArray(issues) || !isProject(rawProject))
    return { ...rawWithoutTakenInPendingFileNames, issues };
  return {
    ...rawWithoutTakenInPendingFileNames,
    issues,
    storyIssueUrlByOptionName: buildStoryIssueUrlByOptionName(
      issues,
      rawProject.story?.stories ?? [],
    ),
    ...(storyFieldPatched
      ? {
          storyOptions:
            rawProject.story?.stories.map((option) => ({
              name: option.name,
              description: option.description ?? '',
            })) ?? [],
        }
      : {}),
  };
};

const isObjectWithIssues = (
  value: unknown,
): value is { issues: unknown } & object =>
  typeof value === 'object' && value !== null && 'issues' in value;

type PendingReadRequest = 'list' | 'body';
type PendingReadInbox = {
  listing: PendingPatchEntry[];
  body: unknown;
};
type PendingReadResult = {
  body: unknown;
  pendingPatches: PendingPatchEntry[];
  patchesToFold: PendingPatchEntry[];
  pendingFileNames: ReadonlySet<string>;
};

const pendingReadSequence = function* (
  inbox: PendingReadInbox,
): Generator<PendingReadRequest, PendingReadResult, void> {
  let previousCandidates: PendingPatchEntry[];
  for (let attempt = 0; attempt < MAX_PENDING_PATCH_READ_ATTEMPTS; attempt++) {
    yield 'list';
    const firstListing = inbox.listing;

    yield 'body';
    const body = inbox.body;
    const candidates = pendingPatchesNotTakenIn(body, firstListing);
    previousCandidates = candidates;
    if (candidates.length === 0) {
      return {
        body,
        pendingPatches: firstListing,
        patchesToFold: [],
        pendingFileNames: new Set(firstListing.map(({ fileName }) => fileName)),
      };
    }
    yield 'list';
    const secondListing = inbox.listing;
    if (attempt === MAX_PENDING_PATCH_READ_ATTEMPTS - 1) {
      yield 'body';
      const finalBody = inbox.body;
      const pendingPatches = pendingPatchesNotTakenIn(finalBody, secondListing);
      return {
        body: finalBody,
        pendingPatches: secondListing,
        patchesToFold: pendingPatches,
        pendingFileNames: new Set(
          secondListing.map(({ fileName }) => fileName),
        ),
      };
    }
    const secondListingFileNames = new Set(
      secondListing.map(({ fileName }) => fileName),
    );
    if (
      previousCandidates.every(({ fileName }) =>
        secondListingFileNames.has(fileName),
      )
    ) {
      return {
        body,
        pendingPatches: firstListing,
        patchesToFold: pendingPatchesNotTakenIn(body, firstListing),
        pendingFileNames: new Set(firstListing.map(({ fileName }) => fileName)),
      };
    }
  }
  return {
    body: inbox.body,
    pendingPatches: inbox.listing,
    patchesToFold: pendingPatchesNotTakenIn(inbox.body, inbox.listing),
    pendingFileNames: new Set(inbox.listing.map(({ fileName }) => fileName)),
  };
};

const readPendingPatches = async (
  readPending: () => Promise<PendingPatchEntry[] | null>,
  readBody: () => Promise<unknown>,
): Promise<PendingReadResult> => {
  const inbox: PendingReadInbox = { listing: [], body: null };
  const sequence = pendingReadSequence(inbox);
  let step = sequence.next();
  while (!step.done) {
    if (step.value === 'list') inbox.listing = (await readPending()) ?? [];
    else inbox.body = await readBody();
    step = sequence.next();
  }
  return step.value;
};

const readPendingPatchesSynchronously = (
  readPending: () => PendingPatchEntry[] | null,
  readBody: () => unknown,
): PendingReadResult => {
  const inbox: PendingReadInbox = { listing: [], body: null };
  const sequence = pendingReadSequence(inbox);
  let step = sequence.next();
  while (!step.done) {
    if (step.value === 'list') inbox.listing = readPending() ?? [];
    else inbox.body = readBody();
    step = sequence.next();
  }
  return step.value;
};

export const storedIssueItemIds = (raw: unknown): ReadonlySet<string> => {
  if (typeof raw !== 'object' || raw === null || !('issues' in raw))
    return new Set();
  if (!isUnknownArray(raw.issues)) return new Set();
  return new Set(
    raw.issues.flatMap((issue) =>
      typeof issue === 'object' &&
      issue !== null &&
      'itemId' in issue &&
      typeof issue.itemId === 'string'
        ? [issue.itemId]
        : [],
    ),
  );
};

const issueWithDecodedNextActionDate = (issue: Issue): Issue => {
  const nextActionDate: unknown = issue.nextActionDate;
  return typeof nextActionDate === 'string'
    ? { ...issue, nextActionDate: readValidDate(nextActionDate) }
    : issue;
};

const cachedIssueDateKeys: readonly (keyof CachedIssueDateFields)[] = [
  'nextActionDate',
  'completionDate50PercentConfidence',
  'createdAt',
  'updatedAt',
  'lastCommentUpdatedAt',
  'statusEnteredAt',
];

const restoredCachedDateFields = (
  issue: Issue,
): Partial<CachedIssueDateFields> => {
  const restored: Partial<CachedIssueDateFields> = {};
  for (const key of cachedIssueDateKeys) {
    const value: unknown = issue[key];
    if (typeof value === 'string') {
      Object.assign(restored, { [key]: readValidDate(value) });
    }
  }
  return restored;
};

const pendingPatchItemId = (payload: unknown): string | null =>
  typeof payload === 'object' &&
  payload !== null &&
  'itemId' in payload &&
  typeof payload.itemId === 'string'
    ? payload.itemId
    : null;

const isReplaceIssuePayload = (payload: unknown): boolean =>
  typeof payload === 'object' &&
  payload !== null &&
  'kind' in payload &&
  payload.kind === 'replaceIssue';

const pendingChangesChangeIssues = (
  rawIssues: unknown,
  pending: readonly PendingPatchEntry[],
): boolean => {
  if (!isUnknownArray(rawIssues)) return false;
  for (const { payload } of pending) {
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('kind' in payload) ||
      !('itemId' in payload) ||
      typeof payload.itemId !== 'string'
    )
      continue;
    const issue = rawIssues.find(
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        'itemId' in candidate &&
        candidate.itemId === payload.itemId,
    );
    if (payload.kind === 'removeIssue') {
      if (issue !== undefined) return true;
      continue;
    }
    if (
      payload.kind === 'issueFields' &&
      issue !== undefined &&
      typeof issue === 'object' &&
      issue !== null &&
      'patch' in payload &&
      typeof payload.patch === 'object' &&
      payload.patch !== null &&
      Object.entries(payload.patch).some(
        ([fieldName, fieldValue]) =>
          JSON.stringify(
            Object.entries(issue).find(([name]) => name === fieldName)?.[1],
          ) !== JSON.stringify(fieldValue),
      )
    )
      return true;
  }
  return false;
};

export class ProjectIssuesCacheRepository {
  constructor(
    private readonly localStorageCacheRepository: ProjectIssuesCacheDependencies,
  ) {}

  cacheKey = (projectId: Project['id']): string => `allIssues-${projectId}`;

  private createSession = (
    projectId: Project['id'],
    appendedPatch?: PendingPatchEntry,
  ): ProjectIssuesCacheSession => {
    const key = this.cacheKey(projectId);
    const pendingFileNames = new Set<string>();
    let pendingPatches: readonly PendingPatchEntry[] = [];
    let lastReadPendingChangesStoredItem = false;
    const readRawWithStoredItemIds = async (): Promise<{
      raw: object | null;
      storedItemIds: ReadonlySet<string>;
      pendingFileNames: ReadonlySet<string>;
    }> => {
      const settled = await readPendingPatches(
        () => this.localStorageCacheRepository.listPendingPatches(key),
        () => this.localStorageCacheRepository.getSingle(key),
      );
      pendingPatches =
        appendedPatch !== undefined &&
        !settled.pendingPatches.some(
          ({ fileName }) => fileName === appendedPatch.fileName,
        )
          ? [...settled.pendingPatches, appendedPatch]
          : settled.pendingPatches;
      const allPendingFileNames = new Set(
        pendingPatches.map(({ fileName }) => fileName),
      );
      const pendingChangesToFold = pendingPatchesNotTakenIn(
        settled.body,
        pendingPatches,
      );
      for (const fileName of allPendingFileNames)
        pendingFileNames.add(fileName);
      const storedItemIds = storedIssueItemIds(settled.body);
      lastReadPendingChangesStoredItem = pendingChangesToFold.some(
        ({ payload }) => {
          const itemId = pendingPatchItemId(payload);
          return (
            itemId !== null &&
            (storedItemIds.has(itemId) || isReplaceIssuePayload(payload))
          );
        },
      );
      return {
        raw: foldPendingPatches(settled.body, pendingChangesToFold),
        storedItemIds,
        pendingFileNames: allPendingFileNames,
      };
    };
    const readRaw = async (): Promise<object | null> =>
      (await readRawWithStoredItemIds()).raw;
    const read = async (): Promise<CachedProjectIssues | null> => {
      const raw = await readRaw();
      if (typeof raw !== 'object' || raw === null) {
        return null;
      }
      if (
        !('lastFetchedAt' in raw) ||
        typeof raw.lastFetchedAt !== 'string' ||
        !('lastFullFetchAt' in raw) ||
        typeof raw.lastFullFetchAt !== 'string' ||
        !('project' in raw) ||
        !('issues' in raw)
      ) {
        return null;
      }
      if (!isProject(raw.project) || !isIssueArray(raw.issues)) {
        return null;
      }
      return {
        lastFetchedAt: raw.lastFetchedAt,
        lastFullFetchAt: raw.lastFullFetchAt,
        project: raw.project,
        issues: raw.issues.map((issue) => ({
          ...issue,
          ...restoredCachedDateFields(issue),
        })),
        storyIssueUrlByOptionName: deserializeStoryIssueUrlByOptionName(raw),
        storyOptions: deserializeStoryOptions(raw),
        itemUpdatedAtByItemId: deserializeItemUpdatedAtByItemId(raw),
      };
    };
    const writeRaw = async (raw: object): Promise<void> => {
      const rawWithoutTakenInPendingFileNames = Object.fromEntries(
        Object.entries(raw).filter(
          ([propertyName]) => propertyName !== 'takenInPendingFileNames',
        ),
      );
      const pendingChangesChangeBody = pendingChangesChangeIssues(
        'issues' in rawWithoutTakenInPendingFileNames
          ? rawWithoutTakenInPendingFileNames.issues
          : null,
        pendingPatches,
      );
      const body =
        pendingFileNames.size === 0 || !pendingChangesChangeBody
          ? rawWithoutTakenInPendingFileNames
          : {
              ...rawWithoutTakenInPendingFileNames,
              takenInPendingFileNames: [...pendingFileNames],
            };
      await this.localStorageCacheRepository.setSingle(key, body);
      await this.localStorageCacheRepository.removePendingPatches(key, [
        ...pendingFileNames,
      ]);
      pendingFileNames.clear();
    };
    const write = (cached: CachedProjectIssues): Promise<void> =>
      writeRaw(cached);
    const reapplyChangesMadeSince = (
      cached: CachedProjectIssues,
      pendingFileNamesBeforeFetch: ReadonlySet<string>,
    ): CachedProjectIssues => {
      const pendingChangesMadeSinceFetchStarted = pendingPatches.filter(
        ({ fileName }) => !pendingFileNamesBeforeFetch.has(fileName),
      );
      const raw = foldPendingPatches(
        { ...cached, issues: cached.issues },
        pendingChangesMadeSinceFetchStarted,
      );
      if (
        typeof raw !== 'object' ||
        raw === null ||
        !('issues' in raw) ||
        !isIssueArray(raw.issues)
      ) {
        return cached;
      }
      const issues = raw.issues.map(issueWithDecodedNextActionDate);
      return {
        ...cached,
        issues,
        storyIssueUrlByOptionName: buildStoryIssueUrlByOptionName(
          issues,
          cached.project.story?.stories ?? [],
        ),
        ...(pendingChangesMadeSinceFetchStarted.some(
          ({ payload }) =>
            typeof payload === 'object' &&
            payload !== null &&
            'patch' in payload &&
            typeof payload.patch === 'object' &&
            payload.patch !== null &&
            'story' in payload.patch,
        )
          ? {
              storyOptions:
                cached.project.story?.stories.map((option) => ({
                  name: option.name,
                  description: option.description ?? '',
                })) ?? [],
            }
          : {}),
      };
    };
    const discardPending = async (): Promise<void> => {
      await this.localStorageCacheRepository.removePendingPatches(key, [
        ...pendingFileNames,
      ]);
      pendingFileNames.clear();
    };
    const lastReadChangesStoredItem = (): boolean =>
      lastReadPendingChangesStoredItem;
    return {
      readRaw,
      readRawWithStoredItemIds,
      lastReadChangesStoredItem,
      read,
      write,
      writeRaw,
      reapplyChangesMadeSince,
      discardPending,
    };
  };

  withLock = <T>(
    projectId: Project['id'],
    fn: (session: ProjectIssuesCacheSession) => Promise<T>,
  ): Promise<T> =>
    this.localStorageCacheRepository.withLock(this.cacheKey(projectId), () =>
      fn(this.createSession(projectId)),
    );

  withoutLock = <T>(
    projectId: Project['id'],
    fn: (session: ProjectIssuesCacheSession) => Promise<T>,
  ): Promise<T> => fn(this.createSession(projectId));

  read = async (
    projectId: Project['id'],
  ): Promise<CachedProjectIssues | null> =>
    this.withoutLock(projectId, (session) => session.read());

  readRaw = async (projectId: Project['id']): Promise<object | null> =>
    this.withoutLock(projectId, (session) => session.readRaw());

  readProject = async (projectId: Project['id']): Promise<Project | null> => {
    const raw = await this.readRaw(projectId);
    if (typeof raw !== 'object' || raw === null || !('project' in raw)) {
      return null;
    }
    if (!isProject(raw.project)) {
      return null;
    }
    return raw.project;
  };

  private foldPending = async (
    session: ProjectIssuesCacheSession,
  ): Promise<void> => {
    const cached = await session.read();
    if (cached === null || !session.lastReadChangesStoredItem()) {
      await session.discardPending();
      return;
    }
    await session.write({
      ...cached,
      issues: cached.issues.map(issueWithDecodedNextActionDate),
    });
  };

  patchIssueFields = async (
    projectId: Project['id'],
    itemId: Issue['itemId'],
    patch: Partial<
      Pick<
        Issue,
        | 'status'
        | 'story'
        | 'dependedIssueUrls'
        | 'nextActionDate'
        | 'nextActionHour'
        | 'agent'
        | 'agentOptionId'
      >
    >,
  ): Promise<void> => {
    const serializedPatch = Object.fromEntries(
      Object.entries(patch).map(([name, value]) => [
        name,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
    await this.recordChange(projectId, {
      kind: 'issueFields',
      itemId,
      patch: serializedPatch,
    });
  };

  removeIssueByItemId = async (
    projectId: Project['id'],
    itemId: Issue['itemId'],
  ): Promise<void> => {
    await this.recordChange(projectId, { kind: 'removeIssue', itemId });
  };

  replaceIssue = async (
    projectId: Project['id'],
    issue: Issue,
  ): Promise<void> => {
    const serializedIssue = Object.fromEntries(
      Object.entries(issue).map(([name, value]) => [
        name,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
    await this.recordChange(projectId, {
      kind: 'replaceIssue',
      itemId: issue.itemId,
      issue: serializedIssue,
    });
  };

  private recordChange = async (
    projectId: Project['id'],
    payload: object,
  ): Promise<void> => {
    const key = this.cacheKey(projectId);
    try {
      await this.localStorageCacheRepository.withLock(
        key,
        async () => {
          const fileName =
            await this.localStorageCacheRepository.appendPendingPatch(
              key,
              payload,
            );
          await this.foldPending(
            this.createSession(projectId, { fileName, payload }),
          );
        },
        undefined,
        undefined,
        0,
      );
    } catch (error) {
      if (!(error instanceof ProjectCacheLockBusyError)) throw error;
      await this.localStorageCacheRepository.appendPendingPatch(key, payload);
    }
  };

  updateFieldOptions = async (
    projectId: Project['id'],
    fieldId: string,
    options: FieldOption[],
  ): Promise<void> =>
    this.withLock(projectId, async (session) => {
      const raw = await session.readRaw();
      if (typeof raw !== 'object' || raw === null || !('project' in raw)) {
        return;
      }
      if (!isProject(raw.project)) {
        return;
      }
      const project = this.projectWithFieldOptions(
        raw.project,
        fieldId,
        options,
      );
      if (project === null) {
        return;
      }
      const storyOptions =
        project.story !== null && project.story.fieldId === fieldId
          ? project.story.stories.map((s) => ({
              name: s.name,
              description: s.description ?? '',
            }))
          : deserializeStoryOptions(raw);
      await session.writeRaw({
        ...raw,
        project,
        storyOptions,
      });
    });

  private projectWithFieldOptions = (
    project: Project,
    fieldId: string,
    options: FieldOption[],
  ): Project | null => {
    if (project.story !== null && project.story.fieldId === fieldId) {
      return { ...project, story: { ...project.story, stories: options } };
    }
    if (project.status.fieldId === fieldId) {
      return { ...project, status: { ...project.status, statuses: options } };
    }
    return null;
  };
}

export const readProjectCacheWithPendingPatches = (
  cacheDirectoryPath: string,
  readBody: () => unknown,
): unknown => {
  const cache = new LocalStorageCacheRepository(
    new LocalStorageRepository(),
    path.dirname(cacheDirectoryPath),
  );
  const settled = readPendingPatchesSynchronously(
    () => cache.listPendingPatchesSync(path.basename(cacheDirectoryPath)),
    readBody,
  );
  if (!isObjectWithIssues(settled.body)) return settled.body;
  return foldPendingPatches(settled.body, settled.pendingPatches);
};
