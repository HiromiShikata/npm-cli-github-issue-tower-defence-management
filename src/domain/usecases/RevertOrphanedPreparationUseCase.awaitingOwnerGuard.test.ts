import { RevertOrphanedPreparationUseCase } from './RevertOrphanedPreparationUseCase';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { Comment } from '../entities/Comment';

const PROJECT_URL = 'https://github.com/users/user/projects/1';
const ISSUE_URL = 'https://github.com/user/repo/issues/10';
const TRUSTED_LOGIN = 'trusted-agent';
const AWAITING_WORKSPACE_ID = 'awaiting-workspace-id';
const AWAITING_OWNER_ID = 'awaiting-owner-id';

const project = (): Project =>
  ({
    id: 'project-1',
    url: PROJECT_URL,
    databaseId: 1,
    name: 'Test Project',
    status: {
      name: 'Status',
      fieldId: 'status-field-id',
      statuses: [
        {
          id: AWAITING_WORKSPACE_ID,
          name: 'Awaiting Workspace',
          color: 'GRAY',
          description: '',
        },
        {
          id: 'preparation-id',
          name: 'Preparation',
          color: 'YELLOW',
          description: '',
        },
        {
          id: AWAITING_OWNER_ID,
          name: 'Awaiting Owner',
          color: 'GREEN',
          description: '',
        },
        {
          id: 'failed-preparation-id',
          name: 'Failed Preparation',
          color: 'RED',
          description: '',
        },
        { id: 'done-id', name: 'Done', color: 'GREEN', description: '' },
        {
          id: 'todo-by-human-id',
          name: 'Todo by human',
          color: 'GREEN',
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
  }) as unknown as Project;

const issue = (overrides: Partial<Issue> = {}): Issue =>
  ({
    nameWithOwner: 'user/repo',
    number: 10,
    title: 'Test Issue',
    state: 'OPEN',
    status: 'Preparation',
    story: 'Story',
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    url: ISSUE_URL,
    assignees: [],
    labels: [],
    org: 'user',
    repo: 'repo',
    body: '',
    itemId: 'item-10',
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-12-29T00:00:00Z'),
    author: TRUSTED_LOGIN,
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
    ...overrides,
  }) as unknown as Issue;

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
  let mockIssueRepository: Record<string, jest.Mock>;
  let mockIssueCommentRepository: Record<string, jest.Mock>;
  let mockLocalCommandRunner: Record<string, jest.Mock>;
  let mockProjectRepository: Record<string, jest.Mock>;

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
      updateStatus: jest.fn().mockResolvedValue(undefined),
      findRelatedOpenPRs: jest.fn().mockResolvedValue([]),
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
    useCase = new RevertOrphanedPreparationUseCase(
      mockProjectRepository as never,
      mockIssueRepository as never,
      mockIssueCommentRepository as never,
      mockLocalCommandRunner as never,
    );
  });

  const run = async (
    candidate: Issue,
    comments: Comment[],
    liveStatus: string,
  ) => {
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [candidate],
      cacheUsed: false,
    });
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(comments);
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
        agent: 'example-agent',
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
    {
      route: 'advanceClosedIssueToQualityCheck',
      candidate: issue({
        isClosed: true,
        state: 'CLOSED',
        stateReason: 'COMPLETED',
      }),
      comments: [
        report('{}', '2026-12-29T15:06:07Z'),
        sendBack('2026-12-29T15:17:16Z'),
      ],
    },
  ])(
    'keeps Awaiting Workspace for $route after a trusted send-back',
    async ({ candidate, comments }) => {
      await run(candidate, comments, 'Preparation');

      expect(
        mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
      ).toEqual([AWAITING_WORKSPACE_ID]);
    },
  );

  it.each([
    {
      route: 'confirmation hold',
      candidate: issue({
        labels: ['example-agent-label'],
        agent: 'example-agent',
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
    {
      route: 'advanceClosedIssueToQualityCheck',
      candidate: issue({
        isClosed: true,
        state: 'CLOSED',
        stateReason: 'COMPLETED',
      }),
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

  it('does not count progress before the report, untrusted authors, bots, notifications, or elapsed-time comments as a send-back', async () => {
    const candidate = issue();
    await run(
      candidate,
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
      'Preparation',
    );

    expect(
      mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
    ).toEqual([AWAITING_OWNER_ID]);
  });
});
