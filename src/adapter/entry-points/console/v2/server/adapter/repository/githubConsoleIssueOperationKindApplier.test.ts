import type { Issue } from '../../../../../../../domain/entities/Issue';
import type { Project } from '../../../../../../../domain/entities/Project';
import type {
  IssueComment,
  IssueRepository,
  RelatedPullRequest,
} from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { IssueAttachmentRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import { createActionMarkerLine } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type {
  ConsoleOperation,
  ConsoleOperationValue,
} from '../../domain/consoleOperation';
import {
  consoleOperationValueParse,
  type ConsoleOperationLedger,
} from '../../domain/consoleOperation';
import { consoleOperationApply } from '../../usecase/consoleOperationApply';
import { consoleOperationDispatcher } from '../../usecase/consoleOperationDispatcher';
import type { ConsoleProjectItemLocateResult } from '../../usecase/adapter-interface/consoleProjectItemLocator';
import type { ConsoleOperationLedgerRepository } from '../../usecase/adapter-interface/consoleOperationLedgerRepository';
import { createGitHubConsoleIssueOperationKindApplier } from './githubConsoleIssueOperationKindApplier';

const itemUrl = 'https://github.com/example/repository/issues/12';
const pullRequestUrl = 'https://github.com/example/repository/pull/13';
const secondPullRequestUrl = 'https://github.com/example/repository/pull/14';
const marker = createActionMarkerLine('operation-1');
const now = new Date('2026-12-25T12:00:00.000Z');

const project: Project = {
  id: 'project-1',
  url: 'https://github.com/orgs/example/projects/1',
  databaseId: 1,
  name: 'Example',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      {
        id: 'awaiting',
        name: 'Awaiting Workspace',
        color: 'BLUE',
        description: '',
      },
    ],
  },
  nextActionDate: { name: 'Next action date', fieldId: 'date-field' },
  nextActionHour: {
    name: 'Next action hour',
    fieldId: 'hour-field',
    options: [{ id: 'hour-12', name: '12', color: 'BLUE', description: '' }],
  },
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 2,
    stories: [
      { id: 'story-1', name: 'Operations', color: 'BLUE', description: '' },
    ],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: {
    name: 'Agent',
    fieldId: 'agent-field',
    options: [{ id: 'agent-1', name: 'Agent', color: 'BLUE', description: '' }],
  },
};

const issue: Issue = {
  nameWithOwner: 'example/repository',
  number: 12,
  title: 'Issue',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: 'Operations',
  nextActionDate: null,
  nextActionHour: 12,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: itemUrl,
  assignees: [],
  labels: [],
  org: 'example',
  repo: 'repository',
  body: 'body',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: now,
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'Agent',
  stateReason: null,
};

type IssueRepositoryFake = Omit<
  { [key in keyof IssueRepository]: jest.Mock },
  'createNewIssue'
> & {
  createNewIssue: jest.MockedFunction<IssueRepository['createNewIssue']>;
};

const createIssueRepositoryFake = (): IssueRepositoryFake => ({
  getProjectItemById: jest.fn(),
  getAllIssues: jest.fn(),
  getLastIssuesFetchedAt: jest.fn(),
  readCachedIssues: jest.fn(),
  appendIssueToProjectCache: jest.fn(),
  removeIssueFromProjectCache: jest.fn(),
  getIssueByUrl: jest.fn().mockResolvedValue(issue),
  getIssueByUrlForWritePreRead: jest.fn().mockResolvedValue(issue),
  getIssueBodyByUrl: jest.fn().mockResolvedValue(issue.body),
  createNewIssue: jest
    .fn<
      ReturnType<IssueRepository['createNewIssue']>,
      Parameters<IssueRepository['createNewIssue']>
    >()
    .mockResolvedValue(14),
  searchIssue: jest.fn().mockResolvedValue([]),
  listIssuesCreatedSince: jest
    .fn()
    .mockResolvedValue([
      { url: itemUrl, title: issue.title, number: '12', body: issue.body },
    ]),
  listRecentlyUpdatedIssues: jest.fn(),
  updateIssue: jest.fn(),
  updateIssueTitle: jest.fn(),
  updateIssueBody: jest.fn(),
  updateIssueCommentBody: jest.fn(),
  updateNextActionDate: jest.fn(),
  updateNextActionHour: jest.fn(),
  updateProjectTextField: jest.fn(),
  updateStory: jest.fn(),
  updateStoryOptionColor: jest.fn(),
  updateStatus: jest.fn(),
  clearProjectField: jest.fn(),
  createComment: jest.fn(),
  updateLabels: jest.fn(),
  removeLabel: jest.fn(),
  getOrCreateLabel: jest.fn(),
  updateAssigneeList: jest.fn(),
  searchIssues: jest.fn(),
  isRepositoryArchived: jest.fn(),
  getIssueSummariesByLabelAndState: jest.fn(),
  get: jest.fn().mockResolvedValue(issue),
  update: jest.fn(),
  findRelatedOpenPRs: jest.fn().mockResolvedValue([
    {
      url: pullRequestUrl,
      branchName: 'main',
      createdAt: now,
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE',
    },
  ]),
  findRelatedOpenPrUrls: jest.fn(),
  getOpenPullRequest: jest.fn().mockResolvedValue(null),
  getOpenPullRequestCiStatus: jest.fn(),
  getOpenPullRequests: jest.fn(),
  getPullRequestChangedFilePaths: jest.fn(),
  getAuthenticatedUserLogin: jest.fn().mockResolvedValue('author'),
  approvePullRequest: jest.fn(),
  mergePullRequest: jest.fn(),
  requestChangesWithInlineComment: jest.fn(),
  createPullRequestReviewComment: jest.fn(),
  closePullRequest: jest.fn(),
  closeIssueByUrl: jest.fn(),
  reopenIssueByUrl: jest.fn(),
  getLatestReopenedEventAt: jest.fn(),
  getIssueBodyEditHistory: jest.fn(),
  deletePullRequestBranch: jest.fn(),
  createCommentByUrl: jest.fn(),
  getAllOpened: jest.fn(),
  getStoryObjectMap: jest.fn(),
  addIssueToProject: jest.fn(),
  removeIssueFromProject: jest.fn(),
  updateStoryByProjectItemId: jest.fn(),
  setDependedIssueUrl: jest.fn(),
  replaceDependedIssueUrlField: jest.fn(),
  setIssueAgentField: jest.fn(),
  getIssueOrPullRequestBody: jest.fn().mockResolvedValue(issue.body),
  getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
  listPullRequestReviewComments: jest.fn().mockResolvedValue([]),
  getIssueOrPullRequestCrossReferences: jest.fn(),
  getPullRequestDetail: jest.fn().mockResolvedValue({
    title: 'PR',
    state: 'OPEN',
    merged: false,
    isDraft: false,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    headRefName: 'feature',
    baseRefName: 'main',
    author: 'author',
    files: [],
  }),
  getPullRequestCommits: jest.fn(),
  getIssueOrPullRequestState: jest.fn().mockResolvedValue({
    state: 'OPEN',
    merged: false,
    isPullRequest: false,
    title: issue.title,
    stateReason: '',
  }),
  getPullRequestSummary: jest.fn(),
  updateBranch: jest.fn(),
  deleteAllCommentsByUrl: jest.fn(),
});

type IssueAttachmentRepositoryFake = {
  [key in keyof IssueAttachmentRepository]: jest.Mock;
};

const createAttachmentRepositoryFake = (): IssueAttachmentRepositoryFake => ({
  uploadAttachment: jest.fn().mockResolvedValue([]),
});

const createOptionalOperationLedgerRepository = ():
  ConsoleOperationLedgerRepository | undefined => undefined;

const createContext = (repository: IssueRepository) => ({
  resolveProject: jest.fn().mockResolvedValue(project),
  resolveContentRepository: jest.fn().mockReturnValue(repository),
  resolveProjectRepository: null,
  projectItemLocator: {
    locate: jest.fn().mockResolvedValue({
      kind: 'found',
      location: {
        url: itemUrl,
        title: issue.title,
        labels: [],
        isPullRequest: false,
        updatedAt: now,
      },
    }),
  },
  attachmentRepository: createAttachmentRepositoryFake(),
  operationLedgerRepository: createOptionalOperationLedgerRepository(),
  isRepositoryConfigured: jest.fn().mockReturnValue(true),
  writeLogLine: jest.fn(),
  logError: jest.fn<void, [unknown]>(),
  now: jest.fn().mockReturnValue(now),
});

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

const displayedHeadSha = 'a'.repeat(40);

const createOperation = (
  kind: ConsoleOperation['kind'],
  value: ConsoleOperationValue,
  projectItemId: string | null = 'item-1',
): ConsoleOperation => ({
  operationId: 'operation-1',
  kind,
  projectItemId,
  value,
});

const foundItemLocate: ConsoleProjectItemLocateResult = {
  kind: 'found',
  location: {
    url: itemUrl,
    title: issue.title,
    labels: [],
    isPullRequest: false,
    updatedAt: now,
  },
};

describe('createGitHubConsoleIssueOperationKindApplier', () => {
  it('declares exactly the issue and pull-request operation kinds', () => {
    expect(
      createGitHubConsoleIssueOperationKindApplier(
        createContext(createIssueRepositoryFake()),
      ).kinds,
    ).toEqual([
      'Close',
      'Review',
      'Triage',
      'Comment',
      'DeleteAllComments',
      'AttachmentUpload',
      'ReviewComment',
      'CreateIssue',
      'CreateWorkflowIssue',
      'CreateTaskStatus',
      'IssueRename',
      'IssueBodyUpdate',
      'IssueCommentBodyUpdate',
      'ClientDiagnosticsBatch',
    ]);
  });

  const issueCases: Array<{
    name: string;
    operation: ConsoleOperation;
    expectedWrites: (
      repository: IssueRepository,
      context: ReturnType<typeof createContext>,
    ) => void;
  }> = [
    {
      name: 'close completed',
      operation: createOperation('Close', {
        kind: 'Close',
        isClosed: true,
        closeReason: 'completed',
      }),
      expectedWrites: (repository) => {
        expect(repository.closeIssueByUrl).toHaveBeenCalledWith(
          itemUrl,
          'completed',
        );
      },
    },
    {
      name: 'close not planned',
      operation: createOperation('Close', {
        kind: 'Close',
        isClosed: true,
        closeReason: 'notPlanned',
      }),
      expectedWrites: (repository) => {
        expect(repository.closeIssueByUrl).toHaveBeenCalledWith(
          itemUrl,
          'not_planned',
        );
      },
    },
    {
      name: 'reopen',
      operation: createOperation('Close', { kind: 'Close', isClosed: false }),
      expectedWrites: (repository) => {
        expect(repository.reopenIssueByUrl).toHaveBeenCalledWith(itemUrl);
      },
    },
    {
      name: 'comment with operation marker',
      operation: createOperation('Comment', {
        kind: 'Comment',
        commentBody: 'A comment',
      }),
      expectedWrites: (repository) => {
        expect(repository.createCommentByUrl).toHaveBeenCalledWith(
          itemUrl,
          `A comment\n${marker}`,
        );
      },
    },
    {
      name: 'delete all comments',
      operation: createOperation('DeleteAllComments', {
        kind: 'DeleteAllComments',
      }),
      expectedWrites: (repository) => {
        expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledWith(itemUrl);
      },
    },
    {
      name: 'rename issue',
      operation: createOperation('IssueRename', {
        kind: 'IssueRename',
        newTitle: 'Renamed',
      }),
      expectedWrites: (repository) => {
        expect(repository.updateIssueTitle).toHaveBeenCalledWith(
          issue,
          'Renamed',
        );
      },
    },
    {
      name: 'update issue body',
      operation: createOperation('IssueBodyUpdate', {
        kind: 'IssueBodyUpdate',
        body: 'Updated',
      }),
      expectedWrites: (repository) => {
        expect(repository.updateIssueBody).toHaveBeenCalledWith(
          { org: 'example', repo: 'repository', number: 12 },
          'Updated',
        );
      },
    },
    {
      name: 'update issue comment body',
      operation: createOperation('IssueCommentBodyUpdate', {
        kind: 'IssueCommentBodyUpdate',
        commentId: '1',
        body: 'Updated comment',
      }),
      expectedWrites: (repository) => {
        expect(repository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'example', repo: 'repository', commentId: 1 },
          'Updated comment',
        );
      },
    },
  ];

  it('rejects create task status without any GitHub write', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    context.isRepositoryConfigured.mockReturnValue(undefined);

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation(
          'CreateTaskStatus',
          {
            kind: 'CreateTaskStatus',
            nameWithOwner: 'example/repository',
            title: 'Task',
          },
          null,
        ),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(repository.createNewIssue).not.toHaveBeenCalled();
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it('creates one task issue and returns its URL when issue writes are enabled', async () => {
    const repository = createIssueRepositoryFake();
    repository.listIssuesCreatedSince.mockResolvedValue([]);
    repository.createNewIssue.mockResolvedValue(14);
    const context = createContext(repository);
    context.isRepositoryConfigured.mockReturnValue(true);
    const operation = createOperation(
      'CreateTaskStatus',
      {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({
      kind: 'applied',
      createdIssueUrl: 'https://github.com/example/repository/issues/14',
    });
    expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(repository.createNewIssue).toHaveBeenCalledWith(
      'example',
      'repository',
      'Task from comment',
      expect.stringContaining(marker),
      expect.any(Array),
      expect.any(Array),
    );
  });

  it.each(['', '   '])(
    'rejects a CreateTaskStatus with a blank title (%j) without creating an issue',
    async (title) => {
      const repository = createIssueRepositoryFake();
      const context = createContext(repository);
      const operation = createOperation(
        'CreateTaskStatus',
        {
          kind: 'CreateTaskStatus',
          nameWithOwner: 'example/repository',
          title,
        },
        null,
      );

      await expect(
        createGitHubConsoleIssueOperationKindApplier(context).apply(
          'example',
          operation,
        ),
      ).resolves.toEqual({
        kind: 'rejected',
        reason: 'operationNotApplicable',
      });
      expect(repository.listIssuesCreatedSince).not.toHaveBeenCalled();
      expect(repository.createNewIssue).not.toHaveBeenCalled();
    },
  );

  it('creates the V1 task body with the item URL, title, and blockquoted comment', async () => {
    const repository = createIssueRepositoryFake();
    repository.listIssuesCreatedSince.mockResolvedValue([]);
    const context = createContext(repository);
    const createTaskStatusValue: Extract<
      ConsoleOperationValue,
      { kind: 'CreateTaskStatus' }
    > = {
      kind: 'CreateTaskStatus',
      nameWithOwner: 'example/repository',
      title: 'Task from comment',
      commentBody: 'First line\nSecond line',
      itemUrl: 'https://github.com/example/repository/issues/7',
      itemTitle: 'Item title',
    };
    const operation = createOperation(
      'CreateTaskStatus',
      createTaskStatusValue,
      null,
    );

    await createGitHubConsoleIssueOperationKindApplier(context).apply(
      'example',
      operation,
    );

    expect(repository.createNewIssue).toHaveBeenCalledWith(
      'example',
      'repository',
      'Task from comment',
      expect.stringContaining(
        'https://github.com/example/repository/issues/7\n\nItem title\n\n\n\n\n\n> First line\n> Second line',
      ),
      expect.any(Array),
      expect.any(Array),
    );
    expect(repository.createNewIssue.mock.calls[0]?.[3]).toContain(
      'https://github.com/example/repository/issues/7\n\nItem title\n\n\n\n\n\n> First line\n> Second line\n' +
        marker,
    );
  });

  it('propagates a listIssuesCreatedSince failure without creating an issue', async () => {
    const repository = createIssueRepositoryFake();
    const error = new Error('list failed');
    repository.listIssuesCreatedSince.mockRejectedValue(error);
    const operation = createOperation(
      'CreateTaskStatus',
      {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(
        createContext(repository),
      ).apply('example', operation),
    ).rejects.toBe(error);
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it('propagates a createNewIssue failure', async () => {
    const repository = createIssueRepositoryFake();
    repository.listIssuesCreatedSince.mockResolvedValue([]);
    const error = new Error('create failed');
    repository.createNewIssue.mockRejectedValue(error);
    const operation = createOperation(
      'CreateTaskStatus',
      {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(
        createContext(repository),
      ).apply('example', operation),
    ).rejects.toBe(error);
  });

  it('reuses the marked task issue on a repeated operation instead of creating another issue', async () => {
    const repository = createIssueRepositoryFake();
    const createdIssueUrl = 'https://github.com/example/repository/issues/14';
    repository.listIssuesCreatedSince.mockResolvedValue([
      {
        url: createdIssueUrl,
        title: 'Task from comment',
        number: '14',
        body: `Task body\n${marker}`,
      },
    ]);
    const context = createContext(repository);
    context.isRepositoryConfigured.mockReturnValue(true);
    const operation = createOperation(
      'CreateTaskStatus',
      {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'applied', createdIssueUrl });
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it('creates the task issue once when the same create operation is sent twice', async () => {
    const repository = createIssueRepositoryFake();
    const createdIssueUrl = 'https://github.com/example/repository/issues/14';
    const createdIssues: Array<{
      url: string;
      title: string;
      number: string;
      body: string;
    }> = [];
    repository.listIssuesCreatedSince.mockImplementation(
      async () => createdIssues,
    );
    repository.createNewIssue.mockImplementation(
      async (_owner, _repo, title, body) => {
        createdIssues.push({ url: createdIssueUrl, title, number: '14', body });
        return 14;
      },
    );
    const context = createContext(repository);
    context.isRepositoryConfigured.mockReturnValue(true);
    const operation = createOperation(
      'CreateTaskStatus',
      {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
      null,
    );
    const applier = createGitHubConsoleIssueOperationKindApplier(context);

    const first = await applier.apply('example', operation);
    const second = await applier.apply('example', operation);

    expect(first).toEqual({ kind: 'applied', createdIssueUrl });
    expect(second).toEqual(first);
    expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
  });

  it('rejects task creation when issue writes are disabled', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    context.isRepositoryConfigured.mockReturnValue(undefined);
    const operation = createOperation(
      'CreateTaskStatus',
      {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it('rejects task creation when the target repository is not configured', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    context.isRepositoryConfigured.mockReturnValue(false);
    const operation = createOperation(
      'CreateTaskStatus',
      {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it.each(issueCases)(
    'applies $name with the exact write',
    async ({ operation, expectedWrites }) => {
      const repository = createIssueRepositoryFake();
      const context = createContext(repository);
      if (
        operation.kind === 'Close' &&
        operation.value?.kind === 'Close' &&
        !operation.value.isClosed
      ) {
        repository.getIssueOrPullRequestState.mockResolvedValue({
          state: 'CLOSED',
          merged: false,
          isPullRequest: false,
          title: issue.title,
          stateReason: '',
        });
      }
      const applier = createGitHubConsoleIssueOperationKindApplier(context);
      await expect(applier.apply('example', operation)).resolves.toEqual({
        kind: 'applied',
      });
      expectedWrites(repository, context);
      if (
        operation.kind === 'Close' &&
        operation.value?.kind === 'Close' &&
        !operation.value.isClosed
      ) {
        repository.reopenIssueByUrl.mockClear();
        repository.getIssueOrPullRequestState.mockResolvedValue({
          state: 'OPEN',
          merged: false,
          isPullRequest: false,
          title: issue.title,
          stateReason: '',
        });
        await expect(applier.apply('example', operation)).resolves.toEqual({
          kind: 'applied',
        });
        expect(repository.reopenIssueByUrl).not.toHaveBeenCalled();
      }
    },
  );

  it('writes all marker-bearing comments and updates triage status', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    const applier = createGitHubConsoleIssueOperationKindApplier(context);
    await applier.apply(
      'example',
      createOperation('Triage', {
        kind: 'Triage',
        triageAction: 'unnecessary',
        commentBody: 'Not needed',
        issueCommentBody: 'Recorded',
      }),
    );
    expect(repository.createCommentByUrl).toHaveBeenNthCalledWith(
      1,
      pullRequestUrl,
      `Not needed\n${marker}`,
    );
    expect(repository.createCommentByUrl).toHaveBeenNthCalledWith(
      2,
      itemUrl,
      `Recorded\n${marker}`,
    );
    expect(repository.closePullRequest).toHaveBeenCalledWith(pullRequestUrl);
    expect(repository.updateStatus).toHaveBeenCalledWith(
      project,
      issue,
      'awaiting',
    );
  });

  it.each([
    {
      name: 'request changes',
      operation: createOperation('Review', {
        kind: 'Review',
        reviewAction: 'requestChanges',
        commentBody: 'Please revise',
      }),
    },
    {
      name: 'review comment',
      operation: createOperation('ReviewComment', {
        kind: 'ReviewComment',
        path: 'src/index.ts',
        line: 3,
        side: 'RIGHT',
        body: 'Inline',
      }),
    },
  ])('writes the marker for $name', async ({ operation }) => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    context.projectItemLocator.locate = jest.fn().mockResolvedValue({
      kind: 'found',
      location: {
        ...foundItemLocate.location,
        url: pullRequestUrl,
        isPullRequest: true,
      },
    });
    await createGitHubConsoleIssueOperationKindApplier(context).apply(
      'example',
      operation,
    );
    if (operation.kind === 'Review') {
      expect(repository.requestChangesWithInlineComment).toHaveBeenCalledWith(
        pullRequestUrl,
        null,
        `Please revise\n${marker}`,
        null,
      );
    } else {
      expect(repository.createPullRequestReviewComment).toHaveBeenCalledWith(
        pullRequestUrl,
        'src/index.ts',
        3,
        'RIGHT',
        `Inline\n${marker}`,
      );
    }
  });

  it('applies approve and merge only for a passing open pull request', async () => {
    const repository = createIssueRepositoryFake();
    repository.getAuthenticatedUserLogin.mockResolvedValue('reviewer');
    repository.getOpenPullRequest.mockResolvedValue({
      url: pullRequestUrl,
      branchName: 'main',
      createdAt: now,
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE',
    });
    const context = createContext(repository);
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Review', parsedApproveAndMergeValue(displayedHeadSha)),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.approvePullRequest).toHaveBeenCalledWith(
      pullRequestUrl,
      displayedHeadSha,
    );
    expect(repository.mergePullRequest).toHaveBeenCalledWith(
      pullRequestUrl,
      displayedHeadSha,
    );
    expect(repository.updateStatus).toHaveBeenCalledWith(
      project,
      issue,
      'awaiting',
    );
    repository.approvePullRequest.mockClear();
    repository.mergePullRequest.mockClear();
    repository.getAuthenticatedUserLogin.mockResolvedValue('author');
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Review', parsedApproveAndMergeValue(displayedHeadSha)),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.approvePullRequest).not.toHaveBeenCalled();
    expect(repository.mergePullRequest).toHaveBeenCalledWith(
      pullRequestUrl,
      displayedHeadSha,
    );
  });

  it('rejects approve and merge that carries no displayed head SHA before any GitHub write', async () => {
    const repository = createIssueRepositoryFake();
    repository.getAuthenticatedUserLogin.mockResolvedValue('reviewer');
    const context = createContext(repository);

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Review', {
          kind: 'Review',
          reviewAction: 'approveAndMerge',
          commentBody: null,
        }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(repository.approvePullRequest).not.toHaveBeenCalled();
    expect(repository.mergePullRequest).not.toHaveBeenCalled();
    const loggedMessages = jest
      .mocked(context.logError)
      .mock.calls.map(([error]) =>
        error instanceof Error ? error.message : '',
      );
    expect(loggedMessages).toContainEqual(
      expect.stringContaining('no displayed head SHA'),
    );
  });

  it('passes the displayed head SHA to approve and merge', async () => {
    const repository = createIssueRepositoryFake();
    repository.getAuthenticatedUserLogin.mockResolvedValue('reviewer');
    repository.getOpenPullRequest.mockResolvedValue({
      url: pullRequestUrl,
      branchName: 'main',
      createdAt: now,
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE',
    });
    const context = createContext(repository);

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Review', parsedApproveAndMergeValue(displayedHeadSha)),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.approvePullRequest).toHaveBeenCalledWith(
      pullRequestUrl,
      displayedHeadSha,
    );
    expect(repository.mergePullRequest).toHaveBeenCalledWith(
      pullRequestUrl,
      displayedHeadSha,
    );
  });

  it('rejects approve and merge when the displayed head has changed', async () => {
    const repository = createIssueRepositoryFake();
    repository.getAuthenticatedUserLogin.mockResolvedValue('reviewer');
    repository.getOpenPullRequest.mockResolvedValue({
      url: pullRequestUrl,
      branchName: 'main',
      createdAt: now,
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE',
    });
    repository.mergePullRequest.mockRejectedValue(
      new Error('GitHub API error: HTTP 409 head changed'),
    );
    const context = createContext(repository);

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Review', parsedApproveAndMergeValue('a'.repeat(40))),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      reason: 'operationNotApplicable',
    });
    expect(repository.createCommentByUrl).not.toHaveBeenCalled();
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it('handles every approve and merge error branch', async () => {
    const errorCases: Array<{
      name: string;
      approveError?: Error;
      mergeError?: Error;
      expectedResult:
        | { kind: 'applied' }
        | { kind: 'rejected'; reason: 'operationNotApplicable' }
        | { kind: 'rejected'; reason: 'pullRequestNotMergeable' }
        | { kind: 'retryable'; reason: 'githubRequestFailed' };
      expectedMergeCalls: number;
      expectedLogError: Error | null;
    }> = [
      {
        name: 'approve HTTP 422',
        approveError: new Error('GitHub API error: HTTP 422'),
        expectedResult: { kind: 'applied' },
        expectedMergeCalls: 1,
        expectedLogError: new Error('GitHub API error: HTTP 422'),
      },
      {
        name: 'approve HTTP 409 because the displayed head changed',
        approveError: new Error('GitHub API error: HTTP 409'),
        expectedResult: { kind: 'rejected', reason: 'operationNotApplicable' },
        expectedMergeCalls: 0,
        expectedLogError: null,
      },
      {
        name: 'approve other error',
        approveError: new Error('GitHub API error: HTTP 500'),
        expectedResult: { kind: 'retryable', reason: 'githubRequestFailed' },
        expectedMergeCalls: 0,
        expectedLogError: new Error('GitHub API error: HTTP 500'),
      },
      {
        name: 'merge HTTP 409 because the displayed head changed',
        mergeError: new Error('GitHub API error: HTTP 409'),
        expectedResult: { kind: 'rejected', reason: 'operationNotApplicable' },
        expectedMergeCalls: 1,
        expectedLogError: null,
      },
      {
        name: 'merge HTTP 405',
        mergeError: new Error('GitHub API error: HTTP 405'),
        expectedResult: { kind: 'applied' },
        expectedMergeCalls: 1,
        expectedLogError: null,
      },
      {
        name: 'merge workflow HTTP 403',
        mergeError: new Error('GitHub API error: HTTP 403 workflow'),
        expectedResult: { kind: 'rejected', reason: 'pullRequestNotMergeable' },
        expectedMergeCalls: 1,
        expectedLogError: null,
      },
      {
        name: 'merge other error',
        mergeError: new Error('GitHub API error: HTTP 500'),
        expectedResult: { kind: 'retryable', reason: 'githubRequestFailed' },
        expectedMergeCalls: 1,
        expectedLogError: new Error('GitHub API error: HTTP 500'),
      },
    ];

    for (const errorCase of errorCases) {
      const repository = createIssueRepositoryFake();
      repository.getAuthenticatedUserLogin.mockResolvedValue('reviewer');
      repository.getOpenPullRequest.mockResolvedValue({
        url: pullRequestUrl,
        branchName: 'main',
        createdAt: now,
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        reviewDecision: null,
        ciStatusAvailability: 'AVAILABLE',
      });
      if (errorCase.approveError !== undefined)
        repository.approvePullRequest.mockRejectedValue(errorCase.approveError);
      if (errorCase.mergeError !== undefined)
        repository.mergePullRequest.mockRejectedValue(errorCase.mergeError);
      const context = createContext(repository);

      await expect(
        createGitHubConsoleIssueOperationKindApplier(context).apply(
          'example',
          createOperation(
            'Review',
            parsedApproveAndMergeValue(displayedHeadSha),
          ),
        ),
      ).resolves.toEqual(errorCase.expectedResult);
      expect(repository.mergePullRequest).toHaveBeenCalledTimes(
        errorCase.expectedMergeCalls,
      );
      if (errorCase.expectedLogError === null) {
        expect(context.logError).not.toHaveBeenCalled();
      } else {
        expect(context.logError).toHaveBeenCalledWith(
          errorCase.expectedLogError,
        );
      }
    }
  });

  it('applies approve and merge when a retry finds the pull request already merged', async () => {
    const repository = createIssueRepositoryFake();
    repository.getIssueOrPullRequestState.mockResolvedValue({
      state: 'MERGED',
      merged: true,
      isPullRequest: true,
      title: 'PR',
      stateReason: '',
    });
    const context = createContext(repository);
    context.projectItemLocator.locate = jest.fn().mockResolvedValue({
      kind: 'found',
      location: {
        ...foundItemLocate.location,
        url: pullRequestUrl,
        isPullRequest: true,
      },
    });
    const operation = createOperation(
      'Review',
      parsedApproveAndMergeValue(displayedHeadSha),
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.updateStatus).toHaveBeenCalledWith(
      project,
      issue,
      'awaiting',
    );
    expect(repository.approvePullRequest).not.toHaveBeenCalled();
    expect(repository.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'merged PR',
      state: { state: 'MERGED', merged: true, stateReason: '' },
    },
    {
      name: 'closed with another reason',
      state: { state: 'CLOSED', merged: false, stateReason: 'not_planned' },
    },
  ])('rejects $name without writing', async ({ state }) => {
    const repository = createIssueRepositoryFake();
    repository.getIssueOrPullRequestState.mockResolvedValue({
      state: state.state,
      merged: state.merged,
      isPullRequest: true,
      title: 'PR',
      stateReason: state.stateReason,
    });
    repository.getOpenPullRequest.mockResolvedValue(null);
    const context = createContext(repository);
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Close', {
          kind: 'Close',
          isClosed: true,
          closeReason: 'completed',
        }),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      reason: 'projectItemClosedElsewhere',
    });
    expect(repository.closePullRequest).not.toHaveBeenCalled();
  });

  it('rejects review when CI is not passed or no related PR exists', async () => {
    const repository = createIssueRepositoryFake();
    repository.findRelatedOpenPRs.mockResolvedValue([]);
    const context = createContext(repository);
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Review', parsedApproveAndMergeValue(displayedHeadSha)),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      reason: 'projectItemClosedElsewhere',
    });
    repository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: pullRequestUrl,
        branchName: 'main',
        createdAt: now,
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        reviewDecision: null,
        ciStatusAvailability: 'AVAILABLE',
      },
    ]);
    repository.getOpenPullRequest.mockResolvedValue({
      url: pullRequestUrl,
      branchName: 'main',
      createdAt: now,
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE',
    });
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Review', parsedApproveAndMergeValue(displayedHeadSha)),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'pullRequestNotMergeable' });
  });

  it('reads approve and merge as applied from a closed related merged PR after retry', async () => {
    const repository = createIssueRepositoryFake();
    const firstPullRequest: RelatedPullRequest = {
      url: pullRequestUrl,
      branchName: 'main',
      createdAt: now,
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE',
    };
    const mergedPullRequest: RelatedPullRequest = {
      ...firstPullRequest,
      url: secondPullRequestUrl,
    };
    repository.findRelatedOpenPRs.mockImplementation(
      (_url, options: Parameters<IssueRepository['findRelatedOpenPRs']>[1]) =>
        options?.includeClosedPullRequests
          ? [firstPullRequest, mergedPullRequest]
          : [],
    );
    repository.getIssueOrPullRequestState.mockImplementation(
      async (url: string) => ({
        state: url === secondPullRequestUrl ? 'MERGED' : 'CLOSED',
        merged: url === secondPullRequestUrl,
        isPullRequest: true,
        title: 'PR',
        stateReason: '',
      }),
    );
    repository.getIssueByUrl.mockResolvedValue({
      ...issue,
      status: 'Awaiting Workspace',
    });
    const context = createContext(repository);
    const operation = createOperation(
      'Review',
      parsedApproveAndMergeValue(displayedHeadSha),
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(
        context,
      ).readApplicationState('example', operation),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.findRelatedOpenPRs).toHaveBeenNthCalledWith(2, itemUrl, {
      includeClosedPullRequests: true,
      includeCiStatusUnavailable: true,
    });
  });

  it('reads unnecessary triage as applied from a closed related PR after retry', async () => {
    const repository = createIssueRepositoryFake();
    const firstPullRequest: RelatedPullRequest = {
      url: pullRequestUrl,
      branchName: 'main',
      createdAt: now,
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE',
    };
    const closedPullRequest: RelatedPullRequest = {
      ...firstPullRequest,
      url: secondPullRequestUrl,
    };
    repository.findRelatedOpenPRs.mockImplementation(
      (_url, options: Parameters<IssueRepository['findRelatedOpenPRs']>[1]) =>
        options?.includeClosedPullRequests
          ? [firstPullRequest, closedPullRequest]
          : [],
    );
    repository.getIssueOrPullRequestState.mockResolvedValue({
      state: 'CLOSED',
      merged: false,
      isPullRequest: true,
      title: 'PR',
      stateReason: '',
    });
    repository.getIssueOrPullRequestComments.mockImplementation(
      async (url: string) =>
        url === secondPullRequestUrl
          ? [
              {
                id: 1,
                author: 'author',
                body: `PR comment\n${marker}`,
                createdAt: now,
              },
              {
                id: 2,
                author: 'author',
                body: `Issue comment\n${marker}`,
                createdAt: now,
              },
            ]
          : [],
    );
    const context = createContext(repository);
    const operation = createOperation('Triage', {
      kind: 'Triage',
      triageAction: 'unnecessary',
      commentBody: 'PR comment',
      issueCommentBody: 'Issue comment',
    });

    await expect(
      createGitHubConsoleIssueOperationKindApplier(
        context,
      ).readApplicationState('example', operation),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.findRelatedOpenPRs).toHaveBeenNthCalledWith(2, itemUrl, {
      includeClosedPullRequests: true,
      includeCiStatusUnavailable: true,
    });
  });

  it('snoozes without claiming the operation is already applied', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    const operation = createOperation('Triage', {
      kind: 'Triage',
      triageAction: 'snooze1Hour',
      commentBody: 'Later',
      issueCommentBody: null,
    });
    const applier = createGitHubConsoleIssueOperationKindApplier(context);
    await expect(applier.apply('example', operation)).resolves.toEqual({
      kind: 'applied',
    });
    await expect(
      applier.readApplicationState('example', operation),
    ).resolves.toEqual({ kind: 'notApplied' });
    expect(repository.updateNextActionHour).toHaveBeenCalledWith(
      project,
      issue,
      13,
    );
    expect(repository.createCommentByUrl).toHaveBeenCalledWith(
      itemUrl,
      `Later\n${marker}`,
    );
  });

  it('does not duplicate comments or review comments when the marker exists', async () => {
    const repository = createIssueRepositoryFake();
    repository.getIssueOrPullRequestComments.mockResolvedValue([
      { id: 1, author: 'author', body: marker, createdAt: now },
    ]);
    repository.listPullRequestReviewComments.mockResolvedValue([
      {
        path: 'src/index.ts',
        line: 1,
        side: 'RIGHT',
        body: marker,
        createdAt: now,
      },
    ]);
    const context = createContext(repository);
    context.projectItemLocator.locate = jest.fn().mockResolvedValue({
      kind: 'found',
      location: {
        ...foundItemLocate.location,
        url: pullRequestUrl,
        isPullRequest: true,
      },
    });
    const applier = createGitHubConsoleIssueOperationKindApplier(context);
    await applier.apply(
      'example',
      createOperation('Comment', { kind: 'Comment', commentBody: 'duplicate' }),
    );
    await applier.apply(
      'example',
      createOperation('ReviewComment', {
        kind: 'ReviewComment',
        path: 'src/index.ts',
        line: 1,
        side: 'RIGHT',
        body: 'duplicate',
      }),
    );
    expect(repository.createCommentByUrl).not.toHaveBeenCalled();
    expect(repository.createPullRequestReviewComment).not.toHaveBeenCalled();
  });

  it('posts the uploaded attachment markdown and operation marker once', async () => {
    const repository = createIssueRepositoryFake();
    const attachmentRepository = createAttachmentRepositoryFake();
    attachmentRepository.uploadAttachment.mockResolvedValue([
      { fileName: 'a.txt', status: 'uploaded', markdown: '![a](url)' },
    ]);
    const context = createContext(repository);
    context.attachmentRepository = attachmentRepository;
    const operation = createOperation('AttachmentUpload', {
      kind: 'AttachmentUpload',
      fileName: 'a.txt',
      contentBase64: 'YQ==',
    });
    const applier = createGitHubConsoleIssueOperationKindApplier(context);

    await expect(applier.apply('example', operation)).resolves.toEqual({
      kind: 'applied',
    });
    expect(repository.createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(repository.createCommentByUrl).toHaveBeenCalledWith(
      itemUrl,
      `![a](url)\n${marker}`,
    );
    expect(attachmentRepository.uploadAttachment).toHaveBeenCalledWith({
      issueOrPullRequestUrl: itemUrl,
      fileName: 'a.txt',
      content: Buffer.from('a'),
    });
    expect(repository.getIssueOrPullRequestBody).not.toHaveBeenCalled();
    expect(repository.updateIssueBody).not.toHaveBeenCalled();
  });

  it('does not upload or post again after a marked attachment comment exists', async () => {
    const repository = createIssueRepositoryFake();
    repository.getIssueOrPullRequestComments.mockResolvedValue([
      { id: 1, author: 'author', body: `![a](url)\n${marker}`, createdAt: now },
    ]);
    const attachmentRepository = createAttachmentRepositoryFake();
    const context = createContext(repository);
    context.attachmentRepository = attachmentRepository;
    const operation = createOperation('AttachmentUpload', {
      kind: 'AttachmentUpload',
      fileName: 'a.txt',
      contentBase64: 'YQ==',
    });
    const applier = createGitHubConsoleIssueOperationKindApplier(context);

    await expect(applier.apply('example', operation)).resolves.toEqual({
      kind: 'applied',
    });
    expect(attachmentRepository.uploadAttachment).not.toHaveBeenCalled();
    expect(repository.createCommentByUrl).not.toHaveBeenCalled();
  });

  it('retries upload and comment after upload succeeded but comment posting failed', async () => {
    const repository = createIssueRepositoryFake();
    repository.createCommentByUrl.mockRejectedValueOnce(
      new Error('write failed'),
    );
    const attachmentRepository = createAttachmentRepositoryFake();
    attachmentRepository.uploadAttachment.mockResolvedValue([
      { fileName: 'a.txt', status: 'uploaded', markdown: '![a](url)' },
    ]);
    const context = createContext(repository);
    context.attachmentRepository = attachmentRepository;
    const operation = createOperation('AttachmentUpload', {
      kind: 'AttachmentUpload',
      fileName: 'a.txt',
      contentBase64: 'YQ==',
    });
    const applier = createGitHubConsoleIssueOperationKindApplier(context);

    await expect(applier.apply('example', operation)).resolves.toEqual({
      kind: 'retryable',
      reason: 'githubRequestFailed',
    });
    await expect(applier.apply('example', operation)).resolves.toEqual({
      kind: 'applied',
    });
    expect(attachmentRepository.uploadAttachment).toHaveBeenCalledTimes(2);
    expect(repository.createCommentByUrl).toHaveBeenCalledTimes(2);
    expect(repository.createCommentByUrl).toHaveBeenLastCalledWith(
      itemUrl,
      `![a](url)\n${marker}`,
    );
  });

  it('replays an attachment operation after a process stops between upload and comment', async () => {
    const repository = createIssueRepositoryFake();
    const comments: IssueComment[] = [];
    let commentCallResolve: () => void = () => undefined;
    const commentCalled = new Promise<void>((resolve) => {
      commentCallResolve = resolve;
    });
    repository.getIssueOrPullRequestComments.mockImplementation(async () => [
      ...comments,
    ]);
    repository.createCommentByUrl
      .mockImplementationOnce(() => {
        commentCallResolve();
        return new Promise<never>(() => undefined);
      })
      .mockImplementation(async (_url: string, body: string) => {
        comments.push({
          id: comments.length + 1,
          author: 'author',
          body,
          createdAt: now,
        });
      });
    const firstAttachmentRepository = createAttachmentRepositoryFake();
    firstAttachmentRepository.uploadAttachment.mockResolvedValue('![a](url)');
    const secondAttachmentRepository = createAttachmentRepositoryFake();
    secondAttachmentRepository.uploadAttachment.mockResolvedValue('![a](url)');
    const firstContext = createContext(repository);
    firstContext.attachmentRepository = firstAttachmentRepository;
    const secondContext = createContext(repository);
    secondContext.attachmentRepository = secondAttachmentRepository;
    let ledger: ConsoleOperationLedger = { entries: [] };
    const operationLedgerRepository = {
      load: async () => ledger,
      save: async (
        _projectCode: string,
        nextLedger: ConsoleOperationLedger,
      ) => {
        ledger = nextLedger;
      },
    };
    const createDependencies = (context: ReturnType<typeof createContext>) => ({
      operationApplier: consoleOperationDispatcher([
        createGitHubConsoleIssueOperationKindApplier(context),
      ]),
      operationLedgerRepository,
      projectItemSource: {
        readCurrent: jest.fn().mockResolvedValue({
          kind: 'found' as const,
          projectItems: [],
        }),
      },
      changeLogRepository: {
        load: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
      },
    });
    const operation = createOperation('AttachmentUpload', {
      kind: 'AttachmentUpload',
      fileName: 'a.txt',
      contentBase64: 'YQ==',
    });

    const firstApply = consoleOperationApply(createDependencies(firstContext))(
      'example',
      operation,
    );
    await commentCalled;
    expect(ledger.entries).toEqual([
      { operation, outcome: { kind: 'applying' } },
    ]);

    const secondApply = consoleOperationApply(
      createDependencies(secondContext),
    )('example', operation);

    await expect(secondApply).resolves.toEqual({ kind: 'applied' });
    expect(comments).toEqual([
      {
        id: 1,
        author: 'author',
        body: `![a](url)\n${marker}`,
        createdAt: now,
      },
    ]);
    expect(ledger.entries).toEqual([
      { operation, outcome: { kind: 'applied' } },
    ]);
    expect(firstAttachmentRepository.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(secondAttachmentRepository.uploadAttachment).toHaveBeenCalledTimes(
      0,
    );
    expect(repository.createCommentByUrl).toHaveBeenCalledTimes(2);

    await expect(
      consoleOperationApply(createDependencies(secondContext))(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(secondAttachmentRepository.uploadAttachment).toHaveBeenCalledTimes(
      0,
    );
    expect(repository.createCommentByUrl).toHaveBeenCalledTimes(2);
    void firstApply;
  });

  it('returns retryable when attachment upload rejects', async () => {
    const repository = createIssueRepositoryFake();
    const attachmentRepository = createAttachmentRepositoryFake();
    const failure = new Error('upload failed');
    attachmentRepository.uploadAttachment.mockRejectedValue(failure);
    const context = createContext(repository);
    context.attachmentRepository = attachmentRepository;

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('AttachmentUpload', {
          kind: 'AttachmentUpload',
          fileName: 'a.txt',
          contentBase64: 'YQ==',
        }),
      ),
    ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
    expect(repository.createCommentByUrl).not.toHaveBeenCalled();
  });

  it('returns retryable for a failed upload result without posting a comment', async () => {
    const repository = createIssueRepositoryFake();
    const attachmentRepository = createAttachmentRepositoryFake();
    attachmentRepository.uploadAttachment.mockResolvedValue([
      {
        fileName: 'a.txt',
        status: 'failed',
        error: 'upload failed',
        permanent: false,
      },
    ]);
    const context = createContext(repository);
    context.attachmentRepository = attachmentRepository;

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('AttachmentUpload', {
          kind: 'AttachmentUpload',
          fileName: 'a.txt',
          contentBase64: 'YQ==',
        }),
      ),
    ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
    expect(repository.createCommentByUrl).not.toHaveBeenCalled();
  });

  it('returns retryable when attachment comment posting rejects', async () => {
    const repository = createIssueRepositoryFake();
    repository.createCommentByUrl.mockRejectedValue(new Error('write failed'));
    const attachmentRepository = createAttachmentRepositoryFake();
    attachmentRepository.uploadAttachment.mockResolvedValue('![a](url)');
    const context = createContext(repository);
    context.attachmentRepository = attachmentRepository;

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('AttachmentUpload', {
          kind: 'AttachmentUpload',
          fileName: 'a.txt',
          contentBase64: 'YQ==',
        }),
      ),
    ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
  });

  it('reads attachment application state from the marked comment', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    const operation = createOperation('AttachmentUpload', {
      kind: 'AttachmentUpload',
      fileName: 'a.txt',
      contentBase64: 'YQ==',
    });

    await expect(
      createGitHubConsoleIssueOperationKindApplier(
        context,
      ).readApplicationState('example', operation),
    ).resolves.toEqual({ kind: 'notApplied' });
    repository.getIssueOrPullRequestComments.mockResolvedValue([
      { id: 1, author: 'author', body: marker, createdAt: now },
    ]);
    await expect(
      createGitHubConsoleIssueOperationKindApplier(
        context,
      ).readApplicationState('example', operation),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.getIssueOrPullRequestBody).not.toHaveBeenCalled();
  });

  it.each([
    [
      'comment',
      createOperation('Comment', { kind: 'Comment', commentBody: 'comment' }),
      false,
    ],
    [
      'snooze',
      createOperation('Triage', {
        kind: 'Triage',
        triageAction: 'snooze1Day',
        commentBody: null,
        issueCommentBody: null,
      }),
      false,
    ],
    [
      'attachment',
      createOperation('AttachmentUpload', {
        kind: 'AttachmentUpload',
        fileName: 'a.txt',
        contentBase64: 'YQ==',
      }),
      false,
    ],
    [
      'diagnostics',
      createOperation(
        'ClientDiagnosticsBatch',
        { kind: 'ClientDiagnosticsBatch', events: [] },
        null,
      ),
      false,
    ],
  ])(
    'reads %s as notApplied when the effect is absent',
    async (_name, operation, _unused) => {
      const repository = createIssueRepositoryFake();
      const context = createContext(repository);
      await expect(
        createGitHubConsoleIssueOperationKindApplier(
          context,
        ).readApplicationState('example', operation),
      ).resolves.toEqual({ kind: 'notApplied' });
    },
  );

  it('reads applied state from the current value for close, rename, body, and comment body', async () => {
    const cases: Array<{
      operation: ConsoleOperation;
      setup: (repository: IssueRepositoryFake) => void;
    }> = [
      {
        operation: createOperation('Close', {
          kind: 'Close',
          isClosed: true,
          closeReason: 'completed',
        }),
        setup: (repository) =>
          repository.getIssueOrPullRequestState.mockResolvedValue({
            state: 'CLOSED',
            merged: false,
            isPullRequest: false,
            title: issue.title,
            stateReason: 'completed',
          }),
      },
      {
        operation: createOperation('IssueRename', {
          kind: 'IssueRename',
          newTitle: 'Issue',
        }),
        setup: () => undefined,
      },
      {
        operation: createOperation('IssueBodyUpdate', {
          kind: 'IssueBodyUpdate',
          body: 'body',
        }),
        setup: () => undefined,
      },
      {
        operation: createOperation('IssueCommentBodyUpdate', {
          kind: 'IssueCommentBodyUpdate',
          commentId: '1',
          body: marker,
        }),
        setup: (repository) =>
          repository.getIssueOrPullRequestComments.mockResolvedValue([
            { id: 1, author: 'author', body: marker, createdAt: now },
          ]),
      },
    ];
    for (const testCase of cases) {
      const repository = createIssueRepositoryFake();
      testCase.setup(repository);
      const context = createContext(repository);
      await expect(
        createGitHubConsoleIssueOperationKindApplier(
          context,
        ).readApplicationState('example', testCase.operation),
      ).resolves.toEqual({ kind: 'applied' });
    }
  });

  it('creates issues with a marker, searches duplicates, and does not create again on retry', async () => {
    const repository = createIssueRepositoryFake();
    repository.listIssuesCreatedSince.mockResolvedValue([]);
    repository.createNewIssue.mockResolvedValue(14);
    const context = createContext(repository);
    const operation = createOperation(
      'CreateIssue',
      {
        kind: 'CreateIssue',
        nameWithOwner: 'example/repository',
        title: 'New issue',
        body: 'Body',
        storyName: 'Operations',
        agentOptionId: 'agent-1',
        referenceUrl: itemUrl,
      },
      null,
    );
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.createNewIssue).toHaveBeenCalledWith(
      'example',
      'repository',
      'New issue',
      `Body\nRelated: ${itemUrl}\n${marker}`,
      ['author'],
      [],
    );
    expect(repository.addIssueToProject).toHaveBeenCalledWith(
      project,
      'https://github.com/example/repository/issues/14',
    );
    repository.listIssuesCreatedSince.mockResolvedValue([
      {
        url: 'https://github.com/example/repository/issues/14',
        title: 'New issue',
        number: '14',
        body: `Body\nRelated: ${itemUrl}\n${marker}`,
      },
    ]);
    await createGitHubConsoleIssueOperationKindApplier(context).apply(
      'example',
      operation,
    );
    expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
  });

  it('keeps another operation settled while saving an attachment outcome', async () => {
    const repository = createIssueRepositoryFake();
    const attachmentRepository = createAttachmentRepositoryFake();
    attachmentRepository.uploadAttachment.mockResolvedValue('![a](url)');
    const operation = createOperation('AttachmentUpload', {
      kind: 'AttachmentUpload',
      fileName: 'a.txt',
      contentBase64: 'YQ==',
    });
    const otherOperation = {
      ...createOperation(
        'ClientDiagnosticsBatch',
        { kind: 'ClientDiagnosticsBatch', events: [] },
        null,
      ),
      operationId: 'operation-2',
    };
    const firstContext = createContext(repository);
    firstContext.attachmentRepository = attachmentRepository;
    const secondContext = createContext(repository);
    secondContext.attachmentRepository = attachmentRepository;
    let ledger: ConsoleOperationLedger = { entries: [] };
    let releaseAttachmentLedgerLoad!: () => void;
    const attachmentLedgerLoadReleased = new Promise<void>((resolve) => {
      releaseAttachmentLedgerLoad = resolve;
    });
    let attachmentUploadFinished = false;
    let attachmentLedgerReadPaused = false;
    let attachmentLedgerSnapshotReady!: () => void;
    const attachmentLedgerLoadReady = new Promise<void>((resolve) => {
      attachmentLedgerSnapshotReady = resolve;
    });
    const operationLedgerRepository = {
      load: async () => {
        const attachmentEntry = ledger.entries.find(
          (entry) => entry.operation.operationId === operation.operationId,
        );
        if (
          attachmentUploadFinished &&
          attachmentEntry?.outcome.kind === 'applying' &&
          !attachmentLedgerReadPaused
        ) {
          attachmentLedgerReadPaused = true;
          const snapshot = ledger;
          attachmentLedgerSnapshotReady();
          await attachmentLedgerLoadReleased;
          return snapshot;
        }
        return ledger;
      },
      save: async (
        _projectCode: string,
        nextLedger: ConsoleOperationLedger,
      ) => {
        ledger = nextLedger;
      },
    };
    attachmentRepository.uploadAttachment.mockImplementationOnce(async () => {
      attachmentUploadFinished = true;
      return '![a](url)';
    });
    firstContext.operationLedgerRepository = operationLedgerRepository;
    secondContext.operationLedgerRepository = operationLedgerRepository;
    const createDependencies = (context: ReturnType<typeof createContext>) => ({
      operationApplier: consoleOperationDispatcher([
        createGitHubConsoleIssueOperationKindApplier(context),
      ]),
      operationLedgerRepository,
      projectItemSource: {
        readCurrent: jest.fn().mockResolvedValue({
          kind: 'found' as const,
          projectItems: [],
        }),
      },
      changeLogRepository: {
        load: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
      },
    });

    const firstApply = consoleOperationApply(createDependencies(firstContext));
    const firstResult = firstApply('example', operation);
    await attachmentLedgerLoadReady;

    const secondResult = consoleOperationApply(
      createDependencies(secondContext),
    )('example', otherOperation);
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseAttachmentLedgerLoad();
    await expect(secondResult).resolves.toEqual({ kind: 'applied' });
    await expect(firstResult).resolves.toEqual({ kind: 'applied' });

    expect(ledger.entries).toEqual([
      { operation, outcome: { kind: 'applied' } },
      { operation: otherOperation, outcome: { kind: 'applied' } },
    ]);
    await expect(
      consoleOperationApply(createDependencies(secondContext))(
        'example',
        otherOperation,
      ),
    ).resolves.toEqual({ kind: 'applied' });
  });

  it('does not create a second issue when replayed after 25 hours', async () => {
    const repository = createIssueRepositoryFake();
    let issueCreated = false;
    repository.createNewIssue.mockImplementationOnce(async () => {
      issueCreated = true;
      return 14;
    });
    repository.listIssuesCreatedSince.mockImplementation(
      async ({ createdNotBeforeMs }: { createdNotBeforeMs: number }) =>
        issueCreated && createdNotBeforeMs <= now.getTime()
          ? [
              {
                url: 'https://github.com/example/repository/issues/14',
                title: 'New issue',
                number: '14',
                body: `Body\n${marker}`,
              },
            ]
          : [],
    );
    let currentTime = now;
    const firstAddStarted = new Promise<void>((resolve) => {
      repository.addIssueToProject.mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>(() => undefined);
      });
    });
    const context = createContext(repository);
    context.now = jest.fn(() => currentTime);
    const operation = createOperation(
      'CreateIssue',
      {
        kind: 'CreateIssue',
        nameWithOwner: 'example/repository',
        title: 'New issue',
        body: 'Body',
        storyName: 'Operations',
        agentOptionId: 'agent-1',
        referenceUrl: itemUrl,
      },
      null,
    );
    let ledger: ConsoleOperationLedger = { entries: [] };
    const operationLedgerRepository = {
      load: async () => ledger,
      save: async (
        _projectCode: string,
        nextLedger: ConsoleOperationLedger,
      ) => {
        ledger = nextLedger;
      },
    };
    const createDependencies = () => ({
      operationApplier: consoleOperationDispatcher([
        createGitHubConsoleIssueOperationKindApplier(context),
      ]),
      operationLedgerRepository,
      projectItemSource: {
        readCurrent: jest.fn().mockResolvedValue({
          kind: 'found' as const,
          projectItems: [],
        }),
      },
      changeLogRepository: {
        load: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
      },
    });

    void consoleOperationApply(createDependencies())('example', operation);
    await firstAddStarted;
    currentTime = new Date(now.getTime() + 25 * 60 * 60 * 1000);

    await expect(
      consoleOperationApply(createDependencies())('example', operation),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
  });

  it('rejects missing status options and unknown story names', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    context.resolveProject.mockResolvedValue({
      ...project,
      nextActionHour: null,
    });
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Triage', {
          kind: 'Triage',
          triageAction: 'snooze1Hour',
          commentBody: null,
          issueCommentBody: null,
        }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    context.resolveProject.mockResolvedValue({ ...project, status: null });
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Triage', {
          kind: 'Triage',
          triageAction: 'unnecessary',
          commentBody: null,
          issueCommentBody: null,
        }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    context.resolveProject.mockResolvedValue(project);
    repository.listIssuesCreatedSince.mockResolvedValue([
      { url: itemUrl, title: 'New issue', number: '12', body: marker },
    ]);
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation(
          'CreateIssue',
          {
            kind: 'CreateIssue',
            nameWithOwner: 'example/repository',
            title: 'New issue',
            body: 'Body',
            storyName: 'Missing',
            agentOptionId: null,
            referenceUrl: null,
          },
          null,
        ),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it('rejects an unknown CreateIssue story before searching for or creating an issue', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    const operation = createOperation(
      'CreateIssue',
      {
        kind: 'CreateIssue',
        nameWithOwner: 'example/repository',
        title: 'New issue',
        body: 'Body',
        storyName: 'Missing',
        agentOptionId: null,
        referenceUrl: null,
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(repository.getAuthenticatedUserLogin).not.toHaveBeenCalled();
    expect(repository.listIssuesCreatedSince).not.toHaveBeenCalled();
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it('reads a CreateWorkflowIssue as applied without requiring project membership', async () => {
    const repository = createIssueRepositoryFake();
    repository.listIssuesCreatedSince.mockResolvedValue([
      {
        url: itemUrl,
        title: 'Workflow issue',
        number: '12',
        body: `Body\n${marker}`,
      },
    ]);
    repository.get.mockResolvedValue(null);
    const context = createContext(repository);
    const operation = createOperation(
      'CreateWorkflowIssue',
      {
        kind: 'CreateWorkflowIssue',
        nameWithOwner: 'example/repository',
        title: ' Workflow issue ',
        body: 'Body',
      },
      null,
    );

    await expect(
      createGitHubConsoleIssueOperationKindApplier(
        context,
      ).readApplicationState('example', operation),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.get).not.toHaveBeenCalled();
  });

  it('posts both marked comments for unnecessary triage on a pull request item', async () => {
    const repository = createIssueRepositoryFake();
    const commentsByUrl = new Map<string, IssueComment[]>();
    repository.getIssueOrPullRequestComments.mockImplementation(
      async (url: string) => commentsByUrl.get(url) ?? [],
    );
    repository.createCommentByUrl.mockImplementation(
      async (url: string, body: string) => {
        const comments = commentsByUrl.get(url) ?? [];
        const comment = {
          id: comments.length + 1,
          author: 'author',
          body,
          createdAt: now,
        };
        commentsByUrl.set(url, [...comments, comment]);
        return comment;
      },
    );
    repository.getIssueOrPullRequestState.mockResolvedValue({
      state: 'OPEN',
      merged: false,
      isPullRequest: true,
      title: 'PR',
      stateReason: '',
    });
    const context = createContext(repository);
    context.projectItemLocator.locate = jest.fn().mockResolvedValue({
      kind: 'found',
      location: {
        ...foundItemLocate.location,
        url: pullRequestUrl,
        isPullRequest: true,
      },
    });
    const operation = createOperation('Triage', {
      kind: 'Triage',
      triageAction: 'unnecessary',
      commentBody: 'PR comment',
      issueCommentBody: 'Issue comment',
    });

    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(repository.createCommentByUrl).toHaveBeenNthCalledWith(
      1,
      pullRequestUrl,
      `PR comment\n${marker}`,
    );
    expect(repository.createCommentByUrl).toHaveBeenNthCalledWith(
      2,
      pullRequestUrl,
      `Issue comment\n${marker}`,
    );
  });

  it('records diagnostics and maps GitHub errors to retryable or unreadable', async () => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    const operation = createOperation(
      'ClientDiagnosticsBatch',
      {
        kind: 'ClientDiagnosticsBatch',
        events: [
          {
            type: 'mount_snapshot',
            at: now.toISOString(),
            pageLoadId: 'page-1',
            bundleVersion: 'v1',
          },
        ],
      },
      null,
    );
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(context.writeLogLine).toHaveBeenCalledWith(
      `[console-client-diagnostic] ${JSON.stringify({ receivedAt: now.toISOString(), type: 'mount_snapshot', at: now.toISOString(), pageLoadId: 'page-1', bundleVersion: 'v1' })}`,
    );
    const failure = new Error('network');
    repository.getIssueOrPullRequestComments.mockRejectedValue(failure);
    const comment = createOperation('Comment', {
      kind: 'Comment',
      commentBody: 'comment',
    });
    const applier = createGitHubConsoleIssueOperationKindApplier(context);
    await expect(applier.apply('example', comment)).resolves.toEqual({
      kind: 'retryable',
      reason: 'githubRequestFailed',
    });
    await expect(
      applier.readApplicationState('example', comment),
    ).resolves.toEqual({ kind: 'unreadable' });
    expect(context.logError).toHaveBeenCalledWith(failure);
  });

  it.each([
    createOperation('IssueCommentBodyUpdate', {
      kind: 'IssueCommentBodyUpdate',
      commentId: '0',
      body: 'body',
    }),
    createOperation('IssueCommentBodyUpdate', {
      kind: 'IssueCommentBodyUpdate',
      commentId: '-2',
      body: 'body',
    }),
  ])('rejects invalid comment ids without a write', async (operation) => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        operation,
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(repository.updateIssueCommentBody).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown project', { kind: 'unknownProject' }],
    ['unknown item', { kind: 'unknownItem' }],
  ])('rejects %s as projectItemNotFound', async (_name, locate) => {
    const repository = createIssueRepositoryFake();
    const context = createContext(repository);
    context.projectItemLocator.locate = jest.fn().mockResolvedValue(locate);
    await expect(
      createGitHubConsoleIssueOperationKindApplier(context).apply(
        'example',
        createOperation('Comment', { kind: 'Comment', commentBody: 'comment' }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'projectItemNotFound' });
  });
});
