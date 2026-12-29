import { NotifyFinishedIssuePreparationUseCase } from './NotifyFinishedIssuePreparationUseCase';
import { SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE } from './autoStatusCheckComments';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { Comment } from '../entities/Comment';

const AWAITING_WORKSPACE_ID = 'awaiting-workspace-id';
const AWAITING_OWNER_ID = 'awaiting-owner-id';
const ISSUE_URL = 'https://github.com/user/repo/issues/1';
const PROJECT_URL = 'https://github.com/users/user/projects/1';
const OWNER = 'test-user';

const createMockProject = (): Project =>
  ({
    id: 'project-1',
    url: PROJECT_URL,
    databaseId: 1,
    name: 'Test Project',
    status: {
      name: 'Status',
      fieldId: 'field-1',
      statuses: [
        {
          id: 'preparation-id',
          name: 'Preparation',
          color: 'YELLOW',
          description: '',
        },
        {
          id: AWAITING_WORKSPACE_ID,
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
          id: AWAITING_OWNER_ID,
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
  }) as unknown as Project;

const createMockIssue = (): Issue =>
  ({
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
    url: ISSUE_URL,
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

// The agent report the finish decision is based on: it asks the owner to decide.
const AGENT_REPORT_AT = '2026-12-29T08:00:00Z';
const agentReport = (): Comment =>
  comment(
    OWNER,
    'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
    AGENT_REPORT_AT,
  );

// Each route is a use-case input that ends in an Awaiting Owner write.
const AWAITING_OWNER_ROUTES: {
  name: string;
  params: Record<string, boolean>;
}[] = [
  { name: 'owner confirmation request in the report', params: {} },
  { name: 'rate limit rejected', params: { rateLimitRejected: true } },
  { name: 'transient failure deferral', params: { deferPreparation: true } },
  {
    name: 'prompt too long on resume',
    params: { promptTooLongOnResume: true },
  },
];

describe('NotifyFinishedIssuePreparationUseCase: Awaiting Owner guard', () => {
  let useCase: NotifyFinishedIssuePreparationUseCase;
  let mockProjectRepository: { getByUrl: jest.Mock };
  let mockIssueRepository: Record<string, jest.Mock>;
  let mockIssueCommentRepository: {
    getCommentsFromIssue: jest.Mock;
    createComment: jest.Mock;
    updateComment: jest.Mock;
  };
  let mockProject: Project;

  const runFinish = (extra: Record<string, boolean> = {}): Promise<void> =>
    useCase.run({
      projectUrl: PROJECT_URL,
      issueUrl: ISSUE_URL,
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: [OWNER],
      ...extra,
    });

  const writtenStatusIds = (): string[] =>
    mockIssueRepository.updateStatus.mock.calls.map(
      (call) => call[2] as string,
    );

  beforeEach(() => {
    jest.resetAllMocks();
    mockProject = createMockProject();
    mockProjectRepository = {
      getByUrl: jest.fn().mockResolvedValue(mockProject),
    };
    mockIssueRepository = {
      get: jest.fn().mockResolvedValue(createMockIssue()),
      update: jest.fn(),
      updateStatus: jest.fn(),
      getLatestReopenedEventAt: jest.fn().mockResolvedValue(null),
      getIssueBodyEditHistory: jest.fn().mockResolvedValue([]),
      getStoryObjectMap: jest.fn().mockResolvedValue(new Map()),
      findRelatedOpenPRs: jest.fn().mockResolvedValue([]),
      getOpenPullRequest: jest.fn().mockResolvedValue(null),
      getPullRequestChangedFilePaths: jest.fn().mockResolvedValue([]),
      updateLabels: jest.fn().mockResolvedValue(undefined),
      getOrCreateLabel: jest.fn().mockResolvedValue(undefined),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      updateNextActionDate: jest.fn().mockResolvedValue(undefined),
      searchIssue: jest.fn().mockResolvedValue([]),
      createNewIssue: jest.fn().mockResolvedValue(42),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      updateStory: jest.fn().mockResolvedValue(undefined),
      addIssueToProject: jest.fn().mockResolvedValue(''),
      getIssueByUrl: jest.fn().mockResolvedValue(null),
      updateStoryByProjectItemId: jest.fn().mockResolvedValue(undefined),
      closeIssueByUrl: jest.fn().mockResolvedValue(undefined),
      setDependedIssueUrl: jest.fn(),
      approvePullRequest: jest.fn().mockResolvedValue(undefined),
      requestChangesWithInlineComment: jest.fn().mockResolvedValue(undefined),
    };
    mockIssueCommentRepository = {
      getCommentsFromIssue: jest.fn(),
      createComment: jest.fn(),
      updateComment: jest.fn(),
    };
    useCase = new NotifyFinishedIssuePreparationUseCase(
      mockProjectRepository as never,
      mockIssueRepository as never,
      mockIssueCommentRepository as never,
      { sendGetRequest: jest.fn() } as never,
    );
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps Awaiting Workspace when an owner comment arrives after the report, on every route to Awaiting Owner', async () => {
    const cases = AWAITING_OWNER_ROUTES.map((route) => ({
      ...route,
      comments: [
        agentReport(),
        comment(
          OWNER,
          'Please check the alternative approach first.',
          '2026-12-29T09:00:00Z',
        ),
      ],
      expectedStatusId: AWAITING_WORKSPACE_ID,
    }));
    for (const testCase of cases) {
      jest.clearAllMocks();
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(createMockIssue());
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        testCase.comments,
      );

      await runFinish(testCase.params);

      expect({ route: testCase.name, statusIds: writtenStatusIds() }).toEqual({
        route: testCase.name,
        statusIds: [testCase.expectedStatusId],
      });
    }
  });

  it('keeps Awaiting Workspace when a send-back comment from the owner arrives after the report', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
      comment(
        OWNER,
        '内容が不正です。書き直してください。',
        '2026-12-29T09:00:00Z',
      ),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([AWAITING_WORKSPACE_ID]);
  });

  it('writes Awaiting Owner when the owner comment came before the report', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      comment(OWNER, 'Still working on it.', '2026-12-29T07:00:00Z'),
      agentReport(),
    ]);

    await runFinish({ rateLimitRejected: true });

    expect(writtenStatusIds()).toEqual([AWAITING_OWNER_ID]);
  });

  it('writes Awaiting Owner when only an agent comment starting with From: follows the report', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
      comment(
        OWNER,
        'From: :robot: developer (model)\nProgress note.',
        '2026-12-29T09:00:00Z',
      ),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([AWAITING_OWNER_ID]);
  });

  it('writes Awaiting Owner when only a bot status-check comment follows the report', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
      comment(
        OWNER,
        SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
        '2026-12-29T09:00:00Z',
      ),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([AWAITING_OWNER_ID]);
  });

  it('writes Awaiting Owner when no comment follows the report', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([AWAITING_OWNER_ID]);
  });

  it('raises the failure and writes no status when the fresh comment read fails', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new Error('fresh comment read failed'),
    );

    await expect(runFinish()).rejects.toThrow('fresh comment read failed');

    expect(writtenStatusIds()).not.toContain(AWAITING_OWNER_ID);
  });
});
