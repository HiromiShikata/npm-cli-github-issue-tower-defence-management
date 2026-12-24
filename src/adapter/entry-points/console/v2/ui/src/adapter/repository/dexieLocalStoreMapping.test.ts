import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { Comment } from '../../domain/Comment';
import type { PendingOperation } from '../../domain/PendingOperation';
import { PENDING_OPERATION_KINDS } from '../../domain/PendingOperation';
import type { Project } from '../../domain/Project';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';
import type { Story } from '../../domain/Story';
import type { SyncCursor } from '../../domain/SyncCursor';
import type { ScreenData } from '../../usecase/screenData';
import {
  fromCommentRow,
  fromPendingOperationRow,
  fromProjectItemDetailRow,
  fromProjectItemRow,
  fromProjectRow,
  fromScreenSnapshotRow,
  fromStoryRow,
  fromSyncCursorRow,
  rememberProjectItemRows,
  toCommentRow,
  toPendingOperationRow,
  toProjectItemDetailRow,
  toProjectItemRow,
  toProjectRow,
  toScreenSnapshotRow,
  toStoryRow,
  toSyncCursorRow,
} from './dexieLocalStoreMapping';

const date = new Date('2026-12-24T12:34:56.789Z');
const project: Project = {
  pjcode: 'project-a',
  name: 'Project A',
  githubProjectUrl: 'https://github.com/example/project-a',
};
const story: Story = {
  storyOptionId: 'story-a',
  name: 'Story A',
  color: 'BLUE',
  description: 'Description',
  order: 2,
};
const item: ProjectItem = {
  projectItemId: 'item-a',
  kind: 'Issue',
  number: 42,
  title: 'A project item',
  status: 'Preparation',
  storyOptionId: 'story-a',
  agent: 'agent-a',
  nextActionDate: date,
  nextActionHour: 10,
  updatedAt: date,
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: ['https://github.com/example/project-a/issues/1'],
  statusLabelTargetStatus: 'Preparation',
  hasStatusLabelMismatch: true,
};
const detail: ProjectItemDetail = {
  projectItemId: 'item-a',
  body: 'Body',
  updatedAt: date,
};
const comment: Comment = {
  commentId: 'comment-a',
  projectItemId: 'item-a',
  author: 'owner',
  body: 'Comment',
  createdAt: date,
};
const cursor: SyncCursor = {
  pjcode: 'project-a',
  revision: 7,
  lastFullSyncAt: date,
};
const screen: ScreenData = {
  snapshot: { screenUrl: '/projects/project-a', revision: 7, pinnedAt: date },
  project,
  stories: [story],
  items: [item],
  rejectedOperationCount: 0,
};

const pendingOperationForKind = (
  kind: (typeof PENDING_OPERATION_KINDS)[number],
): PendingOperation => {
  const changes: Record<
    (typeof PENDING_OPERATION_KINDS)[number],
    PendingOperation['change']
  > = {
    Review: { field: 'none' },
    SetNextActionDate: { field: 'nextActionDate', nextActionDate: date },
    SetStory: { field: 'storyOptionId', storyOptionId: 'story-a' },
    SetAgent: { field: 'agent', agent: 'agent-a' },
    SetStatus: { field: 'status', status: 'Preparation' },
    SetInTmuxByHuman: { field: 'status', status: 'In Tmux by human' },
    Close: { field: 'isClosed', isClosed: true },
    OkAndAwaitingWorkspace: { field: 'status', status: 'Awaiting Workspace' },
    DeleteAllComments: { field: 'none' },
    DeleteStory: { field: 'storyOptionId', storyOptionId: null },
    SetDependedIssueUrl: { field: 'dependedIssueUrls', dependedIssueUrls: [] },
  };
  return {
    operationId: `operation-${kind}`,
    kind,
    projectItemId: 'item-a',
    change: changes[kind],
    state: 'Queued',
    attemptCount: 2,
    rejectionReason: null,
    createdAt: date,
  } as PendingOperation;
};

const expectUtcIsoDates = (value: unknown, key = ''): void => {
  if (
    typeof value === 'string' &&
    (key.endsWith('At') || key.endsWith('Date'))
  ) {
    expect(value).toBe(new Date(value).toISOString());
    return;
  }
  if (typeof value === 'string' && key === 'changeJson') {
    expectUtcIsoDates(JSON.parse(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) expectUtcIsoDates(entry);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [entryKey, entryValue] of Object.entries(value)) {
      expectUtcIsoDates(entryValue, entryKey);
    }
  }
};

describe('dexieLocalStoreMapping', () => {
  it('round-trips every domain mapping function', () => {
    const cases = [
      ['project', () => fromProjectRow(toProjectRow(project)), project],
      ['story', () => fromStoryRow(toStoryRow('project-a', story)), story],
      [
        'project item',
        () => fromProjectItemRow(toProjectItemRow('project-a', item)),
        item,
      ],
      [
        'project item detail',
        () => fromProjectItemDetailRow(toProjectItemDetailRow(detail)),
        detail,
      ],
      ['comment', () => fromCommentRow(toCommentRow(comment)), comment],
      ['sync cursor', () => fromSyncCursorRow(toSyncCursorRow(cursor)), cursor],
      [
        'screen snapshot',
        () => fromScreenSnapshotRow(toScreenSnapshotRow(screen)),
        screen,
      ],
    ] as const;
    for (const [, roundTrip, expected] of cases)
      expect(roundTrip()).toEqual(expected);
  });

  it('maps in-place item edits after an earlier screen snapshot mapping', () => {
    const testScreen: ScreenData = { ...screen, items: [{ ...item }] };
    rememberProjectItemRows(testScreen.items, [
      toProjectItemRow('project-a', testScreen.items[0]),
    ]);
    toScreenSnapshotRow(testScreen);
    testScreen.items[0].status = 'Done';

    const restored = fromScreenSnapshotRow(toScreenSnapshotRow(testScreen));

    expect(restored.items[0].status).toBe('Done');
  });

  it('round-trips every pending operation kind with Date fields preserved', () => {
    for (const kind of PENDING_OPERATION_KINDS) {
      const operation = pendingOperationForKind(kind);
      const restored = fromPendingOperationRow(
        toPendingOperationRow('project-a', operation),
      );
      expect(restored).toEqual(operation);
      expect(restored.createdAt).toEqual(date);
      if (restored.change?.field === 'nextActionDate')
        expect(restored.change.nextActionDate).toEqual(date);
    }
  });

  it('stores every mapped date as a UTC ISO string', () => {
    const rows = [
      toStoryRow('project-a', story),
      toProjectItemRow('project-a', item),
      toProjectItemDetailRow(detail),
      toCommentRow(comment),
      toPendingOperationRow(
        'project-a',
        pendingOperationForKind('SetNextActionDate'),
      ),
      toSyncCursorRow(cursor),
      toScreenSnapshotRow(screen),
    ];
    for (const row of rows) expectUtcIsoDates(row);
  });

  it('throws when any from mapping receives an unmappable row', () => {
    const malformedRows = [
      () => fromProjectRow({} as Parameters<typeof fromProjectRow>[0]),
      () =>
        fromStoryRow({
          pjcode: 'project-a',
          storyOptionId: 'story-a',
          kind: 'unknown',
        } as Parameters<typeof fromStoryRow>[0]),
      () =>
        fromProjectItemRow({
          pjcode: 'project-a',
          projectItemId: 'item-a',
          updatedAt: 'not-a-date',
        } as Parameters<typeof fromProjectItemRow>[0]),
      () =>
        fromProjectItemDetailRow({
          projectItemId: 'item-a',
          updatedAt: 'not-a-date',
        } as Parameters<typeof fromProjectItemDetailRow>[0]),
      () =>
        fromCommentRow({
          commentId: 'comment-a',
          projectItemId: 'item-a',
          createdAt: 'not-a-date',
        } as Parameters<typeof fromCommentRow>[0]),
      () =>
        fromPendingOperationRow({
          pjcode: 'project-a',
          operationId: 'operation-a',
          kind: 'unknown',
          createdAt: 'not-a-date',
        } as Parameters<typeof fromPendingOperationRow>[0]),
      () =>
        fromSyncCursorRow({
          pjcode: 'project-a',
          lastFullSyncAt: 'not-a-date',
        } as Parameters<typeof fromSyncCursorRow>[0]),
      () =>
        fromScreenSnapshotRow({
          screenUrl: '/projects/project-a',
          pinnedAt: 'not-a-date',
          rejectedOperationCount: 0,
        } as Parameters<typeof fromScreenSnapshotRow>[0]),
    ];
    for (const malformedRow of malformedRows)
      expect(malformedRow).toThrow(Error);
  });
});
