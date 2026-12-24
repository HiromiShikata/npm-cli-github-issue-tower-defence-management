import {
  consoleOperationCreate,
  consoleOperationKindParse,
  consoleOperationKinds,
  consoleOperationLedgerRecord,
  consoleOperationOutcomeDecide,
  consoleOperationValueFieldNames,
} from './consoleOperation';
import type {
  ConsoleOperation,
  ConsoleOperationCreation,
  ConsoleOperationLedger,
  ConsoleOperationOutcome,
  ConsoleOperationValue,
  ConsoleProjectItemAvailability,
  ConsoleOperationKind,
  ConsoleOperationKindParseResult,
} from './consoleOperation';

const canonicalOperationValues: ReadonlyArray<ConsoleOperationValue> = [
  { kind: 'Status', statusName: 'In progress', commentBody: null },
  { kind: 'Story', storyOptionId: 'story-option' },
  { kind: 'DeleteStory', storyOptionId: 'story-option' },
  { kind: 'Agent', agentOptionId: 'agent-option' },
  { kind: 'NextActionDate', nextActionDate: null },
  { kind: 'NextActionHour', nextActionHour: null },
  {
    kind: 'DependedIssue',
    dependedIssueUrl: 'https://github.com/example/example/issues/1',
    replaceExisting: true,
  },
  { kind: 'InTmuxByHuman' },
  { kind: 'Close', closeReason: 'completed' },
  { kind: 'Review', reviewAction: 'approveAndMerge', commentBody: null },
  { kind: 'Triage', triageAction: 'snooze1Hour', commentBody: null },
  { kind: 'Comment', commentBody: 'Comment body' },
  { kind: 'DeleteAllComments' },
  { kind: 'IssueRename', newTitle: 'New title' },
  { kind: 'IssueBodyUpdate', body: '' },
  {
    kind: 'IssueCommentBodyUpdate',
    commentId: 'comment-id',
    body: '',
  },
  {
    kind: 'ReviewComment',
    path: 'src/example.ts',
    line: 1,
    side: 'RIGHT',
    body: '',
  },
  {
    kind: 'AttachmentUpload',
    fileName: 'example.txt',
    contentBase64: 'ZmlsZQ==',
  },
  { kind: 'StoryAdd', storyName: 'New story', color: '#123456' },
  {
    kind: 'StoryRename',
    storyOptionId: 'story-option',
    newName: 'Renamed story',
  },
  { kind: 'StoryColor', storyOptionId: 'story-option', newColor: '#654321' },
  { kind: 'StoryDescription', storyOptionId: 'story-option', description: '' },
  {
    kind: 'StoryReorder',
    storyOptionId: 'story-option',
    direction: 'down',
    targetStoryOptionId: null,
  },
  { kind: 'StorySortByColor' },
  {
    kind: 'CreateIssue',
    nameWithOwner: 'example/example',
    title: 'New issue',
    body: '',
    storyName: null,
    agentOptionId: null,
    referenceUrl: null,
  },
  {
    kind: 'CreateWorkflowIssue',
    nameWithOwner: 'example/example',
    title: 'New workflow issue',
    body: '',
  },
  {
    kind: 'CreateTaskStatus',
    nameWithOwner: 'example/example',
    title: 'Task status',
  },
  { kind: 'Timer', durationSeconds: null },
  {
    kind: 'TimerSettings',
    timerMode: true,
    projectMinutes: { pjcode: 25 },
  },
  { kind: 'ProjectMaximumPreparingIssues', maximumPreparingIssuesCount: 6 },
];

describe('consoleOperationKinds', () => {
  it('lists the canonical operation kinds in protocol order', () => {
    expect(consoleOperationKinds).toEqual([
      'Status',
      'Story',
      'DeleteStory',
      'Agent',
      'NextActionDate',
      'NextActionHour',
      'DependedIssue',
      'InTmuxByHuman',
      'Close',
      'Review',
      'Triage',
      'Comment',
      'DeleteAllComments',
      'IssueRename',
      'IssueBodyUpdate',
      'IssueCommentBodyUpdate',
      'ReviewComment',
      'AttachmentUpload',
      'StoryAdd',
      'StoryRename',
      'StoryColor',
      'StoryDescription',
      'StoryReorder',
      'StorySortByColor',
      'CreateIssue',
      'CreateWorkflowIssue',
      'CreateTaskStatus',
      'Timer',
      'TimerSettings',
      'ProjectMaximumPreparingIssues',
    ]);
  });
});

describe('consoleOperationValueFieldNames', () => {
  it('lists value fields without the discriminating kind field', () => {
    const expected = {
      Status: ['statusName', 'commentBody'],
      Story: ['storyOptionId'],
      DeleteStory: ['storyOptionId'],
      Agent: ['agentOptionId'],
      NextActionDate: ['nextActionDate'],
      NextActionHour: ['nextActionHour'],
      DependedIssue: ['dependedIssueUrl', 'replaceExisting'],
      InTmuxByHuman: [],
      Close: ['closeReason'],
      Review: ['reviewAction', 'commentBody'],
      Triage: ['triageAction', 'commentBody'],
      Comment: ['commentBody'],
      DeleteAllComments: [],
      IssueRename: ['newTitle'],
      IssueBodyUpdate: ['body'],
      IssueCommentBodyUpdate: ['commentId', 'body'],
      ReviewComment: ['path', 'line', 'side', 'body'],
      AttachmentUpload: ['fileName', 'contentBase64'],
      StoryAdd: ['storyName', 'color'],
      StoryRename: ['storyOptionId', 'newName'],
      StoryColor: ['storyOptionId', 'newColor'],
      StoryDescription: ['storyOptionId', 'description'],
      StoryReorder: ['storyOptionId', 'direction', 'targetStoryOptionId'],
      StorySortByColor: [],
      CreateIssue: [
        'nameWithOwner',
        'title',
        'body',
        'storyName',
        'agentOptionId',
        'referenceUrl',
      ],
      CreateWorkflowIssue: ['nameWithOwner', 'title', 'body'],
      CreateTaskStatus: ['nameWithOwner', 'title'],
      Timer: ['durationSeconds'],
      TimerSettings: ['timerMode', 'projectMinutes'],
      ProjectMaximumPreparingIssues: ['maximumPreparingIssuesCount'],
    };

    expect(consoleOperationValueFieldNames).toEqual(expected);
  });
});

describe('consoleOperationCreate', () => {
  it('rejects empty identifiers before creating an operation', () => {
    const cases: ReadonlyArray<{
      input: Parameters<typeof consoleOperationCreate>[0];
      expected: ConsoleOperationCreation;
    }> = [
      {
        input: {
          operationId: '',
          projectItemId: '',
          value: { kind: 'Status', statusName: '', commentBody: null },
        },
        expected: { kind: 'emptyOperationId' },
      },
      {
        input: {
          operationId: '  ',
          projectItemId: 'item',
          value: { kind: 'Status', statusName: '', commentBody: null },
        },
        expected: { kind: 'emptyOperationId' },
      },
      {
        input: {
          operationId: 'operation',
          projectItemId: ' ',
          value: { kind: 'Status', statusName: '', commentBody: null },
        },
        expected: { kind: 'emptyProjectItemId' },
      },
      {
        input: {
          operationId: 'operation',
          projectItemId: 'item',
          value: {
            kind: 'Status',
            statusName: 'Status value',
            commentBody: null,
          },
        },
        expected: {
          kind: 'created',
          operation: {
            operationId: 'operation',
            kind: 'Status',
            projectItemId: 'item',
            value: {
              kind: 'Status',
              statusName: 'Status value',
              commentBody: null,
            },
          },
        },
      },
    ];

    for (const testCase of cases) {
      expect(consoleOperationCreate(testCase.input)).toEqual(testCase.expected);
    }
  });

  it('creates every canonical operation with its value unchanged', () => {
    const cases: ReadonlyArray<{
      input: Parameters<typeof consoleOperationCreate>[0];
      expected: ConsoleOperationCreation;
    }> = canonicalOperationValues.map((value, index) => ({
      input: {
        operationId: `operation-${index}`,
        projectItemId: `item-${index}`,
        value,
      },
      expected: {
        kind: 'created',
        operation: {
          operationId: `operation-${index}`,
          kind: value.kind,
          projectItemId: `item-${index}`,
          value,
        },
      },
    }));

    for (const testCase of cases) {
      expect(consoleOperationCreate(testCase.input)).toEqual(testCase.expected);
    }
  });

  it('creates a depended issue operation that clears the dependency', () => {
    const input = {
      operationId: 'operation-clear-depended-issue',
      projectItemId: 'item-clear-depended-issue',
      value: {
        kind: 'DependedIssue' as const,
        dependedIssueUrl: '',
        replaceExisting: true,
      },
    };

    expect(consoleOperationCreate(input)).toEqual({
      kind: 'created',
      operation: { ...input, kind: 'DependedIssue' },
    });
  });

  it('rejects empty required value fields', () => {
    const cases: ReadonlyArray<{
      value: ConsoleOperationValue;
      expected: ConsoleOperationCreation;
    }> = [
      {
        value: { kind: 'Status', statusName: ' ', commentBody: null },
        expected: { kind: 'emptyValueField', field: 'statusName' },
      },
      {
        value: { kind: 'Story', storyOptionId: '' },
        expected: { kind: 'emptyValueField', field: 'storyOptionId' },
      },
      {
        value: { kind: 'DeleteStory', storyOptionId: '' },
        expected: { kind: 'emptyValueField', field: 'storyOptionId' },
      },
      {
        value: { kind: 'Agent', agentOptionId: '  ' },
        expected: { kind: 'emptyValueField', field: 'agentOptionId' },
      },
      {
        value: {
          kind: 'DependedIssue',
          dependedIssueUrl: '',
          replaceExisting: false,
        },
        expected: { kind: 'emptyValueField', field: 'dependedIssueUrl' },
      },
      {
        value: { kind: 'Comment', commentBody: '\t' },
        expected: { kind: 'emptyValueField', field: 'commentBody' },
      },
      {
        value: { kind: 'IssueRename', newTitle: ' ' },
        expected: { kind: 'emptyValueField', field: 'newTitle' },
      },
      {
        value: { kind: 'IssueCommentBodyUpdate', commentId: '', body: '' },
        expected: { kind: 'emptyValueField', field: 'commentId' },
      },
      {
        value: {
          kind: 'ReviewComment',
          path: '  ',
          line: 1,
          side: 'LEFT',
          body: '',
        },
        expected: { kind: 'emptyValueField', field: 'path' },
      },
      {
        value: {
          kind: 'AttachmentUpload',
          fileName: '',
          contentBase64: 'ZmlsZQ==',
        },
        expected: { kind: 'emptyValueField', field: 'fileName' },
      },
      {
        value: { kind: 'StoryAdd', storyName: ' ', color: '#123456' },
        expected: { kind: 'emptyValueField', field: 'storyName' },
      },
      {
        value: {
          kind: 'StoryRename',
          storyOptionId: 'story-option',
          newName: '',
        },
        expected: { kind: 'emptyValueField', field: 'newName' },
      },
      {
        value: { kind: 'StoryColor', storyOptionId: '', newColor: '#123456' },
        expected: { kind: 'emptyValueField', field: 'storyOptionId' },
      },
      {
        value: {
          kind: 'StoryDescription',
          storyOptionId: ' ',
          description: '',
        },
        expected: { kind: 'emptyValueField', field: 'storyOptionId' },
      },
      {
        value: {
          kind: 'StoryReorder',
          storyOptionId: '',
          direction: 'up',
          targetStoryOptionId: null,
        },
        expected: { kind: 'emptyValueField', field: 'storyOptionId' },
      },
      {
        value: {
          kind: 'CreateIssue',
          nameWithOwner: '',
          title: 'Title',
          body: '',
          storyName: null,
          agentOptionId: null,
          referenceUrl: null,
        },
        expected: { kind: 'emptyValueField', field: 'nameWithOwner' },
      },
      {
        value: {
          kind: 'CreateIssue',
          nameWithOwner: 'example/example',
          title: ' ',
          body: '',
          storyName: null,
          agentOptionId: null,
          referenceUrl: null,
        },
        expected: { kind: 'emptyValueField', field: 'title' },
      },
      {
        value: {
          kind: 'CreateWorkflowIssue',
          nameWithOwner: ' ',
          title: 'Title',
          body: '',
        },
        expected: { kind: 'emptyValueField', field: 'nameWithOwner' },
      },
      {
        value: {
          kind: 'CreateWorkflowIssue',
          nameWithOwner: 'example/example',
          title: '',
          body: '',
        },
        expected: { kind: 'emptyValueField', field: 'title' },
      },
      {
        value: { kind: 'CreateTaskStatus', nameWithOwner: '', title: 'Title' },
        expected: { kind: 'emptyValueField', field: 'nameWithOwner' },
      },
      {
        value: {
          kind: 'CreateTaskStatus',
          nameWithOwner: 'example/example',
          title: ' ',
        },
        expected: { kind: 'emptyValueField', field: 'title' },
      },
    ];

    for (const testCase of cases) {
      expect(
        consoleOperationCreate({
          operationId: 'operation',
          projectItemId: 'item',
          value: testCase.value,
        }),
      ).toEqual(testCase.expected);
    }
  });

  it('accepts empty strings in fields that may be empty', () => {
    const cases: ReadonlyArray<ConsoleOperationValue> = [
      { kind: 'Status', statusName: 'Status', commentBody: '' },
      { kind: 'Review', reviewAction: 'requestChanges', commentBody: '' },
      { kind: 'Triage', triageAction: 'unnecessary', commentBody: '' },
      { kind: 'IssueBodyUpdate', body: '' },
      { kind: 'IssueCommentBodyUpdate', commentId: 'comment-id', body: '' },
      {
        kind: 'ReviewComment',
        path: 'src/example.ts',
        line: 1,
        side: 'LEFT',
        body: '',
      },
      {
        kind: 'StoryDescription',
        storyOptionId: 'story-option',
        description: '',
      },
      {
        kind: 'CreateIssue',
        nameWithOwner: 'example/example',
        title: 'Title',
        body: '',
        storyName: null,
        agentOptionId: null,
        referenceUrl: null,
      },
      {
        kind: 'CreateWorkflowIssue',
        nameWithOwner: 'example/example',
        title: 'Title',
        body: '',
      },
    ];

    for (const [index, value] of cases.entries()) {
      const result = consoleOperationCreate({
        operationId: `operation-${index}`,
        projectItemId: `item-${index}`,
        value,
      });
      expect(result).toEqual({
        kind: 'created',
        operation: {
          operationId: `operation-${index}`,
          kind: value.kind,
          projectItemId: `item-${index}`,
          value,
        },
      });
    }
  });
});

describe('consoleOperationKindParse', () => {
  it('parses every client and server operation name from the contract', () => {
    const operationKindNames = [
      'Review',
      'SetNextActionDate',
      'SetStory',
      'SetAgent',
      'SetStatus',
      'SetInTmuxByHuman',
      'Close',
      'OkAndAwaitingWorkspace',
      'DeleteAllComments',
      'DeleteStory',
      'SetDependedIssueUrl',
      'Status',
      'Story',
      'Triage',
      'Comment',
      'Agent',
      'NextActionDate',
      'NextActionHour',
      'DependedIssue',
      'InTmuxByHuman',
      'DeleteComment',
    ] as const;

    for (const operationKindName of operationKindNames) {
      expect(consoleOperationKindParse(operationKindName)).not.toEqual({
        kind: 'unknownOperationKind',
      });
    }
  });

  it('returns the ambiguous candidates for SetNextActionDate', () => {
    expect(consoleOperationKindParse('SetNextActionDate')).toEqual({
      kind: 'ambiguousOperationKind',
      candidates: ['NextActionDate', 'NextActionHour'],
    });
  });

  it('parses aliases to their canonical operation kinds', () => {
    const cases: ReadonlyArray<{
      value: string;
      expected: ConsoleOperationKindParseResult;
    }> = [
      {
        value: 'OkAndAwaitingWorkspace',
        expected: { kind: 'parsed', operationKind: 'Status' },
      },
      {
        value: 'DeleteComment',
        expected: { kind: 'parsed', operationKind: 'DeleteAllComments' },
      },
    ];

    for (const testCase of cases) {
      expect(consoleOperationKindParse(testCase.value)).toEqual(
        testCase.expected,
      );
    }
  });

  it('parses exactly the enumerated operation kinds', () => {
    const parsedExpected = (
      operationKind: ConsoleOperationKind,
    ): ConsoleOperationKindParseResult => ({
      kind: 'parsed',
      operationKind,
    });
    const unknownExpected: ConsoleOperationKindParseResult = {
      kind: 'unknownOperationKind',
    };
    const cases: ReadonlyArray<{
      value: string;
      expected: ConsoleOperationKindParseResult;
    }> = [
      ...consoleOperationKinds.map((operationKind) => ({
        value: operationKind,
        expected: parsedExpected(operationKind),
      })),
      { value: '', expected: unknownExpected },
      { value: 'status', expected: unknownExpected },
      { value: 'Unknown', expected: unknownExpected },
      { value: 'UnknownOperationKind', expected: unknownExpected },
    ];

    for (const testCase of cases) {
      expect(consoleOperationKindParse(testCase.value)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('consoleOperationOutcomeDecide', () => {
  it('maps every availability to its outcome', () => {
    const cases: ReadonlyArray<{
      availability: ConsoleProjectItemAvailability;
      expected: ConsoleOperationOutcome;
    }> = [
      { availability: 'available', expected: { kind: 'applied' } },
      {
        availability: 'closedElsewhere',
        expected: { kind: 'rejected', reason: 'projectItemClosedElsewhere' },
      },
      {
        availability: 'notFound',
        expected: { kind: 'rejected', reason: 'projectItemNotFound' },
      },
    ];

    for (const testCase of cases) {
      expect(consoleOperationOutcomeDecide(testCase.availability)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('consoleOperationLedgerRecord', () => {
  const operation: ConsoleOperation = {
    operationId: 'operation-1',
    kind: 'Status',
    projectItemId: 'item-1',
  };
  const appliedOutcome: ConsoleOperationOutcome = { kind: 'applied' };
  const rejectedOutcome: ConsoleOperationOutcome = {
    kind: 'rejected',
    reason: 'projectItemNotFound',
  };

  it('records new operations and preserves ledger immutability', () => {
    const ledger: ConsoleOperationLedger = { entries: [] };
    const result = consoleOperationLedgerRecord(
      ledger,
      operation,
      appliedOutcome,
    );

    expect(result).toEqual({
      kind: 'recorded',
      ledger: { entries: [{ operation, outcome: appliedOutcome }] },
      outcome: appliedOutcome,
    });
    expect(ledger).toEqual({ entries: [] });
  });

  it('returns the stored outcome for an identical operation and detects conflicts', () => {
    const storedEntry = { operation, outcome: rejectedOutcome };
    const ledger: ConsoleOperationLedger = { entries: [storedEntry] };
    const originalLedger = structuredClone(ledger);
    const sameOperation = { ...operation };
    const conflictingKind: ConsoleOperation = { ...operation, kind: 'Comment' };
    const conflictingItem: ConsoleOperation = {
      ...operation,
      projectItemId: 'item-2',
    };
    const cases: ReadonlyArray<{
      operation: ConsoleOperation;
      expected:
        | {
            kind: 'alreadyRecorded';
            ledger: ConsoleOperationLedger;
            outcome: ConsoleOperationOutcome;
          }
        | { kind: 'operationIdConflict'; ledger: ConsoleOperationLedger };
    }> = [
      {
        operation: sameOperation,
        expected: { kind: 'alreadyRecorded', ledger, outcome: rejectedOutcome },
      },
      {
        operation: conflictingKind,
        expected: { kind: 'operationIdConflict', ledger },
      },
      {
        operation: conflictingItem,
        expected: { kind: 'operationIdConflict', ledger },
      },
    ];

    for (const testCase of cases) {
      expect(
        consoleOperationLedgerRecord(
          ledger,
          testCase.operation,
          appliedOutcome,
        ),
      ).toEqual(testCase.expected);
      expect(ledger).toEqual(originalLedger);
    }
  });
});
