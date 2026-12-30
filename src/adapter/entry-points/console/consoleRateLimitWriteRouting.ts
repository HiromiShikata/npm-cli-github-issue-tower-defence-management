import { AsyncLocalStorage } from 'node:async_hooks';
import {
  extractProjectOwner,
  extractRepositoryReference,
} from './consoleGithubTokenResolver';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { buildStoryObjectMap } from '../../../domain/entities/StoryObjectMap';
import type {
  OwnerSeenIssueFields,
  RateLimitQueuedWrite,
} from '../../repositories/issue/rateLimitWriteQueue';

export const isProjectArgument = (value: unknown): value is Project =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'status' in value;

export type QueuedWriteRoute =
  { kind: 'project' } | { kind: 'repository'; owner: string; repo: string };

const expectedStatusNameStorage = new AsyncLocalStorage<string | null>();

export const runWithExpectedStatusName = <T>(
  statusName: string | null,
  task: () => Promise<T>,
): Promise<T> => expectedStatusNameStorage.run(statusName, task);

export const currentExpectedStatusName = (): string | null =>
  expectedStatusNameStorage.getStore() ?? null;

export const hasExpectedStatusNameContext = (): boolean =>
  expectedStatusNameStorage.getStore() !== undefined;

const ownerSeenStorage = new AsyncLocalStorage<OwnerSeenIssueFields>();

export const runWithOwnerSeen = <T>(
  fields: OwnerSeenIssueFields,
  task: () => Promise<T>,
): Promise<T> => ownerSeenStorage.run(fields, task);

export const currentOwnerSeen = (): OwnerSeenIssueFields | null =>
  ownerSeenStorage.getStore() ?? null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const requestedStatusNameOf = (args: unknown[]): string => {
  if (typeof args[0] === 'string') return args[0];
  const project = args[0];
  const statusId = args[2];
  if (typeof statusId !== 'string' || !isRecord(project))
    return String(statusId);
  const statusContainer = project.status;
  if (!isRecord(statusContainer)) return statusId;
  const statuses = statusContainer.statuses;
  if (!isUnknownArray(statuses)) return statusId;
  const status = statuses.find(
    (candidate: unknown) => isRecord(candidate) && candidate.id === statusId,
  );
  return isRecord(status) && typeof status.name === 'string'
    ? status.name
    : statusId;
};

type LiveIssueFields = {
  headSha?: string | null;
  status?: string | null;
  title?: string | null;
  body?: string | null;
  labels?: string[] | null;
  state?: string | null;
  story?: string | null;
  nextActionDate?: string | null;
  nextActionHour?: number | null;
  agentOptionId?: string | null;
  dependedIssueUrls?: string[] | null;
  projectField?: string | number | string[] | null;
  assignees?: string[] | null;
  commentBody?: string | null;
  storyOptions?: string[] | null;
  maxPreparingIssuesCount?: number | null;
  commentsChangedAt?: string | null;
  issueUpdatedAt?: string | null;
};

export type ReplayField = Exclude<
  keyof OwnerSeenIssueFields,
  'commentIds' | 'storyRecordOptionId'
>;

export const replayFieldOfMethod: Readonly<Record<string, ReplayField>> = {
  approvePullRequest: 'headSha',
  mergePullRequest: 'headSha',
  requestChangesWithInlineComment: 'headSha',
  updateStatus: 'status',
  updateIssueTitle: 'title',
  updateIssueBody: 'body',
  updateIssueCommentBody: 'commentBody',
  updateLabels: 'labels',
  removeLabel: 'labels',
  updateAssigneeList: 'assignees',
  updateStoryList: 'storyOptions',
  updateStoryOptionColor: 'storyOptions',
  closeIssueByUrl: 'state',
  closePullRequest: 'state',
  reopenIssueByUrl: 'state',
  updateStory: 'story',
  updateNextActionDate: 'nextActionDate',
  updateNextActionHour: 'nextActionHour',
  setIssueAgentField: 'agentOptionId',
  setDependedIssueUrl: 'dependedIssueUrls',
  replaceDependedIssueUrlField: 'dependedIssueUrls',
  clearProjectField: 'projectField',
  updateMaxPreparingIssuesCount: 'maxPreparingIssuesCount',
};

export type SkippedWriteRecord = {
  issueUrl: string | null;
  text: string;
  retryAfter?: string;
};

export class SkippedWriteNotice extends Error {
  readonly record: SkippedWriteRecord;

  constructor(record: SkippedWriteRecord) {
    super('queued write was not sent because the item changed meanwhile');
    this.name = 'SkippedWriteNotice';
    this.record = record;
  }
}

const issueUrlPattern = /\/(issues|pull)\/\d+$/;

const issueReferenceUrlOf = (value: unknown): string | null => {
  if (!isRecord(value)) return null;
  if (typeof value.url === 'string' && issueUrlPattern.test(value.url)) {
    return value.url;
  }
  return typeof value.org === 'string' &&
    value.org !== '' &&
    typeof value.repo === 'string' &&
    value.repo !== '' &&
    typeof value.number === 'number' &&
    value.number > 0
    ? `https://github.com/${value.org}/${value.repo}/issues/${value.number}`
    : null;
};

export const issueUrlOfQueuedWrite = (
  item: RateLimitQueuedWrite,
): string | null => {
  for (const arg of item.args) {
    const url = issueReferenceUrlOf(arg);
    if (url !== null) return url;
  }
  return issueUrlPattern.test(item.tokenKey) ? item.tokenKey : null;
};

export const isStoryWriteMethod = (method: string): boolean =>
  method === 'updateStoryList' ||
  method === 'updateStoryOptionColor' ||
  method === 'updateMaxPreparingIssuesCount';

export const storyRecordOptionIdOf = (
  item: RateLimitQueuedWrite,
): string | null => {
  if (item.method === 'updateStoryOptionColor') {
    return typeof item.args[1] === 'string' ? item.args[1] : null;
  }
  return item.ownerSeen?.storyRecordOptionId ?? null;
};

export const storyRecordIssueUrlOf = (input: {
  project: Project;
  issues: readonly Issue[];
  operatedStoryId: string | null;
}): string | null => {
  const storyObjectMap = buildStoryObjectMap({
    project: input.project,
    issues: [...input.issues],
  });
  const operatedUrl =
    input.operatedStoryId === null
      ? undefined
      : storyObjectMap.get(input.operatedStoryId)?.storyIssue?.url;
  if (operatedUrl !== undefined) return operatedUrl;
  for (const story of input.project.story?.stories ?? []) {
    const url = storyObjectMap.get(story.id)?.storyIssue?.url;
    if (url !== undefined) return url;
  }
  return null;
};

export const createSkippedWriteRecordPoster =
  (
    resolveTarget: (
      tokenKey: string,
    ) => Record<string, (...args: unknown[]) => Promise<unknown>> | undefined,
  ) =>
  async (record: SkippedWriteRecord): Promise<void> => {
    if (record.issueUrl === null) {
      throw new Error('skipped write has no issue to record on');
    }
    const createCommentByUrl = resolveTarget(
      record.issueUrl,
    )?.createCommentByUrl;
    if (createCommentByUrl === undefined) {
      throw new Error('skipped write record target unavailable');
    }
    await createCommentByUrl(record.issueUrl, record.text);
  };

export const replayFieldsOfMethod: Readonly<
  Record<string, readonly ReplayField[]>
> = {
  updateIssue: ['title', 'body', 'labels', 'assignees'],
};

export const guardedReplayFieldsOfMethod = (
  method: string,
): readonly ReplayField[] => {
  const fields = replayFieldsOfMethod[method];
  if (fields !== undefined) return fields;
  const field = replayFieldOfMethod[method];
  return field === undefined ? [] : [field];
};

export const storyOptionsSnapshotOf = (project: unknown): string[] | null => {
  if (!isRecord(project) || !isRecord(project.story)) return null;
  const options = project.story.stories;
  if (!isUnknownArray(options)) return null;
  return options.map((option: unknown) => {
    if (!isRecord(option)) return JSON.stringify(null);
    const snapshot = [option.id, option.name, option.color];
    return JSON.stringify(
      'description' in option ? [...snapshot, option.description] : snapshot,
    );
  });
};

const projectReplayFieldByName: Readonly<Record<string, ReplayField>> = {
  story: 'story',
  nextActionDate: 'nextActionDate',
  nextActionHour: 'nextActionHour',
  agentOptionId: 'agentOptionId',
  dependedIssueUrls: 'dependedIssueUrls',
  projectField: 'projectField',
};

export const replayFieldOfQueuedWrite = (
  item: RateLimitQueuedWrite,
): ReplayField | undefined => {
  if (item.method !== 'clearProjectField')
    return replayFieldOfMethod[item.method];
  const seenField = Object.keys(item.ownerSeen ?? {})
    .map((field) => projectReplayFieldByName[field])
    .find((field) => field !== undefined);
  return seenField ?? 'projectField';
};

const caseInsensitiveFields: ReadonlySet<ReplayField> = new Set([
  'status',
  'state',
]);

const sameLabelSet = (
  seen: readonly string[],
  live: readonly string[],
): boolean => {
  const seenSet = new Set(seen);
  const liveSet = new Set(live);
  if (seenSet.size !== liveSet.size) return false;
  for (const label of seenSet) {
    if (!liveSet.has(label)) return false;
  }
  return true;
};

const sameOrderedList = (
  seen: readonly string[],
  live: readonly string[],
): boolean =>
  seen.length === live.length &&
  seen.every((entry, index) => entry === live[index]);

const sameFieldValue = (
  field: ReplayField,
  seen: string | number | string[] | null,
  live: string | number | string[] | null,
): boolean => {
  if (seen === null || live === null) return seen === live;
  if (field === 'storyOptions' && Array.isArray(seen) && Array.isArray(live)) {
    return sameOrderedList(seen, live);
  }
  if (Array.isArray(seen) || Array.isArray(live)) {
    return (
      Array.isArray(seen) && Array.isArray(live) && sameLabelSet(seen, live)
    );
  }
  if (
    caseInsensitiveFields.has(field) &&
    typeof seen === 'string' &&
    typeof live === 'string'
  ) {
    return seen.toLowerCase() === live.toLowerCase();
  }
  return seen === live;
};

const describeValue = (value: unknown): string =>
  value === undefined ? 'unknown' : JSON.stringify(value);

type LiveIssueReplayGuardParams = {
  readLiveIssue: (
    tokenKey: string,
    item: RateLimitQueuedWrite,
  ) => Promise<LiveIssueFields | null>;
  readProjectIssues?: (project: Project) => Promise<readonly Issue[]>;
  log: (line: string) => void;
};

const recordTargetUrlOf = async (
  params: Pick<LiveIssueReplayGuardParams, 'readProjectIssues'>,
  item: RateLimitQueuedWrite,
): Promise<string | null> => {
  if (!isStoryWriteMethod(item.method)) return issueUrlOfQueuedWrite(item);
  const project = item.args[0];
  if (!isProjectArgument(project) || params.readProjectIssues === undefined) {
    return null;
  }
  return storyRecordIssueUrlOf({
    project,
    issues: await params.readProjectIssues(project),
    operatedStoryId: storyRecordOptionIdOf(item),
  });
};

export const createSkippedWriteRecordTargetResolver =
  (params: {
    readProjectIssues?: (project: Project) => Promise<readonly Issue[]>;
    log: (line: string) => void;
  }): ((item: RateLimitQueuedWrite) => Promise<string | null>) =>
  async (item) => {
    try {
      return await recordTargetUrlOf(params, item);
    } catch (error) {
      params.log(
        `[console-write-queue] id=${item.id} method=${item.method} skip record target read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  };

const skippedWriteNoticeOf = async (
  params: LiveIssueReplayGuardParams,
  item: RateLimitQueuedWrite,
  text: string,
): Promise<SkippedWriteNotice> => {
  let issueUrl: string | null;
  try {
    issueUrl = await recordTargetUrlOf(params, item);
  } catch (error) {
    params.log(
      `[console-write-queue] id=${item.id} method=${item.method} skip record target read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    issueUrl = null;
  }
  return new SkippedWriteNotice({ issueUrl, text });
};

const guardMultipleFields = async (
  params: LiveIssueReplayGuardParams,
  item: RateLimitQueuedWrite,
  fields: readonly ReplayField[],
): Promise<boolean> => {
  const seenFields = fields.filter(
    (field) => item.ownerSeen?.[field] !== undefined,
  );
  if (seenFields.length === 0) return true;
  const live = await params.readLiveIssue(item.tokenKey, item);
  const changed = seenFields.flatMap((field) => {
    const seen = item.ownerSeen?.[field];
    const liveValue = live === null ? null : (live[field] ?? null);
    if (seen === undefined || sameFieldValue(field, seen, liveValue)) return [];
    return [{ field, seen, liveValue }];
  });
  if (changed.length === 0) return true;
  params.log(
    `[console-write-queue] id=${item.id} method=${item.method} issue=${item.tokenKey} field=${changed.map((entry) => entry.field).join(',')} skipped because changed`,
  );
  const details = changed
    .map(
      (entry) =>
        `${entry.field}: before (value the owner saw): ${describeValue(entry.seen)}; live value now: ${describeValue(entry.liveValue)}`,
    )
    .join('; ');
  throw await skippedWriteNoticeOf(
    params,
    item,
    `The ${item.method} write queued because of the GitHub rate limit was not sent because the item had already changed. ${details}; intended: ${JSON.stringify(item.args)}; owner's action time: ${item.enqueuedAt}.`,
  );
};

export const createLiveIssueReplayGuard =
  (
    params: LiveIssueReplayGuardParams,
  ): ((item: RateLimitQueuedWrite) => Promise<boolean>) =>
  async (item) => {
    const commentBodyWasNotSeen =
      item.method === 'updateIssueCommentBody' &&
      (item.ownerSeen?.commentBody === null ||
        item.ownerSeen?.commentBody === undefined);
    const deleteAllCommentsHadNoIds =
      item.method === 'deleteAllCommentsByUrl' && item.args.length === 1;
    if (commentBodyWasNotSeen || deleteAllCommentsHadNoIds) {
      const live = await params.readLiveIssue(item.tokenKey, item);
      const changedAt = live?.commentsChangedAt ?? null;
      if (
        changedAt === null ||
        new Date(changedAt).getTime() <= new Date(item.enqueuedAt).getTime()
      ) {
        return true;
      }
      throw await skippedWriteNoticeOf(
        params,
        item,
        `The ${item.method} write queued because of the GitHub rate limit was not sent because comments changed after the owner's action. Intended: ${JSON.stringify(item.args)}; owner's action time: ${item.enqueuedAt}.`,
      );
    }
    const multipleFields = replayFieldsOfMethod[item.method];
    if (multipleFields !== undefined) {
      return guardMultipleFields(params, item, multipleFields);
    }
    const field = replayFieldOfQueuedWrite(item);
    if (field === undefined) return true;
    const unseenIssueField =
      (field === 'title' || field === 'body') &&
      item.ownerSeen?.[field] === null;
    if (unseenIssueField) {
      const live = await params.readLiveIssue(item.tokenKey, item);
      const changedAt = live?.issueUpdatedAt ?? null;
      if (
        changedAt === null ||
        new Date(changedAt).getTime() <= new Date(item.enqueuedAt).getTime()
      ) {
        return true;
      }
      throw await skippedWriteNoticeOf(
        params,
        item,
        `The ${item.method} write queued because of the GitHub rate limit was not sent because the issue changed after the owner's action. Intended: ${JSON.stringify(item.args)}; owner's action time: ${item.enqueuedAt}.`,
      );
    }
    const operationSeenState =
      field === 'state'
        ? item.method === 'closeIssueByUrl' ||
          item.method === 'closePullRequest'
          ? 'OPEN'
          : 'CLOSED'
        : undefined;
    const ownerSeenValue = item.ownerSeen?.[field];
    const seenValue =
      field === 'state' && ownerSeenValue === undefined
        ? operationSeenState
        : ownerSeenValue !== undefined
          ? ownerSeenValue
          : field === 'headSha' &&
              (item.method === 'approvePullRequest' ||
                item.method === 'mergePullRequest') &&
              typeof item.args[1] === 'string'
            ? item.args[1]
            : undefined;
    const projectField =
      field === 'projectField' && item.ownerSeen !== undefined
        ? Object.keys(item.ownerSeen)
            .map((key) => projectReplayFieldByName[key])
            .find((value) => value !== undefined)
        : undefined;
    const effectiveField = projectField ?? field;
    const effectiveSeenValue =
      projectField === undefined ? seenValue : item.ownerSeen?.[projectField];
    if (effectiveSeenValue === undefined) return true;
    const live = await params.readLiveIssue(item.tokenKey, item);
    const liveValue = live === null ? null : (live[effectiveField] ?? null);
    if (sameFieldValue(effectiveField, effectiveSeenValue, liveValue))
      return true;
    params.log(
      `[console-write-queue] id=${item.id} method=${item.method} issue=${item.tokenKey} field=${effectiveField} before=${describeValue(effectiveSeenValue)} live=${describeValue(liveValue)} skipped because changed`,
    );
    const intended =
      item.method === 'updateStatus'
        ? `"${requestedStatusNameOf(item.args)}"`
        : JSON.stringify(item.args);
    throw await skippedWriteNoticeOf(
      params,
      item,
      `The ${item.method} write queued because of the GitHub rate limit was not sent because the item had already changed. Before (value the owner saw): ${describeValue(effectiveSeenValue)}; intended: ${intended}; live value now: ${describeValue(liveValue)}; owner's action time: ${item.enqueuedAt}.`,
    );
  };

export const routeQueuedWriteTokenKey = (
  tokenKey: string,
): QueuedWriteRoute | null => {
  if (tokenKey.includes('/projects/')) {
    return extractProjectOwner(tokenKey) === null ? null : { kind: 'project' };
  }
  const reference = extractRepositoryReference(tokenKey);
  return reference === null
    ? null
    : { kind: 'repository', owner: reference.owner, repo: reference.repo };
};

export const resolveQueuedWriteMethods = (
  target: object,
  methodNames: readonly string[],
): Record<string, (...args: unknown[]) => Promise<unknown>> => {
  const methods: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const methodName of methodNames) {
    let current: object | null = target;
    let method: unknown;
    while (current !== null) {
      const descriptor = Object.getOwnPropertyDescriptor(current, methodName);
      if (descriptor !== undefined) {
        method = descriptor.value;
        break;
      }
      current = Reflect.getPrototypeOf(current);
    }
    if (typeof method === 'function') {
      methods[methodName] = (...args: unknown[]) => {
        try {
          return Promise.resolve(Reflect.apply(method, target, args));
        } catch (error) {
          return Promise.reject(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      };
    }
  }
  return methods;
};

export const createQueuedWriteTargetResolver =
  (params: {
    resolveProjectTarget: (projectUrl: string) => object;
    resolveProjectSettingsTarget?: () => object;
    resolveRepositoryTarget: (
      owner: string,
      repo: string,
    ) => object | undefined;
    projectMethodNames: readonly string[];
    repositoryMethodNames: readonly string[];
    resolveConsoleRequestTarget?: () => object;
  }): ((
    tokenKey: string,
  ) => Record<string, (...args: unknown[]) => Promise<unknown>> | undefined) =>
  (tokenKey) => {
    if (tokenKey === 'console-request') {
      const target = params.resolveConsoleRequestTarget?.();
      return target === undefined
        ? undefined
        : resolveQueuedWriteMethods(target, ['replayConsoleRequest']);
    }
    const route = routeQueuedWriteTokenKey(tokenKey);
    if (route === null) return undefined;
    if (route.kind === 'project') {
      const projectTarget = params.resolveProjectTarget(tokenKey);
      const settingsTarget = params.resolveProjectSettingsTarget?.();
      const projectMethods = resolveQueuedWriteMethods(
        projectTarget,
        params.projectMethodNames,
      );
      return settingsTarget === undefined
        ? projectMethods
        : Object.assign(
            projectMethods,
            resolveQueuedWriteMethods(
              settingsTarget,
              params.projectMethodNames,
            ),
          );
    }
    const target = params.resolveRepositoryTarget(route.owner, route.repo);
    return target === undefined
      ? undefined
      : resolveQueuedWriteMethods(target, params.repositoryMethodNames);
  };
