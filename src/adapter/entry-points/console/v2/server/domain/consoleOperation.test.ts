import {
  consoleOperationCreate,
  consoleOperationKindTargetsProject,
  consoleOperationKindParse,
  consoleOperationKinds,
  consoleOperationRejectionReasons,
  consoleOperationLedgerRecord,
  consoleOperationLedgerRecordUploadedAttachment,
  consoleOperationLedgerUploadedAttachment,
  consoleOperationOutcomeDecide,
  consoleOperationValueParse,
  consoleOperationValueFieldNames,
} from './consoleOperation';
import type {
  ConsoleOperation,
  ConsoleOperationCreation,
  ConsoleOperationLedger,
  ConsoleOperationUploadedAttachment,
  ConsoleOperationOutcome,
  ConsoleOperationValue,
  ConsoleProjectItemAvailability,
  ConsoleOperationKind,
  ConsoleOperationKindName,
  ConsoleOperationKindParseResult,
} from './consoleOperation';

const createDependedIssueValue = (
  dependedIssueUrls: string[],
  replaceExisting: boolean,
): ConsoleOperationValue => {
  return {
    kind: 'DependedIssue',
    dependedIssueUrls,
    replaceExisting,
  };
};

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

const canonicalOperationValues: ReadonlyArray<
  | ConsoleOperationValue
  | {
      kind: 'ClientDiagnosticsBatch';
      events: Array<{
        type: string;
        at: string;
        pageLoadId: string;
        bundleVersion: string;
      }>;
    }
> = [
  { kind: 'Status', statusName: 'In progress', commentBody: null },
  { kind: 'Story', storyOptionId: 'story-option' },
  { kind: 'DeleteStory', storyOptionId: 'story-option' },
  { kind: 'Agent', agentOptionId: 'agent-option' },
  { kind: 'NextActionDate', nextActionDate: null },
  { kind: 'NextActionHour', nextActionHour: null },
  {
    ...createDependedIssueValue(
      ['https://github.com/example/example/issues/1'],
      true,
    ),
  },
  { kind: 'InTmuxByHuman' },
  { kind: 'Close', isClosed: true, closeReason: 'completed' },
  parsedApproveAndMergeValue('a'.repeat(40)),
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
  {
    kind: 'ClientDiagnosticsBatch',
    events: [
      {
        type: 'submit_persisted',
        at: '2026-12-25T00:00:00.000Z',
        pageLoadId: 'page-load',
        bundleVersion: 'bundle-version',
      },
    ],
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
      'ClientDiagnosticsBatch',
    ]);
  });

  it('identifies exactly the project-targeting operation kinds', () => {
    const cases: ReadonlyArray<{
      kind: ConsoleOperationKind;
      expected: boolean;
    }> = [
      { kind: 'Status', expected: false },
      { kind: 'Story', expected: false },
      { kind: 'DeleteStory', expected: true },
      { kind: 'Agent', expected: false },
      { kind: 'NextActionDate', expected: false },
      { kind: 'NextActionHour', expected: false },
      { kind: 'DependedIssue', expected: false },
      { kind: 'InTmuxByHuman', expected: false },
      { kind: 'Close', expected: false },
      { kind: 'Review', expected: false },
      { kind: 'Triage', expected: false },
      { kind: 'Comment', expected: false },
      { kind: 'DeleteAllComments', expected: false },
      { kind: 'IssueRename', expected: false },
      { kind: 'IssueBodyUpdate', expected: false },
      { kind: 'IssueCommentBodyUpdate', expected: false },
      { kind: 'ReviewComment', expected: false },
      { kind: 'AttachmentUpload', expected: false },
      { kind: 'StoryAdd', expected: true },
      { kind: 'StoryRename', expected: true },
      { kind: 'StoryColor', expected: true },
      { kind: 'StoryDescription', expected: true },
      { kind: 'StoryReorder', expected: true },
      { kind: 'StorySortByColor', expected: true },
      { kind: 'CreateIssue', expected: true },
      { kind: 'CreateWorkflowIssue', expected: true },
      { kind: 'CreateTaskStatus', expected: true },
      { kind: 'Timer', expected: true },
      { kind: 'TimerSettings', expected: true },
      { kind: 'ProjectMaximumPreparingIssues', expected: true },
    ];

    for (const testCase of cases) {
      expect(consoleOperationKindTargetsProject(testCase.kind)).toBe(
        testCase.expected,
      );
    }
  });
});

describe('consoleOperationRejectionReasons', () => {
  it('lists rejection reasons in protocol order', () => {
    expect(consoleOperationRejectionReasons).toEqual([
      'projectItemClosedElsewhere',
      'projectItemNotFound',
      'projectFieldNotFound',
      'projectFieldOptionNotFound',
      'pullRequestNotMergeable',
      'operationNotApplicable',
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
      DependedIssue: ['dependedIssueUrls', 'replaceExisting'],
      InTmuxByHuman: [],
      Close: ['isClosed', 'closeReason'],
      Review: ['reviewAction', 'commentBody', 'displayedHeadSha'],
      Triage: ['triageAction', 'commentBody', 'issueCommentBody'],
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
      ClientDiagnosticsBatch: ['events'],
      Timer: ['durationSeconds'],
      TimerSettings: ['timerMode', 'projectMinutes'],
      ProjectMaximumPreparingIssues: ['maximumPreparingIssuesCount'],
    };

    expect(consoleOperationValueFieldNames).toEqual(expected);
  });
});

describe('consoleOperationValueParse changed operation shapes', () => {
  it.each([
    {
      reviewAction: 'approveAndMerge',
      commentBody: 'approved',
      displayedHeadSha: 'a'.repeat(40),
    },
    {
      reviewAction: 'requestChanges',
      commentBody: 'changes requested',
    },
    {
      reviewAction: 'totallyWrong',
      commentBody: 'totally wrong',
    },
  ])('parses Review action %s and preserves its comment', (review) => {
    expect(consoleOperationValueParse({ kind: 'Review', ...review })).toEqual({
      kind: 'parsed',
      value: { kind: 'Review', ...review },
    });
  });

  it.each([
    {
      name: 'without displayed head SHA',
      raw: {
        kind: 'Review',
        reviewAction: 'approveAndMerge',
        commentBody: null,
      },
      expected: { kind: 'invalid' },
    },
    {
      name: 'with a displayed head SHA',
      raw: {
        kind: 'Review',
        reviewAction: 'approveAndMerge',
        commentBody: null,
        displayedHeadSha: 'a'.repeat(40),
      },
      expected: {
        kind: 'parsed',
        value: {
          kind: 'Review',
          reviewAction: 'approveAndMerge',
          commentBody: null,
          displayedHeadSha: 'a'.repeat(40),
        },
      },
    },
  ])('validates approveAndMerge $name', ({ raw, expected }) => {
    expect(consoleOperationValueParse(raw)).toEqual(expected);
  });

  it('parses an unnecessary Triage issue comment and preserves the old shape', () => {
    expect(
      consoleOperationValueParse({
        kind: 'Triage',
        triageAction: 'unnecessary',
        commentBody: 'This pull request is unnecessary.',
        issueCommentBody: '<text>',
      }),
    ).toEqual({
      kind: 'parsed',
      value: {
        kind: 'Triage',
        triageAction: 'unnecessary',
        commentBody: 'This pull request is unnecessary.',
        issueCommentBody: '<text>',
      },
    });
    expect(
      consoleOperationValueParse({
        kind: 'Triage',
        triageAction: 'unnecessary',
        commentBody: null,
      }),
    ).toEqual({
      kind: 'parsed',
      value: {
        kind: 'Triage',
        triageAction: 'unnecessary',
        commentBody: null,
      },
    });
  });

  it('rejects a non-string Triage issue comment', () => {
    expect(
      consoleOperationValueParse({
        kind: 'Triage',
        triageAction: 'unnecessary',
        commentBody: null,
        issueCommentBody: 1,
      }),
    ).toEqual({ kind: 'invalid' });
  });

  it('parses one valid ClientDiagnosticsBatch event of every type', () => {
    const types = [
      'submit_persisted',
      'persist_threw',
      'submit_held_offline',
      'submit_removed',
      'submit_marked_failed',
      'submit_auto_retried',
      'submit_resend_failed',
      'mount_snapshot',
      'queue_load_failed',
      'connectivity_changed',
      'media_shown',
    ];
    const events = types.map((type) => ({
      type,
      at: '2026-12-25T00:00:00.000Z',
      pageLoadId: 'page-load',
      bundleVersion: 'bundle-version',
    }));

    expect(
      consoleOperationValueParse({ kind: 'ClientDiagnosticsBatch', events }),
    ).toEqual({
      kind: 'parsed',
      value: { kind: 'ClientDiagnosticsBatch', events },
    });
  });

  it.each([
    {
      name: 'empty events',
      events: [],
    },
    {
      name: 'more than 50 events',
      events: Array.from({ length: 51 }, () => ({
        type: 'submit_persisted',
        at: 'at',
        pageLoadId: 'page-load',
        bundleVersion: 'bundle-version',
      })),
    },
    {
      name: 'unknown event type',
      events: [
        {
          type: 'unknown',
          at: 'at',
          pageLoadId: 'page-load',
          bundleVersion: 'bundle-version',
        },
      ],
    },
    {
      name: 'missing at',
      events: [
        {
          type: 'submit_persisted',
          pageLoadId: 'page-load',
          bundleVersion: 'bundle-version',
        },
      ],
    },
    {
      name: 'missing pageLoadId',
      events: [
        {
          type: 'submit_persisted',
          at: 'at',
          bundleVersion: 'bundle-version',
        },
      ],
    },
    {
      name: 'missing bundleVersion',
      events: [
        {
          type: 'submit_persisted',
          at: 'at',
          pageLoadId: 'page-load',
        },
      ],
    },
    {
      name: 'field outside contract',
      events: [
        {
          type: 'submit_persisted',
          at: 'at',
          pageLoadId: 'page-load',
          bundleVersion: 'bundle-version',
          outsideContract: true,
        },
      ],
    },
  ])('rejects ClientDiagnosticsBatch with $name', ({ events }) => {
    expect(
      consoleOperationValueParse({ kind: 'ClientDiagnosticsBatch', events }),
    ).toEqual({ kind: 'invalid' });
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
    for (const [index, value] of canonicalOperationValues.entries()) {
      const input = {
        operationId: `operation-${index}`,
        projectItemId: `item-${index}`,
        value,
      };
      expect(consoleOperationCreate(input)).toEqual({
        kind: 'created',
        operation: {
          operationId: `operation-${index}`,
          kind: value.kind,
          projectItemId: consoleOperationKindTargetsProject(value.kind)
            ? null
            : `item-${index}`,
          value,
        },
      });
    }
  });

  it('creates project-targeting operations without a project item for every input', () => {
    const projectTargetingKinds = consoleOperationKinds.filter(
      consoleOperationKindTargetsProject,
    );
    const projectItemIds = [null, '', 'item-project-target'];

    for (const kind of projectTargetingKinds) {
      const value = canonicalOperationValues.find(
        (operationValue) => operationValue.kind === kind,
      );
      if (value === undefined) {
        throw new Error(`Missing canonical value for ${kind}`);
      }

      for (const projectItemId of projectItemIds) {
        expect(
          consoleOperationCreate({
            operationId: `operation-${kind}-${String(projectItemId)}`,
            projectItemId,
            value,
          }),
        ).toEqual({
          kind: 'created',
          operation: {
            operationId: `operation-${kind}-${String(projectItemId)}`,
            kind,
            projectItemId: null,
            value,
          },
        });
      }
    }
  });

  it('rejects null and blank project item IDs for every non-project-targeting kind', () => {
    const nonProjectTargetingKinds = consoleOperationKinds.filter(
      (kind) => !consoleOperationKindTargetsProject(kind),
    );
    const projectItemIds = [null, ''];

    for (const kind of nonProjectTargetingKinds) {
      const value = canonicalOperationValues.find(
        (operationValue) => operationValue.kind === kind,
      );
      if (value === undefined) {
        throw new Error(`Missing canonical value for ${kind}`);
      }

      for (const projectItemId of projectItemIds) {
        expect(
          consoleOperationCreate({
            operationId: `operation-${kind}-${String(projectItemId)}`,
            projectItemId,
            value,
          }),
        ).toEqual({ kind: 'emptyProjectItemId' });
      }
    }
  });

  it('creates a depended issue operation that clears the dependency', () => {
    const input = {
      operationId: 'operation-clear-depended-issue',
      projectItemId: 'item-clear-depended-issue',
      value: {
        kind: 'DependedIssue' as const,
        dependedIssueUrls: [],
        replaceExisting: true,
      },
    };

    expect(
      consoleOperationCreate({
        ...input,
        value: input.value,
      }),
    ).toEqual({
      kind: 'created',
      operation: { ...input, kind: 'DependedIssue' },
    });
  });

  it('accepts multiple depended issue URLs', () => {
    const value = {
      kind: 'DependedIssue' as const,
      dependedIssueUrls: [
        'https://github.com/example/example/issues/1',
        'https://github.com/example/example/issues/2',
      ],
      replaceExisting: false,
    };

    expect(
      consoleOperationCreate({
        operationId: 'operation-depended-issue-list',
        projectItemId: 'item-depended-issue-list',
        value,
      }),
    ).toEqual({
      kind: 'created',
      operation: {
        operationId: 'operation-depended-issue-list',
        kind: 'DependedIssue',
        projectItemId: 'item-depended-issue-list',
        value,
      },
    });
  });

  it('rejects an empty depended issue URL list unless replacing existing dependencies', () => {
    const input = {
      operationId: 'operation-empty-depended-issue-list',
      projectItemId: 'item-empty-depended-issue-list',
      value: {
        kind: 'DependedIssue' as const,
        dependedIssueUrls: [],
        replaceExisting: false,
      },
    };

    expect(
      consoleOperationCreate({
        ...input,
        value: input.value,
      }),
    ).not.toEqual(expect.objectContaining({ kind: 'created' }));
  });

  it('accepts closing without a close reason', () => {
    const value = {
      kind: 'Close' as const,
      isClosed: true,
    };

    expect(consoleOperationValueParse(value)).toEqual({
      kind: 'parsed',
      value: { kind: 'Close', isClosed: true },
    });
    expect(
      consoleOperationCreate({
        operationId: 'operation-close-without-reason',
        projectItemId: 'item-close-without-reason',
        value,
      }),
    ).toEqual({
      kind: 'created',
      operation: {
        operationId: 'operation-close-without-reason',
        kind: 'Close',
        projectItemId: 'item-close-without-reason',
        value: { kind: 'Close', isClosed: true },
      },
    });
  });

  it('accepts depended issues without a replace flag', () => {
    const value = {
      kind: 'DependedIssue' as const,
      dependedIssueUrls: ['https://github.com/example/example/issues/1'],
    };

    expect(consoleOperationValueParse(value)).toEqual({
      kind: 'parsed',
      value: {
        kind: 'DependedIssue',
        dependedIssueUrls: value.dependedIssueUrls,
      },
    });
    expect(
      consoleOperationCreate({
        operationId: 'operation-depended-issue-without-replace-flag',
        projectItemId: 'item-depended-issue-without-replace-flag',
        value,
      }),
    ).toEqual({
      kind: 'created',
      operation: {
        operationId: 'operation-depended-issue-without-replace-flag',
        kind: 'DependedIssue',
        projectItemId: 'item-depended-issue-without-replace-flag',
        value: {
          kind: 'DependedIssue',
          dependedIssueUrls: value.dependedIssueUrls,
        },
      },
    });
  });

  it('rejects a close reason when reopening', () => {
    const value = {
      kind: 'Close' as const,
      isClosed: false,
      closeReason: 'completed' as const,
    };

    expect(
      consoleOperationCreate({
        operationId: 'operation-reopen-with-reason',
        projectItemId: 'item-reopen-with-reason',
        value,
      }),
    ).not.toEqual(expect.objectContaining({ kind: 'created' }));
  });

  it('accepts reopening without a close reason', () => {
    const value = { kind: 'Close' as const, isClosed: false };

    expect(
      consoleOperationCreate({
        operationId: 'operation-reopen',
        projectItemId: 'item-reopen',
        value,
      }),
    ).toEqual({
      kind: 'created',
      operation: {
        operationId: 'operation-reopen',
        kind: 'Close',
        projectItemId: 'item-reopen',
        value,
      },
    });
  });

  it('accepts clearing a Story with null', () => {
    const value = { kind: 'Story' as const, storyOptionId: null };

    expect(
      consoleOperationCreate({
        operationId: 'operation-clear-story',
        projectItemId: 'item-clear-story',
        value,
      }),
    ).toEqual({
      kind: 'created',
      operation: {
        operationId: 'operation-clear-story',
        kind: 'Story',
        projectItemId: 'item-clear-story',
        value,
      },
    });
  });

  it('rejects empty required value fields', () => {
    const cases: ReadonlyArray<{
      value: object;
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
          dependedIssueUrls: [],
          replaceExisting: false,
        },
        expected: { kind: 'emptyValueField', field: 'dependedIssueUrls' },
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
          projectItemId: consoleOperationKindTargetsProject(value.kind)
            ? null
            : `item-${index}`,
          value,
        },
      });
    }
  });
});

describe('consoleOperationKindParse', () => {
  it('rejects every removed client operation name', () => {
    const cases: ReadonlyArray<{
      value: string;
      expected: ConsoleOperationKindParseResult;
    }> = [
      'SetStatus',
      'SetStory',
      'SetAgent',
      'SetNextActionDate',
      'SetInTmuxByHuman',
      'SetDependedIssueUrl',
      'OkAndAwaitingWorkspace',
      'DeleteComment',
    ].map((value) => ({
      value,
      expected: { kind: 'unknownOperationKind' },
    }));

    for (const testCase of cases) {
      expect({
        value: testCase.value,
        result: consoleOperationKindParse(testCase.value),
      }).toEqual({
        value: testCase.value,
        result: testCase.expected,
      });
    }
  });

  it('parses every canonical operation name', () => {
    const cases: ReadonlyArray<{
      value: ConsoleOperationKindName;
      expected: ConsoleOperationKindParseResult;
    }> = consoleOperationKinds.map((value) => ({
      value,
      expected: { kind: 'parsed', operationKind: value },
    }));

    for (const testCase of cases) {
      expect({
        value: testCase.value,
        result: consoleOperationKindParse(testCase.value),
      }).toEqual({
        value: testCase.value,
        result: testCase.expected,
      });
    }
  });

  it('returns unknown for unrecognized operation names', () => {
    const cases: ReadonlyArray<{
      value: string;
      expected: ConsoleOperationKindParseResult;
    }> = [
      { value: '', expected: { kind: 'unknownOperationKind' } },
      { value: 'status', expected: { kind: 'unknownOperationKind' } },
      { value: 'Unknown', expected: { kind: 'unknownOperationKind' } },
    ];

    for (const testCase of cases) {
      expect({
        value: testCase.value,
        result: consoleOperationKindParse(testCase.value),
      }).toEqual({
        value: testCase.value,
        result: testCase.expected,
      });
    }
  });

  it('parses exactly the enumerated operation kinds', () => {
    const parsedExpected = (
      operationKind: ConsoleOperationKindName,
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
  it('accepts each additional operation rejection reason', () => {
    const reasons = [
      'pullRequestNotMergeable',
      'operationNotApplicable',
    ] as const;

    for (const reason of reasons) {
      const outcome: ConsoleOperationOutcome = { kind: 'rejected', reason };

      expect(outcome).toEqual({ kind: 'rejected', reason });
    }
  });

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

  it('settles an applying entry for the same operation and conflicts for different operation details', () => {
    const applyingLedger = {
      entries: [{ operation, outcome: { kind: 'applying' } }],
    } satisfies ConsoleOperationLedger;
    expect(
      consoleOperationLedgerRecord(applyingLedger, operation, appliedOutcome),
    ).toEqual({
      kind: 'recorded',
      ledger: { entries: [{ operation, outcome: appliedOutcome }] },
      outcome: appliedOutcome,
    });
    expect(
      consoleOperationLedgerRecord(
        applyingLedger,
        { ...operation, projectItemId: 'item-2' },
        appliedOutcome,
      ),
    ).toEqual({ kind: 'operationIdConflict', ledger: applyingLedger });
  });
});

describe('consoleOperationLedgerUploadedAttachment', () => {
  const operation: ConsoleOperation = {
    operationId: 'operation-attachment',
    kind: 'AttachmentUpload',
    projectItemId: 'item-attachment',
  };
  const uploadedAttachment: ConsoleOperationUploadedAttachment = {
    markdown: '![example](https://example.com/example.png)',
  };

  it('records an uploaded attachment only on the matching applying entry', () => {
    const unrelatedEntry: ConsoleOperationLedger['entries'][number] = {
      operation: {
        ...operation,
        operationId: 'operation-unrelated',
      },
      outcome: { kind: 'applying' },
    };
    const ledger: ConsoleOperationLedger = {
      entries: [unrelatedEntry, { operation, outcome: { kind: 'applying' } }],
    };

    expect(
      consoleOperationLedgerRecordUploadedAttachment(
        ledger,
        operation,
        uploadedAttachment,
      ),
    ).toEqual({
      kind: 'recorded',
      ledger: {
        entries: [
          unrelatedEntry,
          { operation, outcome: { kind: 'applying' }, uploadedAttachment },
        ],
      },
    });
    expect(ledger).toEqual({
      entries: [unrelatedEntry, { operation, outcome: { kind: 'applying' } }],
    });
  });

  it.each<{ name: string; ledger: ConsoleOperationLedger }>([
    {
      name: 'does not find a missing entry',
      ledger: { entries: [] },
    },
    {
      name: 'does not update a settled entry',
      ledger: {
        entries: [{ operation, outcome: { kind: 'applied' } }],
      },
    },
    {
      name: 'does not update an entry with a different kind',
      ledger: {
        entries: [
          {
            operation: { ...operation, kind: 'Comment' },
            outcome: { kind: 'applying' },
          },
        ],
      },
    },
    {
      name: 'does not update an entry with a different project item',
      ledger: {
        entries: [
          {
            operation: { ...operation, projectItemId: 'item-other' },
            outcome: { kind: 'applying' },
          },
        ],
      },
    },
  ])('$name', ({ ledger }) => {
    expect(
      consoleOperationLedgerRecordUploadedAttachment(
        ledger,
        operation,
        uploadedAttachment,
      ),
    ).toEqual({ kind: 'noApplyingEntry' });
    expect(consoleOperationLedgerUploadedAttachment(ledger, operation)).toBe(
      null,
    );
  });

  it('returns the uploaded attachment for the matching operation only', () => {
    const ledger: ConsoleOperationLedger = {
      entries: [
        {
          operation: { ...operation, operationId: 'operation-other' },
          outcome: { kind: 'applying' },
          uploadedAttachment,
        },
        { operation, outcome: { kind: 'applying' }, uploadedAttachment },
      ],
    };

    expect(consoleOperationLedgerUploadedAttachment(ledger, operation)).toEqual(
      uploadedAttachment,
    );
    expect(
      consoleOperationLedgerUploadedAttachment(ledger, {
        ...operation,
        kind: 'Comment',
      }),
    ).toBe(null);
  });

  it('drops the attachment when settling and keeps it when applying again', () => {
    const ledger: ConsoleOperationLedger = {
      entries: [
        { operation, outcome: { kind: 'applying' }, uploadedAttachment },
      ],
    };

    expect(
      consoleOperationLedgerRecord(ledger, operation, { kind: 'applied' }),
    ).toEqual({
      kind: 'recorded',
      ledger: { entries: [{ operation, outcome: { kind: 'applied' } }] },
      outcome: { kind: 'applied' },
    });
    expect(
      consoleOperationLedgerRecord(ledger, operation, { kind: 'applying' }),
    ).toEqual({
      kind: 'alreadyRecorded',
      ledger,
      outcome: { kind: 'applying' },
    });
  });
});
