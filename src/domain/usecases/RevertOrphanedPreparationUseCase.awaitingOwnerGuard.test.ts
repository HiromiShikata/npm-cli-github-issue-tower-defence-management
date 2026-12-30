import { RevertOrphanedPreparationUseCase } from './RevertOrphanedPreparationUseCase';
import type { ConsoleTabsRepository } from './adapter-interfaces/ConsoleTabsRepository';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { Comment } from '../entities/Comment';

const PROJECT_URL = 'https://github.com/users/user/projects/1';
const TRUSTED_LOGIN = 'trusted-agent';
const AWAITING_WORKSPACE_ID = 'awaiting-workspace-id';
const AWAITING_OWNER_ID = 'awaiting-owner-id';

const project = (overrides: Partial<Project> = {}): Project => ({
  id: 'project-1',
  url: 'https://github.com/users/user/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'field-1',
    statuses: [
      { id: 'done-id', name: 'Done', color: 'GREEN', description: '' },
      {
        id: 'preparation-id',
        name: 'Preparation',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'awaiting-workspace-id',
        name: 'Awaiting Workspace',
        color: 'BLUE',
        description: '',
      },
      {
        id: 'failed-preparation-id',
        name: 'Failed Preparation',
        color: 'RED',
        description: '',
      },
      {
        id: 'awaiting-owner-id',
        name: 'Awaiting Owner',
        color: 'GREEN',
        description: '',
      },
      {
        id: 'todo-by-human-id',
        name: 'Todo by human',
        color: 'PINK',
        description: '',
      },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  ...overrides,
});

const issue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'user/repo',
  number: 1,
  title: 'Test Issue',
  state: 'OPEN',
  status: 'Preparation',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/user/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'user',
  repo: 'repo',
  body: 'Test issue body content',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const comment = (
  author: string,
  content: string,
  createdAt: string,
): Comment => ({
  author,
  content,
  createdAt: new Date(createdAt),
  updatedAt: new Date(createdAt),
});

const report = (resultJson: string, createdAt: string): Comment =>
  comment(
    TRUSTED_LOGIN,
    `From: :robot: trusted-agent (model)\n\n\`\`\`json\n${resultJson}\n\`\`\``,
    createdAt,
  );

const sendBack = (createdAt: string): Comment =>
  comment(
    TRUSTED_LOGIN,
    'From: :robot: trusted-agent (model)\nPlease revise the preparation.',
    createdAt,
  );

describe('RevertOrphanedPreparationUseCase: Awaiting Owner guard', () => {
  let useCase: RevertOrphanedPreparationUseCase;
  let mockProject: Project;
  let mockIssueRepository: {
    getAllIssues: jest.Mock;
    get: jest.Mock;
    updateStatus: jest.Mock<Promise<void>, [unknown, unknown, string]>;
    findRelatedOpenPRs: jest.Mock;
    getOpenPullRequest: jest.Mock;
    getLatestReopenedEventAt: jest.Mock;
    getIssueOrPullRequestComments: jest.Mock;
    createCommentByUrl: jest.Mock;
    setIssueAgentField: jest.Mock;
    searchIssue: jest.Mock;
    createNewIssue: jest.Mock;
    addIssueToProject: jest.Mock;
    updateStoryByProjectItemId: jest.Mock;
    closeIssueByUrl: jest.Mock;
  };
  let mockIssueCommentRepository: {
    getCommentsFromIssue: jest.Mock;
    createComment: jest.Mock;
  };
  let mockLocalCommandRunner: {
    runCommand: jest.Mock;
    spawnInteractive: jest.Mock;
  };
  let mockProjectRepository: {
    getProject: jest.Mock;
    getByUrl: jest.Mock;
    findProjectIdByUrl: jest.Mock;
  };
  let mockConsoleTabsRepository: {
    listRepositoryNamesWithOwner: jest.Mock;
    patchIssueUpdates: jest.Mock;
    patchIssueTabTransition: jest.Mock<
      void,
      Parameters<ConsoleTabsRepository['patchIssueTabTransition']>
    >;
  };

  beforeEach(() => {
    jest.resetAllMocks();
    mockProject = project();
    mockProjectRepository = {
      getProject: jest.fn().mockResolvedValue(mockProject),
      getByUrl: jest.fn().mockResolvedValue(mockProject),
      findProjectIdByUrl: jest.fn().mockResolvedValue('project-1'),
    };
    mockIssueRepository = {
      getAllIssues: jest.fn(),
      get: jest.fn().mockResolvedValue(issue({ status: 'Preparation' })),
      updateStatus: jest.fn<Promise<void>, [unknown, unknown, string]>(),
      findRelatedOpenPRs: jest.fn().mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/11',
          isConflicted: false,
          isPassedAllCiJob: true,
          isResolvedAllReviewComments: true,
        },
      ]),
      getOpenPullRequest: jest.fn().mockResolvedValue(null),
      getLatestReopenedEventAt: jest.fn().mockResolvedValue(null),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      searchIssue: jest.fn().mockResolvedValue([]),
      createNewIssue: jest.fn().mockResolvedValue(42),
      addIssueToProject: jest.fn().mockResolvedValue(''),
      updateStoryByProjectItemId: jest.fn().mockResolvedValue(undefined),
      closeIssueByUrl: jest.fn().mockResolvedValue(undefined),
    };
    mockIssueCommentRepository = {
      getCommentsFromIssue: jest.fn().mockResolvedValue([]),
      createComment: jest.fn().mockResolvedValue(undefined),
    };
    mockLocalCommandRunner = {
      runCommand: jest
        .fn()
        .mockImplementation(async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : { stdout: '', stderr: '', exitCode: 1 },
        ),
      spawnInteractive: jest.fn(),
    };
    mockConsoleTabsRepository = {
      listRepositoryNamesWithOwner: jest.fn().mockReturnValue([]),
      patchIssueUpdates: jest.fn().mockReturnValue(false),
      patchIssueTabTransition: jest.fn<
        void,
        Parameters<ConsoleTabsRepository['patchIssueTabTransition']>
      >(),
    };
    useCase = new RevertOrphanedPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockIssueCommentRepository,
      mockLocalCommandRunner,
      undefined,
      mockConsoleTabsRepository,
    );
  });

  const run = async (
    candidate: Issue,
    comments: Comment[],
    liveStatus: string,
    freshComments: Comment[] = comments,
  ) => {
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [candidate],
      cacheUsed: false,
    });
    mockIssueCommentRepository.getCommentsFromIssue
      .mockResolvedValueOnce(comments)
      .mockResolvedValue(freshComments);
    mockIssueRepository.get.mockResolvedValue(
      issue({
        url: candidate.url,
        status: liveStatus,
        isClosed: candidate.isClosed,
        state: candidate.state,
        stateReason: candidate.stateReason,
      }),
    );

    await useCase.run({
      projectUrl: PROJECT_URL,
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: [TRUSTED_LOGIN],
      labelsAsLlmAgentName: ['example-agent-label'],
    });
  };

  it.each([
    {
      route: 'confirmation hold',
      candidate: issue({
        labels: ['example-agent-label'],
        agent: 'trusted-agent',
      }),
      comments: [
        report(
          '{"needOwnerConfirmationOrApproval":true}',
          '2026-12-29T15:06:07Z',
        ),
        sendBack('2026-12-29T15:17:16Z'),
      ],
    },
    {
      route: 'advanceToQualityCheck',
      candidate: issue(),
      comments: [
        report('{}', '2026-12-29T15:06:07Z'),
        sendBack('2026-12-29T15:17:16Z'),
      ],
    },
  ])(
    'keeps Awaiting Workspace for $route after a trusted send-back',
    async ({ candidate, comments }) => {
      await run(candidate, comments.slice(0, 1), 'Preparation', comments);

      expect(
        mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
      ).toEqual([AWAITING_WORKSPACE_ID]);
    },
  );

  it.each([
    {
      decision: 'keepAwaitingWorkspace',
      liveStatus: 'Preparation',
      comments: [
        report('{}', '2026-12-29T15:06:07Z'),
        sendBack('2026-12-29T15:17:16Z'),
      ],
    },
    {
      decision: 'keepAwaitingWorkspaceAfterStatusChanged',
      liveStatus: 'Awaiting Workspace',
      comments: [
        report('{}', '2026-12-29T15:06:07Z'),
        sendBack('2026-12-29T15:17:16Z'),
      ],
    },
  ])(
    'patches the console tab when $decision keeps Awaiting Workspace',
    async ({ liveStatus, comments }) => {
      // The live-status guard reads Preparation first; the decision re-read
      // then sees liveStatus, which is the change this test reproduces.
      mockIssueRepository.get.mockResolvedValueOnce(
        issue({ status: 'Preparation' }),
      );
      await run(issue(), comments.slice(0, 1), liveStatus, comments);

      const patchCalls =
        mockConsoleTabsRepository.patchIssueTabTransition.mock.calls;
      expect(patchCalls).toHaveLength(1);
      expect(patchCalls[0]?.[0].item.status).toBe('Awaiting Workspace');
      expect(patchCalls[0]?.[0].targetTabName).toBeNull();
    },
  );

  it('does not patch the console tab when nothing is written because Status changed', async () => {
    await run(
      issue(),
      [report('{}', '2026-12-29T15:06:07Z')],
      'Failed Preparation',
    );

    expect(
      mockConsoleTabsRepository.patchIssueTabTransition,
    ).not.toHaveBeenCalled();
  });

  it.each([
    {
      route: 'confirmation hold',
      candidate: issue({
        labels: ['example-agent-label'],
        agent: 'trusted-agent',
      }),
      comments: [
        report(
          '{"needOwnerConfirmationOrApproval":true}',
          '2026-12-29T15:06:07Z',
        ),
      ],
    },
    {
      route: 'advanceToQualityCheck',
      candidate: issue(),
      comments: [report('{}', '2026-12-29T15:06:07Z')],
    },
  ])(
    'does not write $route after the live Status changed',
    async ({ candidate, comments }) => {
      await run(candidate, comments, 'Awaiting Workspace');

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    },
  );

  it('keeps Awaiting Workspace for a closed issue with a trusted send-back and no agent report', async () => {
    const candidate = issue({ isClosed: true, state: 'CLOSED' });
    const sendBackComment = sendBack('2026-12-29T15:17:16Z');

    await run(candidate, [sendBackComment], 'Preparation', [sendBackComment]);

    expect(
      mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
    ).toEqual([AWAITING_WORKSPACE_ID]);
  });

  it('does not count progress before the report, untrusted authors, bots, notifications, or elapsed-time comments as a send-back', async () => {
    const candidate = issue();
    await run(
      candidate,
      [report('{}', '2026-12-29T15:06:07Z')],
      'Preparation',
      [
        comment(
          TRUSTED_LOGIN,
          'Progress without a result.',
          '2026-12-29T15:05:00Z',
        ),
        report('{}', '2026-12-29T15:06:07Z'),
        comment(
          'untrusted-user',
          'Please revise this.',
          '2026-12-29T15:17:16Z',
        ),
        comment(
          `${TRUSTED_LOGIN}[bot]`,
          'Please revise this.',
          '2026-12-29T15:18:00Z',
        ),
        comment(
          TRUSTED_LOGIN,
          'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
          '2026-12-29T15:19:00Z',
        ),
        comment(
          TRUSTED_LOGIN,
          '{"openedToActionMs":1,"action":"ok"}<!-- tdpm-console-elapsed-time -->',
          '2026-12-29T15:20:00Z',
        ),
      ],
    );

    expect(
      mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
    ).toEqual([AWAITING_OWNER_ID]);
  });

  it('writes nothing when the fresh comment read fails and completes on the next run', async () => {
    const candidate = issue();
    const comments = [report('{}', '2026-12-29T15:06:07Z')];
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [candidate],
      cacheUsed: false,
    });
    mockIssueCommentRepository.getCommentsFromIssue
      .mockResolvedValueOnce(comments)
      .mockRejectedValueOnce(new Error('fresh comment read failed'))
      .mockResolvedValue(comments);
    const params = {
      projectUrl: PROJECT_URL,
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: [TRUSTED_LOGIN],
    };

    await expect(useCase.run(params)).rejects.toThrow(
      'fresh comment read failed',
    );
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();

    await useCase.run(params);

    expect(
      mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
    ).toEqual([AWAITING_OWNER_ID]);
  });

  it('does not write a closed orphaned issue when its fresh Status is not Preparation', async () => {
    const closedIssue = issue({ isClosed: true, state: 'CLOSED' });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [closedIssue],
      cacheUsed: false,
    });
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new Error('comments unavailable'),
    );
    mockIssueRepository.get.mockResolvedValue(
      issue({ url: closedIssue.url, status: 'Awaiting Workspace' }),
    );

    await useCase.run({
      projectUrl: PROJECT_URL,
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('does not write a closed orphaned issue when its fresh Status read fails', async () => {
    const closedIssue = issue({ isClosed: true, state: 'CLOSED' });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [closedIssue],
      cacheUsed: false,
    });
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new Error('comments unavailable'),
    );
    mockIssueRepository.get.mockRejectedValue(new Error('Status unavailable'));

    await useCase.run({
      projectUrl: PROJECT_URL,
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });
});
