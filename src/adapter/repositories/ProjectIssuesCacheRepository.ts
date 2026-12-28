import { Issue } from '../../domain/entities/Issue';
import { FieldOption, Project } from '../../domain/entities/Project';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';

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

export class ProjectIssuesCacheRepository {
  constructor(
    readonly localStorageCacheRepository: Pick<
      LocalStorageCacheRepository,
      'getSingle' | 'setSingle' | 'withLock'
    > &
      Partial<
        Pick<
          LocalStorageCacheRepository,
          | 'tryWithLock'
          | 'appendPendingPatch'
          | 'listPendingPatches'
          | 'removePendingPatches'
        >
      >,
  ) {}

  private pendingSnapshotFileNames = new Map<string, string[]>();

  cacheKey = (projectId: Project['id']): string => `allIssues-${projectId}`;

  withLock = <T>(projectId: Project['id'], fn: () => Promise<T>): Promise<T> =>
    this.localStorageCacheRepository.withLock(this.cacheKey(projectId), fn);

  readRaw = async (projectId: Project['id']): Promise<unknown> => {
    const key = this.cacheKey(projectId);
    const raw = await this.localStorageCacheRepository.getSingle(key);
    const pending = this.localStorageCacheRepository.listPendingPatches
      ? await this.localStorageCacheRepository.listPendingPatches(key)
      : [];
    const snapshot = this.pendingSnapshotFileNames.get(key);
    if (snapshot) snapshot.push(...pending.map(({ fileName }) => fileName));
    if (
      typeof raw !== 'object' ||
      raw === null ||
      !('issues' in raw) ||
      !Array.isArray(raw.issues)
    )
      return raw;
    const issues = [...raw.issues] as unknown[];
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
      }
    }
    return { ...raw, issues };
  };

  read = async (
    projectId: Project['id'],
  ): Promise<CachedProjectIssues | null> => {
    const raw = await this.readRaw(projectId);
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
      issues: raw.issues,
      storyIssueUrlByOptionName: deserializeStoryIssueUrlByOptionName(raw),
      storyOptions: deserializeStoryOptions(raw),
      itemUpdatedAtByItemId: deserializeItemUpdatedAtByItemId(raw),
    };
  };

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

  write = async (
    projectId: Project['id'],
    cached: CachedProjectIssues,
  ): Promise<void> => {
    const key = this.cacheKey(projectId);
    await this.localStorageCacheRepository.setSingle(key, cached);
    const fileNames = this.pendingSnapshotFileNames.get(key) ?? [];
    this.pendingSnapshotFileNames.delete(key);
    if (this.localStorageCacheRepository.removePendingPatches)
      await this.localStorageCacheRepository.removePendingPatches(key, [
        ...new Set(fileNames),
      ]);
  };

  private foldPending = async (projectId: Project['id']): Promise<void> => {
    const key = this.cacheKey(projectId);
    this.pendingSnapshotFileNames.set(key, []);
    try {
      const raw = await this.readRaw(projectId);
      if (
        typeof raw !== 'object' ||
        raw === null ||
        !('issues' in raw) ||
        !Array.isArray(raw.issues)
      ) {
        const fileNames = this.pendingSnapshotFileNames.get(key) ?? [];
        this.pendingSnapshotFileNames.delete(key);
        if (this.localStorageCacheRepository.removePendingPatches)
          await this.localStorageCacheRepository.removePendingPatches(key, [
            ...new Set(fileNames),
          ]);
        return;
      }
      await this.write(projectId, raw as CachedProjectIssues);
    } catch (error) {
      this.pendingSnapshotFileNames.delete(key);
      throw error;
    }
  };

  patchIssueFields = async (
    projectId: Project['id'],
    itemId: Issue['itemId'],
    patch: Partial<
      Pick<
        Issue,
        | 'status'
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
    const key = this.cacheKey(projectId);
    if (
      !this.localStorageCacheRepository.appendPendingPatch ||
      !this.localStorageCacheRepository.tryWithLock
    )
      return;
    await this.localStorageCacheRepository.appendPendingPatch(key, {
      kind: 'issueFields',
      itemId,
      patch: serializedPatch,
    });
    const result = await this.localStorageCacheRepository.tryWithLock(
      key,
      async () => this.foldPending(projectId),
    );
    if (!result.acquired) return;
  };

  removeIssueByItemId = async (
    projectId: Project['id'],
    itemId: Issue['itemId'],
  ): Promise<void> => {
    const key = this.cacheKey(projectId);
    if (
      !this.localStorageCacheRepository.appendPendingPatch ||
      !this.localStorageCacheRepository.tryWithLock
    )
      return;
    await this.localStorageCacheRepository.appendPendingPatch(key, {
      kind: 'removeIssue',
      itemId,
    });
    await this.localStorageCacheRepository.tryWithLock(key, async () =>
      this.foldPending(projectId),
    );
  };

  updateFieldOptions = async (
    projectId: Project['id'],
    fieldId: string,
    options: FieldOption[],
  ): Promise<void> =>
    this.withLock(projectId, async () => {
      const raw = await this.readRaw(projectId);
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
      await this.localStorageCacheRepository.setSingle(
        this.cacheKey(projectId),
        {
          ...raw,
          project,
          storyOptions,
        },
      );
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
