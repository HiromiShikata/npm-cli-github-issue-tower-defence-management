import type { Comment } from '../../domain/Comment';
import type {
  ProjectItemState,
  ProjectItemStateReason,
} from '../../domain/CrossReference';
import type {
  PendingOperationState,
  PendingOperationValue,
} from '../../domain/PendingOperation';
import {
  PENDING_OPERATION_STATES,
  PENDING_OPERATION_VALUE_KINDS,
  PROJECT_TARGETED_PENDING_OPERATION_KINDS,
} from '../../domain/PendingOperation';
import type { Project } from '../../domain/Project';
import type { ProjectItem, ProjectItemKind } from '../../domain/ProjectItem';
import { PROJECT_ITEM_KINDS } from '../../domain/ProjectItem';
import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';
import type {
  ProjectPreparationLimit,
  ProjectPreparationLimitList,
} from '../../domain/ProjectPreparationLimit';
import type {
  MergeableStatus,
  PullRequestMergeStatus,
} from '../../domain/PullRequestContent';
import type { ScreenSnapshot } from '../../domain/ScreenSnapshot';
import type { Story } from '../../domain/Story';
import type { SyncCursor } from '../../domain/SyncCursor';
import type { PendingOperationValueOperation } from '../../usecase/adapter-interface/localPendingOperationRepository';
import type { ScreenData } from '../../usecase/screenData';

export type ProjectRow = Project;
export type StoryRow = { pjcode: string; [key: string]: unknown };
export type ProjectItemRow = Omit<
  ProjectItem,
  'nextActionDate' | 'updatedAt' | 'createdAt'
> & {
  pjcode: string;
  nextActionDate: string | null;
  updatedAt: string;
  createdAt?: string;
};
type IsoDate<T> = T extends Date
  ? string
  : T extends Array<infer Entry>
    ? IsoDate<Entry>[]
    : T extends object
      ? { [Key in keyof T]: IsoDate<T[Key]> }
      : T;
export type ProjectItemDetailRow = IsoDate<ProjectItemDetail>;
export type CommentRow = Omit<Comment, 'createdAt'> & { createdAt: string };
export type ScreenItemDetailRow = {
  projectItemId: string;
  detail: ProjectItemDetailRow | null;
  comments: CommentRow[];
};
export type PendingOperationRow = {
  pjcode: string;
  valueJson?: string;
  createdAt: string;
  [key: string]: unknown;
};
export type SyncCursorRow = Omit<SyncCursor, 'lastFullSyncAt'> & {
  lastFullSyncAt: string | null;
};
export type ScreenSnapshotRow = {
  screenUrl: string;
  rejectedOperationCount: number;
  snapshot?: Omit<ScreenSnapshot, 'pinnedAt'> & { pinnedAt: string };
  project?: ProjectRow;
  stories?: StoryRow[];
  items?: ProjectItemRow[];
  itemDetail?: ScreenItemDetailRow;
  [key: string]: unknown;
};
export type ProjectPreparationLimitListRow = {
  id: string;
  projects: ProjectPreparationLimit[];
  syncedAt: string;
};
export const rememberProjectItemRows = (
  _items: ProjectItem[],
  _rows: ProjectItemRow[],
): void => {};
const record = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Malformed row');
  return value as Record<string, unknown>;
};
const string = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Malformed row');
  return value;
};
const number = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('Malformed row');
  return value;
};
const boolean = (value: unknown): boolean => {
  if (typeof value !== 'boolean') throw new Error('Malformed row');
  return value;
};
const nullableString = (value: unknown): string | null =>
  value === null ? null : string(value);
const dateToIso = (value: Date): string => value.toISOString();
const isoToDate = (value: unknown): Date => {
  const parsed = new Date(string(value));
  if (Number.isNaN(parsed.getTime())) throw new Error('Malformed row');
  return parsed;
};
const nullableIsoToDate = (value: unknown): Date | null =>
  value === null ? null : isoToDate(value);
const strings = (value: unknown): string[] => {
  if (!Array.isArray(value)) throw new Error('Malformed row');
  return value.map(string);
};
const options = (value: unknown): { name: string; color: string }[] => {
  if (!Array.isArray(value)) throw new Error('Malformed row');
  return value.map((entry) => {
    const option = record(entry);
    return { name: string(option.name), color: string(option.color) };
  });
};
const oneOf = <T extends string>(value: unknown, values: readonly T[]): T => {
  const candidate = string(value);
  if (!values.includes(candidate as T)) throw new Error('Malformed row');
  return candidate as T;
};
const fromChangedFile = (value: Record<string, unknown>) => ({
  path: string(value.path),
  additions: number(value.additions),
  deletions: number(value.deletions),
  status: string(value.status),
  patch: nullableString(value.patch),
  rawUrl: nullableString(value.rawUrl),
});
const fromCommit = (value: Record<string, unknown>) => ({
  sha: string(value.sha),
  message: string(value.message),
  author: string(value.author),
  authoredAt: isoToDate(value.authoredAt),
});
const fromMergeStatus = (
  value: Record<string, unknown>,
): PullRequestMergeStatus => ({
  isConflicted: boolean(value.isConflicted),
  mergeableStatus: oneOf(value.mergeableStatus, MERGEABLE_STATUSES),
  isPassedAllCiJob: boolean(value.isPassedAllCiJob),
  isCiStateSuccess: boolean(value.isCiStateSuccess),
  isBranchOutOfDate: boolean(value.isBranchOutOfDate),
  missingRequiredCheckNames: strings(value.missingRequiredCheckNames),
});
const PROJECT_ITEM_STATES: readonly ProjectItemState[] = [
  'open',
  'closed',
  'merged',
];
const PROJECT_ITEM_STATE_REASONS: readonly ProjectItemStateReason[] = [
  'completed',
  'not_planned',
];
const CROSS_REFERENCE_KINDS: readonly ProjectItemKind[] = [
  'Issue',
  'PullRequest',
];
const MERGEABLE_STATUSES: readonly MergeableStatus[] = [
  'MERGEABLE',
  'CONFLICTING',
  'UNKNOWN',
];

export const toProjectRow = (project: Project): ProjectRow => ({ ...project });
export const fromProjectRow = (row: ProjectRow): Project => {
  const value = record(row);
  const project: Project = {
    pjcode: string(value.pjcode),
    name: string(value.name),
    githubProjectUrl: string(value.githubProjectUrl),
    assigneeLogin:
      value.assigneeLogin === undefined
        ? undefined
        : string(value.assigneeLogin),
    visibleAssigneeLogins:
      value.visibleAssigneeLogins === undefined
        ? undefined
        : strings(value.visibleAssigneeLogins),
    workflowBlockerStoryName:
      value.workflowBlockerStoryName === undefined
        ? undefined
        : nullableString(value.workflowBlockerStoryName),
    statusOptions:
      value.statusOptions === undefined
        ? undefined
        : options(value.statusOptions),
    agentOptions:
      value.agentOptions === undefined
        ? undefined
        : options(value.agentOptions),
  };
  if ('assigneeLogin' in value)
    project.assigneeLogin = string(value.assigneeLogin);
  if ('visibleAssigneeLogins' in value)
    project.visibleAssigneeLogins = strings(value.visibleAssigneeLogins);
  if ('workflowBlockerStoryName' in value)
    project.workflowBlockerStoryName = nullableString(
      value.workflowBlockerStoryName,
    );
  if ('statusOptions' in value)
    project.statusOptions = (
      value.statusOptions as Project['statusOptions']
    )?.map((option) => ({
      name: string(option.name),
      color: string(option.color),
    }));
  if ('agentOptions' in value)
    project.agentOptions = (value.agentOptions as Project['agentOptions'])?.map(
      (option) => ({ name: string(option.name), color: string(option.color) }),
    );
  return project;
};

export const toProjectPreparationLimitListRow = (
  list: ProjectPreparationLimitList,
): ProjectPreparationLimitListRow => ({
  id: 'current',
  projects: list.projects,
  syncedAt: dateToIso(list.syncedAt),
});

export const fromProjectPreparationLimitListRow = (
  row: ProjectPreparationLimitListRow,
): ProjectPreparationLimitList => ({
  projects: row.projects,
  syncedAt: isoToDate(row.syncedAt),
});

export const toStoryRow = (pjcode: string, story: Story): StoryRow => {
  const row = { pjcode, ...story };
  fromStoryRow(row);
  return row;
};
export const fromStoryRow = (row: StoryRow): Story => {
  const value = record(row);
  return {
    storyOptionId: string(value.storyOptionId),
    name: string(value.name),
    color: string(value.color),
    description: string(value.description),
    order: number(value.order),
  };
};

export const toProjectItemRow = (
  pjcode: string,
  item: ProjectItem,
): ProjectItemRow => {
  const { createdAt, ...itemWithoutCreatedAt } = item;
  const row: ProjectItemRow = {
    pjcode,
    ...itemWithoutCreatedAt,
    nextActionDate:
      item.nextActionDate === null ? null : dateToIso(item.nextActionDate),
    updatedAt: dateToIso(item.updatedAt),
  };
  if (createdAt) row.createdAt = dateToIso(createdAt);
  return row;
};
export const fromProjectItemRow = (row: ProjectItemRow): ProjectItem => {
  const value = record(row);
  const item: ProjectItem = {
    projectItemId: string(value.projectItemId),
    kind: oneOf<ProjectItemKind>(value.kind, PROJECT_ITEM_KINDS),
    number: number(value.number),
    title: string(value.title),
    status: nullableString(value.status),
    storyOptionId: nullableString(value.storyOptionId),
    agent: nullableString(value.agent),
    nextActionDate: nullableIsoToDate(value.nextActionDate),
    nextActionHour:
      value.nextActionHour === null ? null : number(value.nextActionHour),
    updatedAt: isoToDate(value.updatedAt),
    isClosed: boolean(value.isClosed),
    assigneeLogins: strings(value.assigneeLogins),
    dependedIssueUrls: strings(value.dependedIssueUrls),
    statusLabelTargetStatus: nullableString(value.statusLabelTargetStatus),
    hasStatusLabelMismatch: boolean(value.hasStatusLabelMismatch),
    repositoryNameWithOwner:
      value.repositoryNameWithOwner === undefined
        ? undefined
        : string(value.repositoryNameWithOwner),
    createdAt:
      value.createdAt === undefined ? undefined : isoToDate(value.createdAt),
    executiveSummary:
      value.executiveSummary === undefined
        ? undefined
        : nullableString(value.executiveSummary),
    boardPosition:
      value.boardPosition === undefined
        ? undefined
        : number(value.boardPosition),
  };
  if ('repositoryNameWithOwner' in value)
    item.repositoryNameWithOwner = string(value.repositoryNameWithOwner);
  if ('createdAt' in value) item.createdAt = isoToDate(value.createdAt);
  if ('executiveSummary' in value)
    item.executiveSummary = nullableString(value.executiveSummary);
  if ('boardPosition' in value)
    item.boardPosition = number(value.boardPosition);
  return item;
};

export const toProjectItemDetailRow = (
  detail: ProjectItemDetail,
): ProjectItemDetailRow => ({
  ...detail,
  updatedAt: dateToIso(detail.updatedAt),
  crossReferences: detail.crossReferences?.map((reference) => ({
    ...reference,
    referencedAt: dateToIso(reference.referencedAt),
  })),
  pullRequest:
    detail.pullRequest === null || detail.pullRequest === undefined
      ? detail.pullRequest
      : {
          ...detail.pullRequest,
          commits: detail.pullRequest.commits.map((commit) => ({
            ...commit,
            authoredAt: dateToIso(commit.authoredAt),
          })),
        },
  relatedPullRequests: detail.relatedPullRequests?.map((pullRequest) => ({
    ...pullRequest,
    createdAt: dateToIso(pullRequest.createdAt),
    commits: pullRequest.commits.map((commit) => ({
      ...commit,
      authoredAt: dateToIso(commit.authoredAt),
    })),
  })),
});
export const fromProjectItemDetailRow = (
  row: ProjectItemDetailRow | Record<string, unknown>,
): ProjectItemDetail => {
  const value = record(row);
  const pullRequest = value.pullRequest;
  const relatedPullRequests = value.relatedPullRequests;
  return {
    projectItemId: string(value.projectItemId),
    body: string(value.body),
    updatedAt: isoToDate(value.updatedAt),
    url: value.url === undefined ? undefined : string(value.url),
    title: value.title === undefined ? undefined : string(value.title),
    labels: value.labels === undefined ? undefined : strings(value.labels),
    state:
      value.state === undefined
        ? undefined
        : oneOf(value.state, PROJECT_ITEM_STATES),
    stateReason:
      value.stateReason === undefined
        ? undefined
        : value.stateReason === null
          ? null
          : oneOf(value.stateReason, PROJECT_ITEM_STATE_REASONS),
    crossReferences:
      value.crossReferences === undefined
        ? undefined
        : (() => {
            if (!Array.isArray(value.crossReferences))
              throw new Error('Malformed row');
            return value.crossReferences.map((entry) => {
              const reference = record(entry);
              const referenceSource = record(reference.source);
              return {
                referencedAt: isoToDate(reference.referencedAt),
                source: {
                  kind: oneOf(referenceSource.kind, CROSS_REFERENCE_KINDS),
                  repositoryNameWithOwner: string(
                    referenceSource.repositoryNameWithOwner,
                  ),
                  number: number(referenceSource.number),
                  title: string(referenceSource.title),
                  state: oneOf(referenceSource.state, PROJECT_ITEM_STATES),
                  stateReason:
                    referenceSource.stateReason === null
                      ? null
                      : oneOf(
                          referenceSource.stateReason,
                          PROJECT_ITEM_STATE_REASONS,
                        ),
                  url: string(referenceSource.url),
                },
              };
            });
          })(),
    pullRequest:
      pullRequest === undefined
        ? undefined
        : pullRequest === null
          ? null
          : (() => {
              const value = record(pullRequest);
              const mergeStatus = value.mergeStatus;
              const commits = value.commits;
              const files = value.files;
              if (!Array.isArray(commits) || !Array.isArray(files))
                throw new Error('Malformed row');
              return {
                mergeStatus:
                  mergeStatus === null
                    ? null
                    : fromMergeStatus(record(mergeStatus)),
                files: files.map((entry) => fromChangedFile(record(entry))),
                commits: commits.map((entry) => fromCommit(record(entry))),
              };
            })(),
    relatedPullRequests:
      relatedPullRequests === undefined
        ? undefined
        : (() => {
            if (!Array.isArray(relatedPullRequests))
              throw new Error('Malformed row');
            return relatedPullRequests.map((entry) => {
              const value = record(entry);
              const commits = value.commits;
              const files = value.files;
              if (!Array.isArray(commits) || !Array.isArray(files))
                throw new Error('Malformed row');
              const summary = value.summary;
              return {
                url: string(value.url),
                branchName: nullableString(value.branchName),
                createdAt: isoToDate(value.createdAt),
                isDraft: boolean(value.isDraft),
                isResolvedAllReviewComments: boolean(
                  value.isResolvedAllReviewComments,
                ),
                isCiStatusAvailable: boolean(value.isCiStatusAvailable),
                mergeStatus: fromMergeStatus(record(value.mergeStatus)),
                summary:
                  summary === null
                    ? null
                    : (() => {
                        const summaryValue = record(summary);
                        return {
                          title: string(summaryValue.title),
                          body: string(summaryValue.body),
                          additions: number(summaryValue.additions),
                          deletions: number(summaryValue.deletions),
                          changedFiles: number(summaryValue.changedFiles),
                        };
                      })(),
                files: files.map((file) => fromChangedFile(record(file))),
                commits: commits.map((commit) => fromCommit(record(commit))),
              };
            });
          })(),
  };
};

export const toCommentRow = (comment: Comment): CommentRow => ({
  ...comment,
  createdAt: dateToIso(comment.createdAt),
});
export const fromCommentRow = (row: CommentRow): Comment => {
  const value = record(row);
  return {
    commentId: string(value.commentId),
    projectItemId: string(value.projectItemId),
    author: string(value.author),
    body: string(value.body),
    createdAt: isoToDate(value.createdAt),
  };
};

export const toPendingOperationRow = (
  pjcode: string,
  operation: PendingOperationValueOperation,
): PendingOperationRow => ({
  pjcode,
  operationId: operation.operationId,
  kind: operation.kind,
  projectItemId: operation.projectItemId,
  valueJson: JSON.stringify(
    { kind: operation.kind, ...operation.value },
    (_key, value: unknown) =>
      value instanceof Date ? dateToIso(value) : value,
  ),
  state: operation.state,
  attemptCount: operation.attemptCount,
  rejectionReason: operation.rejectionReason,
  ...(operation.rejectedAt === undefined
    ? {}
    : {
        rejectedAt:
          operation.rejectedAt === null
            ? null
            : dateToIso(operation.rejectedAt),
      }),
  createdAt: dateToIso(operation.createdAt),
});
export const fromPendingOperationRow = (
  row: PendingOperationRow,
): PendingOperationValueOperation => {
  const value = record(row);
  const kind = oneOf<(typeof PENDING_OPERATION_VALUE_KINDS)[number]>(
    value.kind,
    PENDING_OPERATION_VALUE_KINDS,
  );
  const state = oneOf<PendingOperationState>(
    value.state,
    PENDING_OPERATION_STATES,
  );
  let operationValue: unknown;
  try {
    operationValue = JSON.parse(string(value.valueJson));
  } catch {
    throw new Error('Malformed row');
  }
  const operationValueRecord = record(operationValue);
  if (string(operationValueRecord.kind) !== kind)
    throw new Error('Malformed row');
  return {
    operationId: string(value.operationId),
    kind,
    projectItemId: (() => {
      const projectItemId = value.projectItemId;
      const isProjectTargeted = PROJECT_TARGETED_PENDING_OPERATION_KINDS.some(
        (candidate) => candidate === kind,
      );
      if (projectItemId === null) {
        if (!isProjectTargeted) throw new Error('Malformed row');
        return null;
      }
      return string(projectItemId);
    })(),
    value: Object.fromEntries(
      Object.entries(operationValueRecord).filter(([key]) => key !== 'kind'),
    ) as Omit<PendingOperationValue, 'kind'>,
    state,
    attemptCount: number(value.attemptCount),
    rejectionReason: nullableString(value.rejectionReason),
    ...(value.rejectedAt === undefined
      ? {}
      : { rejectedAt: nullableIsoToDate(value.rejectedAt) }),
    createdAt: isoToDate(value.createdAt),
  } as PendingOperationValueOperation;
};

export const toSyncCursorRow = (cursor: SyncCursor): SyncCursorRow => ({
  ...cursor,
  lastFullSyncAt:
    cursor.lastFullSyncAt === null ? null : dateToIso(cursor.lastFullSyncAt),
});
export const fromSyncCursorRow = (row: SyncCursorRow): SyncCursor => {
  const value = record(row);
  return {
    pjcode: string(value.pjcode),
    revision: number(value.revision),
    lastFullSyncAt: nullableIsoToDate(value.lastFullSyncAt),
  };
};

export const toScreenSnapshotRow = (screen: ScreenData): ScreenSnapshotRow => {
  const stories = new Array<StoryRow>(screen.stories.length);
  for (let index = 0; index < screen.stories.length; index += 1)
    stories[index] = toStoryRow(screen.project.pjcode, screen.stories[index]);
  const items = new Array<ProjectItemRow>(screen.items.length);
  for (let index = 0; index < screen.items.length; index += 1)
    items[index] = toProjectItemRow(screen.project.pjcode, screen.items[index]);
  const row: ScreenSnapshotRow = {
    screenUrl: screen.snapshot.screenUrl,
    rejectedOperationCount: screen.rejectedOperationCount,
    snapshot: {
      ...screen.snapshot,
      pinnedAt: dateToIso(screen.snapshot.pinnedAt),
    },
    project: toProjectRow(screen.project),
    stories,
    items,
  };
  if (screen.itemDetail)
    row.itemDetail = {
      projectItemId: screen.itemDetail.projectItemId,
      detail:
        screen.itemDetail.detail === null
          ? null
          : toProjectItemDetailRow(screen.itemDetail.detail),
      comments: screen.itemDetail.comments.map(toCommentRow),
    };
  return row;
};
export const fromScreenSnapshotRow = (row: ScreenSnapshotRow): ScreenData => {
  const value = record(row);
  const snapshot = record(value.snapshot);
  const stories = value.stories;
  const items = value.items;
  if (!Array.isArray(stories) || !Array.isArray(items))
    throw new Error('Malformed row');
  const screen: ScreenData = {
    snapshot: {
      screenUrl: string(snapshot.screenUrl),
      revision: number(snapshot.revision),
      pinnedAt: isoToDate(snapshot.pinnedAt),
    },
    project: fromProjectRow(record(value.project) as ProjectRow),
    stories: stories.map((entry) => fromStoryRow(record(entry) as StoryRow)),
    items: items.map((entry) =>
      fromProjectItemRow(record(entry) as ProjectItemRow),
    ),
    rejectedOperationCount: number(value.rejectedOperationCount),
  };
  if (value.itemDetail !== undefined) {
    const itemDetail = record(value.itemDetail);
    const comments = itemDetail.comments;
    if (!Array.isArray(comments)) throw new Error('Malformed row');
    const detail = itemDetail.detail;
    screen.itemDetail = {
      projectItemId: string(itemDetail.projectItemId),
      detail: detail === null ? null : fromProjectItemDetailRow(record(detail)),
      comments: comments.map((entry) =>
        fromCommentRow({
          commentId: string(record(entry).commentId),
          projectItemId: string(record(entry).projectItemId),
          author: string(record(entry).author),
          body: string(record(entry).body),
          createdAt: string(record(entry).createdAt),
        }),
      ),
    };
  }
  return screen;
};
