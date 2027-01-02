import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  FoldOutcome,
  FullBoardWriteResult,
  runFullBoardWrite,
  resolveFoldWorkerPath,
  runFoldWithStorage,
  runProjectCacheFold,
  shouldRunFoldInProcess,
} from './projectIssuesCacheFoldWorker';
import { Issue } from '../../domain/entities/Issue';
import { FieldOption, Project } from '../../domain/entities/Project';
import { findStoryIssueForOption } from '../../domain/entities/StoryObjectMap';
import {
  LocalStorageCacheRepository,
  ProjectCacheLockBusyError,
} from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { convertCachedProjectIssuesToStoredValue } from './projectIssuesCacheStoredValue';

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
  readPendingFileNames(): Promise<ReadonlySet<string>>;
  lastReadChangesStoredItem(): boolean;
  read(): Promise<CachedProjectIssues | null>;
  write(cached: CachedProjectIssues): Promise<string[] | undefined>;
  writeRaw(raw: object): Promise<string[] | undefined>;
  changesMadeSinceFetchStarted(
    pendingFileNamesBeforeFetch: ReadonlySet<string>,
  ): PendingPatchEntry[];
  reapplyChangesMadeSince(
    cached: CachedProjectIssues,
    pendingFileNamesBeforeFetch: ReadonlySet<string>,
  ): CachedProjectIssues;
  discardPending(): Promise<void>;
};

export type ProjectIssuesCacheDependencies = Pick<
  LocalStorageCacheRepository,
  | 'getSingle'
  | 'getSingleFingerprint'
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
  const openStoryIssues = issues.filter(
    (issue) =>
      !issue.isClosed &&
      issue.labels.some((label) => label.toLowerCase() === 'story'),
  );
  const allOptionNames = storyOptions.map((option) => option.name);
  for (const option of storyOptions) {
    const storyIssue = findStoryIssueForOption({
      optionName: option.name,
      allOptionNames,
      candidateIssues: openStoryIssues,
    });
    if (storyIssue) {
      map[option.name] = storyIssue.url;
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
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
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

export type PendingPatchEntry = NonNullable<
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

type SyncFetchedPayload = {
  kind: 'syncFetched';
  issues: Array<Record<string, unknown>>;
  project: unknown;
  lastFetchedAt: string | null;
  itemUpdatedAtByItemId: Record<string, string>;
};

type SyncedFields = {
  project?: unknown;
  lastFetchedAt?: string;
  itemUpdatedAtByItemId?: Record<string, string>;
};

const isSyncFetchedPayload = (
  payload: unknown,
): payload is SyncFetchedPayload =>
  typeof payload === 'object' &&
  payload !== null &&
  'kind' in payload &&
  payload.kind === 'syncFetched' &&
  'issues' in payload &&
  Array.isArray(payload.issues);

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
  // Shallow copy: only the array is new. Issue objects are shared with the
  // input and are replaced, never mutated, when a change touches them.
  const issues: unknown[] = [...rawIssues];
  let storyFieldPatched = false;
  const syncedFields: SyncedFields = {};
  for (const { payload } of pending) {
    if (isSyncFetchedPayload(payload)) {
      for (const syncedIssue of payload.issues) {
        const issueIndex = issues.findIndex(
          (candidate) =>
            typeof candidate === 'object' &&
            candidate !== null &&
            'itemId' in candidate &&
            candidate.itemId === syncedIssue.itemId,
        );
        if (issueIndex >= 0) {
          const existingIssue = issues[issueIndex];
          if (typeof existingIssue === 'object' && existingIssue !== null)
            issues[issueIndex] = { ...existingIssue, ...syncedIssue };
        } else {
          issues.push(syncedIssue);
        }
      }
      if (payload.project !== null) syncedFields.project = payload.project;
      if (payload.lastFetchedAt !== null)
        syncedFields.lastFetchedAt = payload.lastFetchedAt;
      syncedFields.itemUpdatedAtByItemId = {
        ...syncedFields.itemUpdatedAtByItemId,
        ...payload.itemUpdatedAtByItemId,
      };
      if (payload.project !== null) storyFieldPatched = true;
      continue;
    }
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
      const issueIndex = issues.findIndex(
        (candidate) =>
          typeof candidate === 'object' &&
          candidate !== null &&
          'itemId' in candidate &&
          candidate.itemId === payload.itemId,
      );
      const issue = issues[issueIndex];
      if (issueIndex >= 0 && typeof issue === 'object' && issue !== null)
        issues[issueIndex] = { ...issue, ...payload.patch };
      if ('story' in payload.patch) storyFieldPatched = true;
    }
  }
  const withSyncedFields = {
    ...rawWithoutTakenInPendingFileNames,
    ...(syncedFields.project !== undefined
      ? { project: syncedFields.project }
      : {}),
    ...(syncedFields.lastFetchedAt !== undefined
      ? { lastFetchedAt: syncedFields.lastFetchedAt }
      : {}),
    ...(syncedFields.itemUpdatedAtByItemId !== undefined
      ? {
          itemUpdatedAtByItemId: {
            ...deserializeItemUpdatedAtByItemId(raw),
            ...syncedFields.itemUpdatedAtByItemId,
          },
        }
      : {}),
  };
  const rawProject: unknown =
    'project' in withSyncedFields ? withSyncedFields.project : null;
  if (pending.length === 0 || !isIssueArray(issues) || !isProject(rawProject))
    return { ...withSyncedFields, issues };
  return {
    ...withSyncedFields,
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
  holdsLock: boolean,
): Generator<PendingReadRequest, PendingReadResult, void> {
  for (let attempt = 0; attempt < MAX_PENDING_PATCH_READ_ATTEMPTS; attempt++) {
    yield 'list';
    const firstListing = inbox.listing;

    yield 'body';
    const body = inbox.body;
    const candidates = pendingPatchesNotTakenIn(body, firstListing);
    if (holdsLock) {
      return {
        body,
        pendingPatches: firstListing,
        patchesToFold: candidates,
        pendingFileNames: new Set(firstListing.map(({ fileName }) => fileName)),
      };
    }
    yield 'list';
    const secondListing = inbox.listing;
    const secondListingFileNames = new Set(
      secondListing.map(({ fileName }) => fileName),
    );
    if (
      candidates.every(({ fileName }) => secondListingFileNames.has(fileName))
    ) {
      const patchesToFold = pendingPatchesNotTakenIn(body, secondListing);
      return {
        body,
        pendingPatches: secondListing,
        patchesToFold,
        pendingFileNames: new Set(
          secondListing.map(({ fileName }) => fileName),
        ),
      };
    }
  }

  yield 'body';
  const finalBody = inbox.body;
  const pendingPatches = pendingPatchesNotTakenIn(finalBody, inbox.listing);
  return {
    body: finalBody,
    pendingPatches: inbox.listing,
    patchesToFold: pendingPatches,
    pendingFileNames: new Set(inbox.listing.map(({ fileName }) => fileName)),
  };
};

const readPendingPatches = async (
  readPending: () => Promise<PendingPatchEntry[] | null>,
  readBody: () => Promise<unknown>,
  holdsLock: boolean,
): Promise<PendingReadResult> => {
  const inbox: PendingReadInbox = { listing: [], body: null };
  const sequence = pendingReadSequence(inbox, holdsLock);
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
  const sequence = pendingReadSequence(inbox, false);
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

const issueWithRestoredCachedDateFields = (issue: Issue): Issue => ({
  ...issue,
  ...restoredCachedDateFields(issue),
});

export const foldCachedWithPendingChanges = (
  cached: CachedProjectIssues,
  pendingChangesMadeSinceFetchStarted: readonly PendingPatchEntry[],
): CachedProjectIssues => {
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
  const issues = raw.issues.map(issueWithRestoredCachedDateFields);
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
    if (isSyncFetchedPayload(payload)) return true;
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

type PendingFold = {
  timer: ReturnType<typeof setTimeout> | null;
  firstChangeAt: number;
  retryNotBefore: number;
  running: Promise<void> | null;
};

export class ProjectIssuesCacheRepository {
  private readonly bases = new Map<
    string,
    {
      fingerprint: Awaited<
        ReturnType<LocalStorageCacheRepository['getSingleFingerprint']>
      >;
      raw?: unknown;
      converting?: Promise<unknown>;
      storedCopy?: boolean;
      loaded?: { pendingKey: string; raw: object | null };
    }
  >();
  private readonly fullWrites = new Map<string, Promise<void>>();
  private readonly folds = new Map<string, PendingFold>();
  private readonly retryDelayMs: number;
  private readonly foldRunner: (key: string) => Promise<FoldOutcome>;
  private readonly recoverPendingOnRead: boolean;

  constructor(
    private readonly localStorageCacheRepository: ProjectIssuesCacheDependencies,
    options?: {
      runFold?: (key: string) => Promise<FoldOutcome>;
      retryDelayMs?: number;
      recoverPendingOnRead?: boolean;
    },
  ) {
    this.retryDelayMs = options?.retryDelayMs ?? 10_000;
    this.foldRunner = options?.runFold ?? this.runWorkerFold;
    this.recoverPendingOnRead = options?.recoverPendingOnRead ?? false;
  }

  private readBase = async (projectId: string): Promise<unknown> => {
    const fullWrite = this.fullWrites.get(projectId);
    if (fullWrite !== undefined) {
      await fullWrite;
      return this.readBase(projectId);
    }
    const key = this.cacheKey(projectId);
    const fingerprint =
      await this.localStorageCacheRepository.getSingleFingerprint(key);
    const previous = this.bases.get(projectId);
    if (
      fingerprint != null &&
      previous !== undefined &&
      previous.fingerprint != null &&
      previous.fingerprint.inode === fingerprint.inode &&
      previous.fingerprint.size === fingerprint.size &&
      previous.fingerprint.mtimeNs === fingerprint.mtimeNs
    ) {
      previous.fingerprint = fingerprint;
      if (previous.converting !== undefined) {
        previous.raw = await previous.converting;
        previous.converting = undefined;
      }
      return previous.raw;
    }
    const raw = await this.localStorageCacheRepository.getSingle(key);
    this.bases.set(projectId, { fingerprint, raw });
    if (
      previous === undefined &&
      this.recoverPendingOnRead &&
      !this.folds.has(projectId) &&
      (await this.localStorageCacheRepository.listPendingPatches(key))?.length
    )
      this.scheduleFold(projectId, 0);
    return raw;
  };

  private scheduleFold = (projectId: string, delay?: number): void => {
    let state = this.folds.get(projectId);
    if (state === undefined) {
      state = {
        timer: null,
        firstChangeAt: Date.now(),
        retryNotBefore: 0,
        running: null,
      };
      this.folds.set(projectId, state);
    }
    if (state.timer === null && state.running === null)
      state.firstChangeAt = Date.now();
    if (state.timer !== null) clearTimeout(state.timer);
    if (delay !== undefined) state.retryNotBefore = Date.now() + delay;
    const fold = state;
    state.timer = setTimeout(
      () => {
        fold.timer = null;
        void this.runFold(projectId, fold).catch(() => undefined);
      },
      state.retryNotBefore > Date.now()
        ? state.retryNotBefore - Date.now()
        : (delay ??
            Math.max(
              0,
              Math.min(10_000, state.firstChangeAt + 30_000 - Date.now()),
            )),
    );
    state.timer.unref?.();
  };

  private runWorkerFold = (key: string): Promise<FoldOutcome> => {
    const storage = this.localStorageCacheRepository;
    if (!(storage instanceof LocalStorageCacheRepository))
      return runFoldWithStorage(storage, key);
    if (shouldRunFoldInProcess(__filename))
      return runProjectCacheFold({ cachePath: storage.cachePath, key });
    return new Promise((resolve, reject) => {
      const worker = new Worker(resolveFoldWorkerPath(__filename), {
        workerData: {
          cachePath: storage.cachePath,
          key,
          projectCacheFold: true,
        },
      });
      let result: FoldOutcome | null = null;
      worker.once('message', (message: FoldOutcome) => {
        result = message;
      });
      worker.once('error', reject);
      worker.once('exit', (code) => {
        if (code === 0 && result !== null) resolve(result);
        else
          reject(
            new Error(
              `Project cache fold worker exited without a result (code ${code})`,
            ),
          );
      });
    });
  };

  private runFold = (projectId: string, state: PendingFold): Promise<void> => {
    if (state.running !== null) return state.running;
    state.running = Promise.resolve()
      .then(() => this.foldRunner(this.cacheKey(projectId)))
      .then(async (outcome) => {
        if (outcome.status !== 'folded') {
          if (outcome.status === 'base-absent')
            console.error(
              `Failed to fold pending project cache patches for board ${projectId}: base cache is absent`,
            );
          this.scheduleFold(projectId, this.retryDelayMs);
          return;
        }
        state.retryNotBefore = 0;
        if (
          (
            await this.localStorageCacheRepository.listPendingPatches(
              this.cacheKey(projectId),
            )
          )?.length
        )
          this.scheduleFold(projectId, this.retryDelayMs);
      })
      .catch((error: unknown) => {
        console.error(
          `Failed to fold pending project cache patches for board ${projectId}`,
          error,
        );
        this.scheduleFold(projectId, this.retryDelayMs);
        throw error;
      })
      .finally(() => {
        state.running = null;
      });
    return state.running;
  };

  flushPendingFolds = async (projectId?: Project['id']): Promise<void> => {
    if (projectId === undefined) {
      await Promise.all(this.fullWrites.values());
      const results = await Promise.allSettled(
        [...this.folds.keys()].map((id) => this.flushPendingFolds(id)),
      );
      const failure = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      if (failure !== undefined) throw failure.reason;
      return;
    }
    await this.fullWrites.get(projectId);
    let state = this.folds.get(projectId);
    if (state === undefined) {
      state = {
        timer: null,
        firstChangeAt: Date.now(),
        retryNotBefore: 0,
        running: null,
      };
      this.folds.set(projectId, state);
    }
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    if (state.running !== null) {
      await state.running;
      if (state.timer !== null) clearTimeout(state.timer);
      state.timer = null;
    }
    if (
      (
        await this.localStorageCacheRepository.listPendingPatches(
          this.cacheKey(projectId),
        )
      )?.length
    )
      await this.runFold(projectId, state);
    if (
      (
        await this.localStorageCacheRepository.listPendingPatches(
          this.cacheKey(projectId),
        )
      )?.length
    )
      throw new Error(
        `Pending project cache patches remain for board ${projectId}`,
      );
  };

  cacheKey = (projectId: Project['id']): string => `allIssues-${projectId}`;

  private createSession = (
    projectId: Project['id'],
    appendedPatch?: PendingPatchEntry,
    holdsLock = false,
  ): ProjectIssuesCacheSession => {
    const key = this.cacheKey(projectId);
    const pendingFileNames = new Set<string>();
    let pendingPatches: readonly PendingPatchEntry[] = [];
    let lastReadPendingChangesStoredItem = false;
    const readPendingFileNames = async (): Promise<ReadonlySet<string>> => {
      pendingPatches =
        (await this.localStorageCacheRepository.listPendingPatches(key)) ?? [];
      for (const { fileName } of pendingPatches) pendingFileNames.add(fileName);
      return new Set(pendingPatches.map(({ fileName }) => fileName));
    };
    const readRawWithStoredItemIds = async (): Promise<{
      raw: object | null;
      storedItemIds: ReadonlySet<string>;
      pendingFileNames: ReadonlySet<string>;
    }> => {
      const settled = await readPendingPatches(
        () => this.localStorageCacheRepository.listPendingPatches(key),
        () => this.readBase(projectId),
        holdsLock,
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
            isSyncFetchedPayload(payload) ||
            (itemId !== null &&
              (storedItemIds.has(itemId) || isReplaceIssuePayload(payload)))
          );
        },
      );
      const base = this.bases.get(projectId);
      const pendingKey = JSON.stringify(
        pendingPatches.map(({ fileName }) => fileName),
      );
      const folded =
        base !== undefined &&
        base.raw === settled.body &&
        base.loaded?.pendingKey === pendingKey
          ? base.loaded.raw
          : foldPendingPatches(settled.body, pendingChangesToFold);
      const loaded =
        base !== undefined &&
        base.raw === settled.body &&
        base.storedCopy === true &&
        typeof base.raw === 'object' &&
        base.raw !== null &&
        'takenInPendingFileNames' in base.raw &&
        typeof folded === 'object' &&
        folded !== null
          ? {
              ...folded,
              takenInPendingFileNames: base.raw.takenInPendingFileNames,
            }
          : folded;
      if (base !== undefined && base.raw === settled.body)
        base.loaded = { pendingKey, raw: loaded };
      return {
        raw: loaded,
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
        issues: raw.issues.map(issueWithRestoredCachedDateFields),
        storyIssueUrlByOptionName: deserializeStoryIssueUrlByOptionName(raw),
        storyOptions: deserializeStoryOptions(raw),
        itemUpdatedAtByItemId: deserializeItemUpdatedAtByItemId(raw),
      };
    };
    const writeRaw = async (raw: object): Promise<string[] | undefined> => {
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
      // Callers hold the cache lock, so the file is still the one just written.
      // Recording its fingerprint keeps the next read from parsing it again.
      const fingerprint =
        await this.localStorageCacheRepository.getSingleFingerprint(key);
      if (fingerprint === null) this.bases.delete(projectId);
      else this.bases.set(projectId, { fingerprint, raw: body });
      await this.localStorageCacheRepository.removePendingPatches(key, [
        ...pendingFileNames,
      ]);
      pendingFileNames.clear();
      return 'takenInPendingFileNames' in body &&
        Array.isArray(body.takenInPendingFileNames)
        ? body.takenInPendingFileNames.filter(
            (fileName): fileName is string => typeof fileName === 'string',
          )
        : undefined;
    };
    const write = (
      cached: CachedProjectIssues,
    ): Promise<string[] | undefined> => writeRaw(cached);
    const changesMadeSinceFetchStarted = (
      pendingFileNamesBeforeFetch: ReadonlySet<string>,
    ): PendingPatchEntry[] =>
      pendingPatches.filter(
        ({ fileName }) => !pendingFileNamesBeforeFetch.has(fileName),
      );
    const reapplyChangesMadeSince = (
      cached: CachedProjectIssues,
      pendingFileNamesBeforeFetch: ReadonlySet<string>,
    ): CachedProjectIssues =>
      foldCachedWithPendingChanges(
        cached,
        changesMadeSinceFetchStarted(pendingFileNamesBeforeFetch),
      );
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
      readPendingFileNames,
      lastReadChangesStoredItem,
      read,
      write,
      writeRaw,
      changesMadeSinceFetchStarted,
      reapplyChangesMadeSince,
      discardPending,
    };
  };

  withLock = <T>(
    projectId: Project['id'],
    fn: (session: ProjectIssuesCacheSession) => Promise<T>,
  ): Promise<T> =>
    this.localStorageCacheRepository.withLock(this.cacheKey(projectId), () =>
      fn(this.createSession(projectId, undefined, true)),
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
      issues: cached.issues.map(issueWithRestoredCachedDateFields),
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
        | 'storyOptionId'
      >
    >,
    writeMode: 'immediate' | 'deferred' = 'immediate',
  ): Promise<void> => {
    const serializedPatch = Object.fromEntries(
      Object.entries(patch).map(([name, value]) => [
        name,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
    await this.recordChange(
      projectId,
      {
        kind: 'issueFields',
        itemId,
        patch: serializedPatch,
      },
      writeMode,
    );
  };

  removeIssueByItemId = async (
    projectId: Project['id'],
    itemId: Issue['itemId'],
    writeMode: 'immediate' | 'deferred' = 'immediate',
  ): Promise<void> => {
    await this.recordChange(
      projectId,
      { kind: 'removeIssue', itemId },
      writeMode,
    );
  };

  replaceIssue = async (
    projectId: Project['id'],
    issue: Issue,
    writeMode: 'immediate' | 'deferred' = 'immediate',
  ): Promise<void> => {
    const serializedIssue = Object.fromEntries(
      Object.entries(issue).map(([name, value]) => [
        name,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
    await this.recordChange(
      projectId,
      {
        kind: 'replaceIssue',
        itemId: issue.itemId,
        issue: serializedIssue,
      },
      writeMode,
    );
  };

  private recordChange = async (
    projectId: Project['id'],
    payload: object,
    writeMode: 'immediate' | 'deferred',
  ): Promise<void> => {
    const key = this.cacheKey(projectId);
    if (writeMode === 'deferred') {
      await this.localStorageCacheRepository.appendPendingPatch(key, payload);
      this.scheduleFold(projectId);
      return;
    }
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
            this.createSession(projectId, { fileName, payload }, true),
          );
        },
        undefined,
        undefined,
        0,
      );
    } catch (error) {
      if (!(error instanceof ProjectCacheLockBusyError)) {
        this.scheduleFold(projectId, this.retryDelayMs);
        throw error;
      }
      await this.localStorageCacheRepository.appendPendingPatch(key, payload);
      this.scheduleFold(projectId);
    }
  };

  writeFullBoard = (
    projectId: string,
    cached: CachedProjectIssues,
    pendingFileNamesBeforeFetch: ReadonlySet<string>,
    pendingFileNamesAtMerge: ReadonlySet<string>,
  ): Promise<void> => {
    const expectedFingerprint = this.bases.get(projectId)?.fingerprint ?? null;
    const writing = (async () => {
      await this.fullWrites.get(projectId);
      const storage = this.localStorageCacheRepository;
      const key = this.cacheKey(projectId);
      const knownPendingFileNames = [...pendingFileNamesAtMerge];
      const request = {
        cached,
        pendingFileNamesBeforeFetch: [...pendingFileNamesBeforeFetch],
        knownPendingFileNames,
        expectedFingerprint,
      };
      let result: FullBoardWriteResult;
      if (
        !(storage instanceof LocalStorageCacheRepository) ||
        shouldRunFoldInProcess(__filename)
      ) {
        result = await runFullBoardWrite(storage, key, request);
      } else {
        result = await new Promise<FullBoardWriteResult>((resolve, reject) => {
          const worker = new Worker(resolveFoldWorkerPath(__filename), {
            workerData: {
              projectCacheFold: true,
              fullBoardMessages: true,
              cachePath: storage.cachePath,
              key,
            },
          });
          let outcome: FullBoardWriteResult | null = null;
          worker.once('message', (message: FullBoardWriteResult) => {
            outcome = message;
          });
          worker.once('error', reject);
          worker.once('exit', (code) => {
            if (code === 0 && outcome !== null) resolve(outcome);
            else
              reject(
                new Error(
                  `Project cache full-board worker exited without a result (code ${code})`,
                ),
              );
          });
          const { issues, ...metadata } = cached;
          worker.postMessage({
            kind: 'start',
            metadata,
            pendingFileNamesBeforeFetch: request.pendingFileNamesBeforeFetch,
            knownPendingFileNames,
            expectedFingerprint,
          });
          for (let offset = 0; offset < issues.length; offset += 500)
            worker.postMessage({
              kind: 'issues',
              issues: issues.slice(offset, offset + 500),
            });
          worker.postMessage({ kind: 'finish' });
        });
      }
      if (result.mergedUnknownChanges) this.bases.delete(projectId);
      else {
        const converting = convertCachedProjectIssuesToStoredValue(
          foldCachedWithPendingChanges(
            cached,
            result.changesMadeSinceFetchStarted,
          ),
          result.takenInPendingFileNames,
          result.storedValues,
        );
        this.bases.set(projectId, {
          fingerprint: result.fingerprint,
          converting,
          storedCopy: true,
        });
      }
    })();
    this.fullWrites.set(projectId, writing);
    void writing
      .finally(() => {
        if (this.fullWrites.get(projectId) === writing)
          this.fullWrites.delete(projectId);
      })
      .catch(() => undefined);
    return writing;
  };

  recordSyncedChanges = async (
    projectId: Project['id'],
    pendingFileNamesBeforeFetch: ReadonlySet<string>,
    synced: {
      issues: readonly Issue[];
      project: Project | null;
      lastFetchedAt: string | null;
      itemUpdatedAtByItemId: Record<string, string>;
    },
  ): Promise<void> => {
    const key = this.cacheKey(projectId);
    const payload: SyncFetchedPayload = {
      kind: 'syncFetched',
      issues: synced.issues.map((issue) =>
        Object.fromEntries(
          Object.entries(issue).map(([name, value]) => [
            name,
            value instanceof Date ? value.toISOString() : value,
          ]),
        ),
      ),
      project: synced.project,
      lastFetchedAt: synced.lastFetchedAt,
      itemUpdatedAtByItemId: synced.itemUpdatedAtByItemId,
    };
    const syncFileName =
      await this.localStorageCacheRepository.appendPendingPatch(key, payload);
    try {
      const pendingAfterSync =
        (await this.localStorageCacheRepository.listPendingPatches(key)) ?? [];
      const changedSinceFetch = pendingAfterSync.filter(
        ({ fileName }) =>
          fileName < syncFileName && !pendingFileNamesBeforeFetch.has(fileName),
      );
      for (const { payload: changedPayload } of changedSinceFetch)
        await this.localStorageCacheRepository.appendPendingPatch(
          key,
          changedPayload,
        );
      if (changedSinceFetch.length > 0)
        await this.localStorageCacheRepository.removePendingPatches(
          key,
          changedSinceFetch.map(({ fileName }) => fileName),
        );
    } catch (error) {
      await this.localStorageCacheRepository.removePendingPatches(key, [
        syncFileName,
      ]);
      throw error;
    }
    this.scheduleFold(projectId);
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

const synchronousBases = new Map<
  string,
  {
    fingerprint: NonNullable<
      ReturnType<LocalStorageRepository['statFingerprint']>
    >;
    raw: unknown;
  }
>();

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
    () => {
      const fingerprint = new LocalStorageRepository().statFingerprint(
        path.join(cacheDirectoryPath, 'latest.json'),
      );
      const previous = synchronousBases.get(cacheDirectoryPath);
      if (
        fingerprint !== null &&
        previous !== undefined &&
        previous.fingerprint.inode === fingerprint.inode &&
        previous.fingerprint.size === fingerprint.size &&
        previous.fingerprint.mtimeNs === fingerprint.mtimeNs
      )
        return previous.raw;
      const raw = readBody();
      if (fingerprint !== null)
        synchronousBases.set(cacheDirectoryPath, { fingerprint, raw });
      else synchronousBases.delete(cacheDirectoryPath);
      return raw;
    },
  );
  if (!isObjectWithIssues(settled.body) && settled.patchesToFold.length === 0)
    return settled.body;
  return foldPendingPatches(settled.body, settled.patchesToFold);
};
