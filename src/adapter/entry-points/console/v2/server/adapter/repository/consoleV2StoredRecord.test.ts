import {
  ConsoleV2StoredRecordError,
  isConsoleChangeLog,
  isConsoleOperationLedger,
  isConsoleProjectItemList,
  parseStoredRecordJson,
} from './consoleV2StoredRecord';
import {
  consoleOperationKinds,
  consoleOperationKindTargetsProject,
  consoleOperationRejectionReasons,
  consoleOperationValueParse,
  type ConsoleOperationKindName,
  type ConsoleOperationValue,
} from '../../domain/consoleOperation';

const parsedApproveAndMergeValue = (
  displayedHeadSha: string,
): ConsoleOperationValue => {
  const parsed = consoleOperationValueParse({
    kind: 'Review',
    reviewAction: 'approveAndMerge',
    commentBody: null,
    displayedHeadSha,
  });
  if (parsed.kind !== 'parsed') {
    throw new Error(
      'an approveAndMerge with a 40-character head SHA must parse',
    );
  }
  return parsed.value;
};

const operationValueByKind: Record<
  ConsoleOperationKindName,
  ConsoleOperationValue
> = {
  Status: { kind: 'Status', statusName: 'Preparation', commentBody: null },
  Story: { kind: 'Story', storyOptionId: null },
  DeleteStory: { kind: 'DeleteStory', storyOptionId: 'story-1' },
  Agent: { kind: 'Agent', agentOptionId: 'agent-1' },
  NextActionDate: { kind: 'NextActionDate', nextActionDate: null },
  NextActionHour: { kind: 'NextActionHour', nextActionHour: null },
  DependedIssue: { kind: 'DependedIssue', dependedIssueUrls: [] },
  InTmuxByHuman: { kind: 'InTmuxByHuman' },
  Close: { kind: 'Close', isClosed: false },
  Review: parsedApproveAndMergeValue(
    '0123456789abcdef0123456789abcdef01234567',
  ),
  Triage: { kind: 'Triage', triageAction: 'unnecessary', commentBody: null },
  ClientDiagnosticsBatch: {
    kind: 'ClientDiagnosticsBatch',
    events: [
      {
        type: 'mount_snapshot',
        at: '2026-12-24T00:00:00.000Z',
        pageLoadId: 'page-load-1',
        bundleVersion: 'bundle-1',
      },
    ],
  },
  Comment: { kind: 'Comment', commentBody: 'comment' },
  DeleteAllComments: { kind: 'DeleteAllComments' },
  IssueRename: { kind: 'IssueRename', newTitle: 'title' },
  IssueBodyUpdate: { kind: 'IssueBodyUpdate', body: 'body' },
  IssueCommentBodyUpdate: {
    kind: 'IssueCommentBodyUpdate',
    commentId: 'comment-1',
    body: 'body',
  },
  ReviewComment: {
    kind: 'ReviewComment',
    path: 'file.ts',
    line: 1,
    side: 'RIGHT',
    body: 'review',
  },
  AttachmentUpload: {
    kind: 'AttachmentUpload',
    fileName: 'file.txt',
    contentBase64: 'YQ==',
  },
  StoryAdd: { kind: 'StoryAdd', storyName: 'story', color: 'blue' },
  StoryRename: {
    kind: 'StoryRename',
    storyOptionId: 'story-1',
    newName: 'new',
  },
  StoryColor: { kind: 'StoryColor', storyOptionId: 'story-1', newColor: 'red' },
  StoryDescription: {
    kind: 'StoryDescription',
    storyOptionId: 'story-1',
    description: 'description',
  },
  StoryReorder: {
    kind: 'StoryReorder',
    storyOptionId: 'story-1',
    direction: 'up',
    targetStoryOptionId: null,
  },
  StorySortByColor: { kind: 'StorySortByColor' },
  CreateIssue: {
    kind: 'CreateIssue',
    nameWithOwner: 'owner/repository',
    title: 'title',
    body: 'body',
    storyName: null,
    agentOptionId: null,
    referenceUrl: null,
  },
  CreateWorkflowIssue: {
    kind: 'CreateWorkflowIssue',
    nameWithOwner: 'owner/repository',
    title: 'title',
    body: 'body',
  },
  CreateTaskStatus: {
    kind: 'CreateTaskStatus',
    nameWithOwner: 'owner/repository',
    title: 'title',
  },
  Timer: { kind: 'Timer', durationSeconds: null },
  TimerSettings: {
    kind: 'TimerSettings',
    timerMode: false,
    projectMinutes: {},
  },
  ProjectMaximumPreparingIssues: {
    kind: 'ProjectMaximumPreparingIssues',
    maximumPreparingIssuesCount: 1,
  },
};

const projectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Title',
  status: 'Todo',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: '2026-12-24T00:00:00.000Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const changeLog = {
  projectCode: 'UMINO-1',
  retainedEntryLimit: 2,
  latestRevision: 1,
  entries: [
    { revision: 1, change: { kind: 'upsert', projectItem } },
    {
      revision: 2,
      change: { kind: 'delete', projectItemId: 'item-2' },
    },
  ],
};

const changeLogWithProjectChange = {
  ...changeLog,
  entries: [
    {
      revision: 1,
      change: {
        kind: 'upsertProject' as const,
        project: {
          pjcode: 'UMINO-1',
          name: 'Project',
          githubProjectUrl: 'https://github.com/users/owner/projects/1',
        },
      },
    },
  ],
};

const operationLedger = {
  entries: [
    {
      operation: {
        operationId: 'operation-1',
        kind: 'Status',
        value: { kind: 'Status', statusName: 'Preparation', commentBody: null },
        projectItemId: 'item-1',
      },
      outcome: {
        kind: 'rejected',
        reason: 'projectItemNotFound',
      },
    },
  ],
};

describe('parseStoredRecordJson', () => {
  it('parses valid JSON', () => {
    expect(
      parseStoredRecordJson('/tmp/record.json', JSON.stringify(changeLog)),
    ).toEqual(changeLog);
  });

  it('maps invalid JSON to ConsoleV2StoredRecordError with the file path', () => {
    expect(() => parseStoredRecordJson('/tmp/record.json', '{')).toThrow(
      ConsoleV2StoredRecordError,
    );
    try {
      parseStoredRecordJson('/tmp/record.json', '{');
    } catch (thrown: unknown) {
      expect(thrown).toBeInstanceOf(ConsoleV2StoredRecordError);
      expect(thrown).toMatchObject({ filePath: '/tmp/record.json' });
    }
  });
});

describe('stored record guards', () => {
  it('accepts valid change logs, ledgers, and project item lists', () => {
    expect(isConsoleChangeLog(changeLog)).toBe(true);
    expect(isConsoleChangeLog(changeLogWithProjectChange)).toBe(true);
    expect(isConsoleOperationLedger(operationLedger)).toBe(true);
    expect(isConsoleProjectItemList([projectItem])).toBe(true);
  });

  it('accepts an applying ledger outcome', () => {
    const applyingLedger = {
      ...operationLedger,
      entries: operationLedger.entries.map((entry) => ({
        ...entry,
        outcome: { kind: 'applying' as const },
      })),
    };
    expect(isConsoleOperationLedger(applyingLedger)).toBe(true);
  });

  it.each([
    'projectItemClosedElsewhere',
    'projectItemNotFound',
    'projectNotConfigured',
    'operationValueInvalid',
    'storyFieldMissing',
    'storyOptionNotFound',
    'storyMoveNotPossible',
    'workflowManagementStoryNotDeletable',
  ])('accepts rejected ledgers with reason %s', (reason) => {
    expect(
      isConsoleOperationLedger({
        entries: [
          {
            operation: {
              operationId: `operation-${reason}`,
              kind: 'StoryAdd',
              value: operationValueByKind.StoryAdd,
              projectItemId: null,
            },
            outcome: { kind: 'rejected', reason },
          },
        ],
      }),
    ).toBe(true);
  });

  it('rejects schema mismatches', () => {
    const cases: unknown[] = [
      { ...changeLog, retainedEntryLimit: 0 },
      {
        ...changeLog,
        entries: [{ revision: 0, change: changeLog.entries[0].change }],
      },
      {
        ...operationLedger,
        entries: [
          {
            ...operationLedger.entries[0],
            operation: {
              ...operationLedger.entries[0].operation,
              kind: 'Unknown',
            },
          },
        ],
      },
      [{ ...projectItem, kind: 'Unknown' }],
      [{ ...projectItem, number: 1.5 }],
    ];

    expect(isConsoleChangeLog(cases[0])).toBe(false);
    expect(isConsoleChangeLog(cases[1])).toBe(false);
    expect(isConsoleOperationLedger(cases[2])).toBe(false);
    expect(isConsoleProjectItemList(cases[3])).toBe(false);
    expect(isConsoleProjectItemList(cases[4])).toBe(false);
  });

  it('accepts null project item IDs only for project-targeting operations', () => {
    for (const kind of consoleOperationKinds) {
      const ledger = {
        entries: [
          {
            operation: {
              operationId: `operation-${kind}`,
              kind,
              value: operationValueByKind[kind],
              projectItemId: null,
            },
            outcome: { kind: 'applied' },
          },
        ],
      };

      expect(isConsoleOperationLedger(ledger)).toBe(
        consoleOperationKindTargetsProject(kind),
      );
    }
  });

  it('accepts non-empty project item IDs for every operation and rejects empty strings', () => {
    for (const kind of consoleOperationKinds) {
      const operation = {
        operationId: `operation-${kind}`,
        kind,
        value: operationValueByKind[kind],
        projectItemId: 'item-1',
      };
      const ledger = {
        entries: [{ operation, outcome: { kind: 'applied' } }],
      };

      expect(isConsoleOperationLedger(ledger)).toBe(true);
      expect(
        isConsoleOperationLedger({
          entries: [
            {
              operation: { ...operation, projectItemId: '' },
              outcome: { kind: 'applied' },
            },
          ],
        }),
      ).toBe(false);
    }
  });

  it('accepts every stored operation rejection reason', () => {
    for (const reason of consoleOperationRejectionReasons) {
      expect(
        isConsoleOperationLedger({
          entries: [
            {
              operation: {
                operationId: `operation-${reason}`,
                kind: 'Status',
                value: operationValueByKind.Status,
                projectItemId: 'item-1',
              },
              outcome: { kind: 'rejected', reason },
            },
          ],
        }),
      ).toBe(true);
    }
  });
});
