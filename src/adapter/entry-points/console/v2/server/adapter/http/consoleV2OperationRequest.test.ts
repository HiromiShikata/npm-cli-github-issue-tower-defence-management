import { parseConsoleOperationRequestBody } from './consoleV2OperationRequest';

const operationExamples = [
  ['Status', { statusName: 'In progress', commentBody: null }],
  ['Story', { storyOptionId: 'story-option' }],
  ['DeleteStory', { storyOptionId: 'story-option' }],
  ['Agent', { agentOptionId: 'agent-option' }],
  ['NextActionDate', { nextActionDate: null }],
  ['NextActionHour', { nextActionHour: null }],
  [
    'DependedIssue',
    {
      dependedIssueUrls: ['https://github.com/example/example/issues/1'],
      replaceExisting: true,
    },
  ],
  ['Close', { isClosed: true, closeReason: 'completed' }],
  ['Review', { reviewAction: 'approveAndMerge', commentBody: null }],
  ['Triage', { triageAction: 'snooze1Hour', commentBody: null }],
  ['Comment', { commentBody: 'Comment body' }],
  ['IssueRename', { newTitle: 'New title' }],
  ['IssueBodyUpdate', { body: '' }],
  ['IssueCommentBodyUpdate', { commentId: 'comment-id', body: '' }],
  [
    'ReviewComment',
    { path: 'src/example.ts', line: 1, side: 'RIGHT', body: '' },
  ],
  ['AttachmentUpload', { fileName: 'example.txt', contentBase64: 'ZmlsZQ==' }],
  ['StoryAdd', { storyName: 'New story', color: '#123456' }],
  ['StoryRename', { storyOptionId: 'story-option', newName: 'Renamed story' }],
  ['StoryColor', { storyOptionId: 'story-option', newColor: '#654321' }],
  ['StoryDescription', { storyOptionId: 'story-option', description: '' }],
  [
    'StoryReorder',
    {
      storyOptionId: 'story-option',
      direction: 'down',
      targetStoryOptionId: null,
    },
  ],
  [
    'CreateIssue',
    {
      nameWithOwner: 'example/example',
      title: 'New issue',
      body: '',
      storyName: null,
      agentOptionId: null,
      referenceUrl: null,
    },
  ],
  [
    'CreateWorkflowIssue',
    { nameWithOwner: 'example/example', title: 'New workflow issue', body: '' },
  ],
  [
    'CreateTaskStatus',
    { nameWithOwner: 'example/example', title: 'Task status' },
  ],
  ['Timer', { durationSeconds: null }],
  ['TimerSettings', { timerMode: true, projectMinutes: { pjcode: 25 } }],
  ['ProjectMaximumPreparingIssues', { maximumPreparingIssuesCount: 6 }],
] as const;

describe('parseConsoleOperationRequestBody', () => {
  it.each(operationExamples)('parses a valid %s request', (kind, value) => {
    const body = JSON.stringify({
      operationId: 'operation-1',
      kind,
      projectItemId: 'item-1',
      value: { kind, ...value },
    });

    expect(parseConsoleOperationRequestBody(body)).toEqual({
      operationId: 'operation-1',
      kind,
      projectItemId: 'item-1',
      value: { kind, ...value },
    });
  });

  it.each([
    'not JSON',
    JSON.stringify({
      operationId: '',
      kind: 'Status',
      projectItemId: 'item-1',
      value: { kind: 'Status', statusName: 'Todo', commentBody: null },
    }),
    JSON.stringify({
      kind: 'Status',
      projectItemId: 'item-1',
      value: { kind: 'Status', statusName: 'Todo', commentBody: null },
    }),
    JSON.stringify({
      operationId: 'operation-1',
      kind: 'Unknown',
      projectItemId: 'item-1',
      value: {},
    }),
    JSON.stringify({
      operationId: 'operation-1',
      kind: 'Status',
      projectItemId: 'item-1',
      value: { kind: 'Status', statusName: 1, commentBody: null },
    }),
    JSON.stringify({
      operationId: 'operation-1',
      kind: 'Status',
      projectItemId: 'item-1',
    }),
  ])('returns null for invalid body %s', (body) => {
    expect(parseConsoleOperationRequestBody(body)).toBeNull();
  });

  it.each([
    {
      name: 'body operation id without a header',
      header: null,
      body: JSON.stringify({
        operationId: 'operation-1',
        kind: 'Status',
        projectItemId: 'item-1',
        value: { kind: 'Status', statusName: 'Todo', commentBody: null },
      }),
      expected: {
        operationId: 'operation-1',
        kind: 'Status',
        projectItemId: 'item-1',
        value: { kind: 'Status', statusName: 'Todo', commentBody: null },
      },
    },
    {
      name: 'header operation id without a body operation id',
      header: 'operation-1',
      body: JSON.stringify({
        kind: 'Status',
        projectItemId: 'item-1',
        value: { kind: 'Status', statusName: 'Todo', commentBody: null },
      }),
      expected: {
        operationId: 'operation-1',
        kind: 'Status',
        projectItemId: 'item-1',
        value: { kind: 'Status', statusName: 'Todo', commentBody: null },
      },
    },
    {
      name: 'mismatched header and body operation ids',
      header: 'operation-1',
      body: JSON.stringify({
        operationId: 'operation-2',
        kind: 'Status',
        projectItemId: 'item-1',
        value: { kind: 'Status', statusName: 'Todo', commentBody: null },
      }),
      expected: null,
    },
  ])('merges the idempotency key for $name', (testCase) => {
    const parseWithHeader = parseConsoleOperationRequestBody as (
      body: string,
      idempotencyKey: string | null,
    ) => ReturnType<typeof parseConsoleOperationRequestBody>;
    expect(parseWithHeader(testCase.body, testCase.header)).toEqual(
      testCase.expected,
    );
  });
});
