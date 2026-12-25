import type { Comment } from '../../domain/Comment';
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
import type { ScreenSnapshot } from '../../domain/ScreenSnapshot';
import type { Story } from '../../domain/Story';
import type { SyncCursor } from '../../domain/SyncCursor';
import type { PendingOperationValueOperation } from '../../usecase/adapter-interface/localPendingOperationRepository';
import type { ScreenData } from '../../usecase/screenData';

export type ProjectRow = Project;
export type StoryRow = { pjcode: string; [key: string]: unknown };
export type ProjectItemRow = Omit<
  ProjectItem,
  'nextActionDate' | 'updatedAt'
> & {
  pjcode: string;
  nextActionDate: string | null;
  updatedAt: string;
};
export type ProjectItemDetailRow = Omit<ProjectItemDetail, 'updatedAt'> & {
  updatedAt: string;
};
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
const oneOf = <T extends string>(value: unknown, values: readonly T[]): T => {
  const candidate = string(value);
  if (!values.includes(candidate as T)) throw new Error('Malformed row');
  return candidate as T;
};

export const toProjectRow = (project: Project): ProjectRow => ({ ...project });
export const fromProjectRow = (row: ProjectRow): Project => {
  const value = record(row);
  return {
    pjcode: string(value.pjcode),
    name: string(value.name),
    githubProjectUrl: string(value.githubProjectUrl),
  };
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
): ProjectItemRow => ({
  pjcode,
  ...item,
  nextActionDate:
    item.nextActionDate === null ? null : dateToIso(item.nextActionDate),
  updatedAt: dateToIso(item.updatedAt),
});
export const fromProjectItemRow = (row: ProjectItemRow): ProjectItem => {
  const value = record(row);
  return {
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
  };
};

export const toProjectItemDetailRow = (
  detail: ProjectItemDetail,
): ProjectItemDetailRow => ({
  ...detail,
  updatedAt: dateToIso(detail.updatedAt),
});
export const fromProjectItemDetailRow = (
  row: ProjectItemDetailRow,
): ProjectItemDetail => {
  const value = record(row);
  return {
    projectItemId: string(value.projectItemId),
    body: string(value.body),
    updatedAt: isoToDate(value.updatedAt),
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
  };
  if (value.itemDetail !== undefined) {
    const itemDetail = record(value.itemDetail);
    const comments = itemDetail.comments;
    if (!Array.isArray(comments)) throw new Error('Malformed row');
    const detail = itemDetail.detail;
    screen.itemDetail = {
      projectItemId: string(itemDetail.projectItemId),
      detail:
        detail === null
          ? null
          : fromProjectItemDetailRow({
              projectItemId: string(record(detail).projectItemId),
              body: string(record(detail).body),
              updatedAt: string(record(detail).updatedAt),
            }),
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
