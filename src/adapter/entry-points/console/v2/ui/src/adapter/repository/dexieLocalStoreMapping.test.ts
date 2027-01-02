import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { isConsoleOperationLedger } from '../../../../server/adapter/repository/consoleV2StoredRecord';
import type { Comment } from '../../domain/Comment';
import {
  PENDING_OPERATION_VALUE_KINDS,
  type PendingOperationValue,
} from '../../domain/PendingOperation';
import type { Project } from '../../domain/Project';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';
import type { Story } from '../../domain/Story';
import type { SyncCursor } from '../../domain/SyncCursor';
import type { PendingOperationValueOperation } from '../../usecase/adapter-interface/localPendingOperationRepository';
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
  issueOperationsEnabled: true,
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
  kind: PendingOperationValue['kind'],
): PendingOperationValueOperation => {
  const values = {
    Status: { statusName: 'Preparation', commentBody: null },
    Story: { storyOptionId: 'story-a' },
    DeleteStory: { storyOptionId: 'story-a' },
    Agent: { agentOptionId: 'agent-a' },
    NextActionDate: { nextActionDate: '2026-12-24T00:00:00.000Z' },
    NextActionHour: { nextActionHour: 10 },
    DependedIssue: { dependedIssueUrls: [], replaceExisting: true },
    InTmuxByHuman: {},
    Close: { isClosed: true, closeReason: 'completed' as const },
    Review: { reviewAction: 'approveAndMerge' as const, commentBody: null },
    Triage: {
      triageAction: 'unnecessary' as const,
      commentBody: null,
      issueCommentBody: null,
    },
    Comment: { commentBody: 'Comment' },
    DeleteAllComments: {},
    IssueRename: { newTitle: 'New title', previousTitle: 'Previous title' },
    IssueBodyUpdate: { body: 'New body', previousBody: 'Previous body' },
    IssueCommentBodyUpdate: {
      commentId: 'comment-a',
      body: 'New body',
      previousBody: 'Previous body',
    },
    ReviewComment: {
      path: 'src/file.ts',
      line: 1,
      side: 'RIGHT' as const,
      body: 'Review',
    },
    AttachmentUpload: { fileName: 'file.txt', contentBase64: 'Zg==' },
    StoryAdd: { storyName: 'Story', color: 'BLUE' },
    StoryRename: { storyOptionId: 'story-a', newName: 'Renamed' },
    StoryColor: { storyOptionId: 'story-a', newColor: 'RED' },
    StoryDescription: { storyOptionId: 'story-a', description: 'Description' },
    StoryReorder: {
      storyOptionId: 'story-a',
      direction: 'down' as const,
      targetStoryOptionId: null,
    },
    StorySortByColor: {},
    CreateIssue: {
      nameWithOwner: 'example/repository',
      title: 'Issue',
      body: 'Body',
      storyName: null,
      agentOptionId: null,
      referenceUrl: null,
    },
    CreateWorkflowIssue: {
      nameWithOwner: 'example/repository',
      title: 'Workflow',
      body: 'Body',
    },
    CreateTaskStatus: { nameWithOwner: 'example/repository', title: 'Status' },
    Timer: { durationSeconds: 60 },
    TimerSettings: { timerMode: true, projectMinutes: { project: 1 } },
    ProjectMaximumPreparingIssues: { maximumPreparingIssuesCount: 3 },
    ClientDiagnosticsBatch: {
      events: [
        {
          type: 'submit_persisted' as const,
          at: '2026-12-24T00:00:00.000Z',
          pageLoadId: 'page-load-1',
          bundleVersion: 'bundle-1',
        },
      ],
    },
  } satisfies Record<PendingOperationValue['kind'], object>;
  const base = {
    operationId: `operation-${kind}`,
    projectItemId: 'item-a',
    state: 'Queued' as const,
    attemptCount: 2,
    rejectionReason: null,
    createdAt: date,
  };
  const operations = {
    Status: { ...base, kind: 'Status' as const, value: values.Status },
    Story: { ...base, kind: 'Story' as const, value: values.Story },
    DeleteStory: {
      ...base,
      kind: 'DeleteStory' as const,
      value: values.DeleteStory,
    },
    Agent: { ...base, kind: 'Agent' as const, value: values.Agent },
    NextActionDate: {
      ...base,
      kind: 'NextActionDate' as const,
      value: values.NextActionDate,
    },
    NextActionHour: {
      ...base,
      kind: 'NextActionHour' as const,
      value: values.NextActionHour,
    },
    DependedIssue: {
      ...base,
      kind: 'DependedIssue' as const,
      value: values.DependedIssue,
    },
    InTmuxByHuman: {
      ...base,
      kind: 'InTmuxByHuman' as const,
      value: values.InTmuxByHuman,
    },
    Close: { ...base, kind: 'Close' as const, value: values.Close },
    Review: { ...base, kind: 'Review' as const, value: values.Review },
    Triage: { ...base, kind: 'Triage' as const, value: values.Triage },
    Comment: { ...base, kind: 'Comment' as const, value: values.Comment },
    DeleteAllComments: {
      ...base,
      kind: 'DeleteAllComments' as const,
      value: values.DeleteAllComments,
    },
    IssueRename: {
      ...base,
      kind: 'IssueRename' as const,
      value: values.IssueRename,
    },
    IssueBodyUpdate: {
      ...base,
      kind: 'IssueBodyUpdate' as const,
      value: values.IssueBodyUpdate,
    },
    IssueCommentBodyUpdate: {
      ...base,
      kind: 'IssueCommentBodyUpdate' as const,
      value: values.IssueCommentBodyUpdate,
    },
    ReviewComment: {
      ...base,
      kind: 'ReviewComment' as const,
      value: values.ReviewComment,
    },
    AttachmentUpload: {
      ...base,
      kind: 'AttachmentUpload' as const,
      value: values.AttachmentUpload,
    },
    StoryAdd: { ...base, kind: 'StoryAdd' as const, value: values.StoryAdd },
    StoryRename: {
      ...base,
      kind: 'StoryRename' as const,
      value: values.StoryRename,
    },
    StoryColor: {
      ...base,
      kind: 'StoryColor' as const,
      value: values.StoryColor,
    },
    StoryDescription: {
      ...base,
      kind: 'StoryDescription' as const,
      value: values.StoryDescription,
    },
    StoryReorder: {
      ...base,
      kind: 'StoryReorder' as const,
      value: values.StoryReorder,
    },
    StorySortByColor: {
      ...base,
      kind: 'StorySortByColor' as const,
      value: values.StorySortByColor,
    },
    CreateIssue: {
      ...base,
      kind: 'CreateIssue' as const,
      value: values.CreateIssue,
    },
    CreateWorkflowIssue: {
      ...base,
      kind: 'CreateWorkflowIssue' as const,
      value: values.CreateWorkflowIssue,
    },
    CreateTaskStatus: {
      ...base,
      kind: 'CreateTaskStatus' as const,
      value: values.CreateTaskStatus,
    },
    Timer: { ...base, kind: 'Timer' as const, value: values.Timer },
    TimerSettings: {
      ...base,
      kind: 'TimerSettings' as const,
      value: values.TimerSettings,
    },
    ProjectMaximumPreparingIssues: {
      ...base,
      kind: 'ProjectMaximumPreparingIssues' as const,
      value: values.ProjectMaximumPreparingIssues,
    },
    ClientDiagnosticsBatch: {
      ...base,
      kind: 'ClientDiagnosticsBatch' as const,
      value: values.ClientDiagnosticsBatch,
    },
  } satisfies {
    [Kind in PendingOperationValue['kind']]: Extract<
      PendingOperationValueOperation,
      { kind: Kind }
    >;
  };
  return operations[kind];
};

const expectUtcIsoDates = (value: unknown, key = ''): void => {
  if (
    typeof value === 'string' &&
    (key.endsWith('At') || key.endsWith('Date'))
  ) {
    expect(value).toBe(new Date(value).toISOString());
    return;
  }
  if (typeof value === 'string' && key === 'valueJson') {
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
    for (const kind of PENDING_OPERATION_VALUE_KINDS) {
      const operation = pendingOperationForKind(kind);
      const restored = fromPendingOperationRow(
        toPendingOperationRow('project-a', operation),
      );
      expect(restored).toEqual(operation);
      expect(restored.createdAt).toEqual(date);
      expect(restored.value).toEqual(operation.value);
    }
  });

  it('round-trips a project-targeted operation with a null project item id', () => {
    const operation: PendingOperationValueOperation = {
      operationId: 'project-operation',
      kind: 'ProjectMaximumPreparingIssues',
      projectItemId: null,
      value: { maximumPreparingIssuesCount: 4 },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: date,
    };

    expect(
      fromPendingOperationRow(toPendingOperationRow('project-a', operation)),
    ).toEqual(operation);
  });

  it('maps every client operation to the server ledger value shape', () => {
    for (const kind of PENDING_OPERATION_VALUE_KINDS) {
      const operation = pendingOperationForKind(kind);
      const row = toPendingOperationRow('project-a', operation);
      const ledger = {
        entries: [
          {
            operation: {
              operationId: operation.operationId,
              kind: operation.kind,
              projectItemId: operation.projectItemId,
              value: JSON.parse(row.valueJson ?? ''),
            },
            outcome: { kind: 'applied' as const },
          },
        ],
      };

      expect(isConsoleOperationLedger(ledger)).toBe(true);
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
        pendingOperationForKind('NextActionDate'),
      ),
      toSyncCursorRow(cursor),
      toScreenSnapshotRow(screen),
    ];
    for (const row of rows) expectUtcIsoDates(row);
  });

  it('round-trips rejectedAt as an ISO string only for Rejected operations', () => {
    const rejectedAt = new Date('2026-12-24T01:02:03.456Z');
    const cases = [
      {
        operation: {
          ...pendingOperationForKind('Status'),
          state: 'Rejected' as const,
          rejectionReason: 'invalid status',
          rejectedAt,
        },
        expectedRow: rejectedAt.toISOString(),
      },
      {
        operation: {
          ...pendingOperationForKind('Status'),
          state: 'Queued' as const,
          rejectedAt: null,
        },
        expectedRow: null,
      },
    ];
    for (const testCase of cases) {
      const row = toPendingOperationRow(
        'project-a',
        testCase.operation as PendingOperationValueOperation,
      ) as Parameters<typeof fromPendingOperationRow>[0] & {
        rejectedAt: string | null;
      };
      expect(row.rejectedAt).toBe(testCase.expectedRow);
      expect(fromPendingOperationRow(row)).toEqual(testCase.operation);
    }
  });

  it('round-trips optional project and item members including absent members', () => {
    const extendedProject: Project = {
      ...project,
      assigneeLogin: 'owner',
      visibleAssigneeLogins: ['owner', 'reviewer'],
      workflowBlockerStoryName: 'Blocked',
      statusOptions: [{ name: 'Awaiting Workspace', color: 'GREEN' }],
      agentOptions: [{ name: 'agent-a', color: 'BLUE' }],
    };
    const extendedItem: ProjectItem = {
      ...item,
      repositoryNameWithOwner: 'example/project-a',
      createdAt: date,
      executiveSummary: 'Summary',
      boardPosition: 3,
    };

    expect(fromProjectRow(toProjectRow(extendedProject))).toEqual(
      extendedProject,
    );
    expect(
      fromProjectItemRow(toProjectItemRow('project-a', extendedItem)),
    ).toEqual(extendedItem);
    expect(fromProjectRow(toProjectRow(project)).assigneeLogin).toBeUndefined();
    expect(
      fromProjectItemRow(toProjectItemRow('project-a', item)).createdAt,
    ).toBeUndefined();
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
        fromPendingOperationRow({
          pjcode: 'project-a',
          operationId: 'operation-a',
          kind: 'Status',
          projectItemId: 'item-a',
          state: 'Queued',
          attemptCount: 0,
          rejectionReason: null,
          createdAt: date.toISOString(),
        } as Parameters<typeof fromPendingOperationRow>[0]),
      () =>
        fromPendingOperationRow({
          pjcode: 'project-a',
          operationId: 'operation-a',
          kind: 'Status',
          projectItemId: null,
          valueJson: JSON.stringify({
            kind: 'Status',
            statusName: 'Preparation',
            commentBody: null,
          }),
          state: 'Queued',
          attemptCount: 0,
          rejectionReason: null,
          createdAt: date.toISOString(),
        } as Parameters<typeof fromPendingOperationRow>[0]),
      () =>
        fromPendingOperationRow({
          pjcode: 'project-a',
          operationId: 'operation-a',
          kind: 'ProjectMaximumPreparingIssues',
          projectItemId: 1,
          valueJson: JSON.stringify({
            kind: 'ProjectMaximumPreparingIssues',
            maximumPreparingIssuesCount: 4,
          }),
          state: 'Queued',
          attemptCount: 0,
          rejectionReason: null,
          createdAt: date.toISOString(),
        } as Parameters<typeof fromPendingOperationRow>[0]),
      () =>
        fromPendingOperationRow({
          pjcode: 'project-a',
          operationId: 'operation-a',
          kind: 'Status',
          projectItemId: 'item-a',
          valueJson: JSON.stringify({
            kind: 'Story',
            storyOptionId: 'story-a',
          }),
          state: 'Queued',
          attemptCount: 0,
          rejectionReason: null,
          createdAt: date.toISOString(),
        } as Parameters<typeof fromPendingOperationRow>[0]),
      () =>
        fromPendingOperationRow({
          pjcode: 'project-a',
          operationId: 'operation-a',
          kind: 'Status',
          projectItemId: 'item-a',
          valueJson: JSON.stringify([]),
          state: 'Queued',
          attemptCount: 0,
          rejectionReason: null,
          createdAt: date.toISOString(),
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
