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

const createMockProject = (overrides: Partial<Project> = {}): Project => ({
  id: 'project-1',
  url: 'https://github.com/users/user/projects/1',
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

const createMockIssue = (overrides: Partial<Issue> = {}): Issue => ({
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

const AGENT_REPORT_AT = '2026-12-29T08:00:00Z';
const agentReport = (): Comment =>
  comment(
    OWNER,
    'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
    AGENT_REPORT_AT,
  );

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
  let mockProjectRepository: {
    getByUrl: jest.Mock;
    updateStoryList: jest.Mock;
  };
  let mockIssueRepository: {
    get: jest.Mock;
    update: jest.Mock;
    updateStatus: jest.Mock<Promise<void>, [unknown, unknown, string]>;
    updateLabels: jest.Mock;
    getOrCreateLabel: jest.Mock;
    findRelatedOpenPRs: jest.Mock;
    getStoryObjectMap: jest.Mock;
    getOpenPullRequest: jest.Mock;
    getPullRequestChangedFilePaths: jest.Mock;
    approvePullRequest: jest.Mock;
    requestChangesWithInlineComment: jest.Mock;
    setDependedIssueUrl: jest.Mock;
    setIssueAgentField: jest.Mock;
    searchIssue: jest.Mock;
    createNewIssue: jest.Mock;
    createCommentByUrl: jest.Mock;
    getIssueOrPullRequestComments: jest.Mock;
    updateNextActionDate: jest.Mock;
    updateStory: jest.Mock;
    addIssueToProject: jest.Mock;
    getIssueByUrl: jest.Mock;
    updateStoryByProjectItemId: jest.Mock;
    getLatestReopenedEventAt: jest.Mock;
    getIssueBodyEditHistory: jest.Mock;
    closeIssueByUrl: jest.Mock;
  };
  let mockIssueCommentRepository: {
    getCommentsFromIssue: jest.Mock;
    createComment: jest.Mock;
    updateComment: jest.Mock;
  };
  let mockExternalRequest: jest.Mock;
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
    mockIssueRepository.updateStatus.mock.calls.map((call) => String(call[2]));

  beforeEach(() => {
    jest.resetAllMocks();
    mockProject = createMockProject();
    mockProjectRepository = {
      getByUrl: jest.fn().mockResolvedValue(mockProject),
      updateStoryList: jest.fn(),
    };
    mockIssueRepository = {
      get: jest.fn().mockResolvedValue(createMockIssue()),
      update: jest.fn(),
      updateStatus: jest.fn<Promise<void>, [unknown, unknown, string]>(),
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
    mockExternalRequest = jest.fn();
    useCase = new NotifyFinishedIssuePreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockIssueCommentRepository,
      { sendGetRequest: mockExternalRequest },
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

  it('keeps Awaiting Workspace when only a trusted agent comment starting with From: follows the report', async () => {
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

    expect(writtenStatusIds()).toEqual([AWAITING_WORKSPACE_ID]);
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

  it('keeps Awaiting Workspace when a trusted send-back has no agent report', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      comment(
        OWNER,
        'Please revise the preparation without a result report.',
        '2026-12-29T09:00:00Z',
      ),
    ]);

    await runFinish({ rateLimitRejected: true });

    expect(writtenStatusIds()).toEqual([AWAITING_WORKSPACE_ID]);
  });

  it('raises the failure and writes no status when the fresh comment read fails', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new Error('fresh comment read failed'),
    );

    await expect(runFinish()).rejects.toThrow('fresh comment read failed');

    expect(writtenStatusIds()).not.toContain(AWAITING_OWNER_ID);
  });

  it('keeps Awaiting Workspace when the exact trusted send-back follows the report and the fresh Status is already Awaiting Workspace', async () => {
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      comment(
        OWNER,
        'From: :robot: developer (model)\n\n```json\n{"needOwnerConfirmationOrApproval":true}\n```',
        '2026-12-29T15:06:07Z',
      ),
      comment(
        OWNER,
        'From: :robot: developer (model)\nPlease revise the preparation.',
        '2026-12-29T15:17:16Z',
      ),
    ]);
    mockIssueRepository.get
      .mockResolvedValueOnce(createMockIssue())
      .mockResolvedValueOnce({
        ...createMockIssue(),
        status: 'Awaiting Workspace',
      });

    await runFinish();

    expect(writtenStatusIds()).toEqual([]);
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    expect(mockExternalRequest).not.toHaveBeenCalled();
  });

  it('keeps Awaiting Workspace for a trusted send-back while Status remains Preparation and skips Awaiting Owner follow-ups', async () => {
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      comment(
        OWNER,
        'From: :robot: developer (model)\n\n```json\n{"nextStep":null}\n```',
        '2026-12-29T15:06:07Z',
      ),
      comment(
        OWNER,
        'From: :robot: developer (model)\nPlease revise the preparation.',
        '2026-12-29T15:17:16Z',
      ),
    ]);
    mockIssueRepository.get.mockResolvedValue(createMockIssue());

    await runFinish();

    expect(writtenStatusIds()).toEqual([AWAITING_WORKSPACE_ID]);
    expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    expect(mockExternalRequest).not.toHaveBeenCalled();
  });

  it('writes nothing when Status changes without a send-back', async () => {
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
    ]);
    mockIssueRepository.get
      .mockResolvedValueOnce(createMockIssue())
      .mockResolvedValueOnce({
        ...createMockIssue(),
        status: 'Awaiting Workspace',
      });

    await runFinish();

    expect(writtenStatusIds()).toEqual([]);
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockExternalRequest).not.toHaveBeenCalled();
  });

  it('does not treat earlier progress, an untrusted author, a bot, a notification, or an elapsed-time comment as a send-back', async () => {
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      comment(OWNER, 'Progress without a result.', '2026-12-29T07:00:00Z'),
      agentReport(),
      comment('untrusted-user', 'Please revise this.', '2026-12-29T09:00:00Z'),
      comment(
        'trusted-agent[bot]',
        'Please revise this.',
        '2026-12-29T09:01:00Z',
      ),
      comment(
        OWNER,
        SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
        '2026-12-29T09:02:00Z',
      ),
      comment(
        OWNER,
        '{"openedToActionMs":1,"action":"ok"}<!-- tdpm-console-elapsed-time -->',
        '2026-12-29T09:03:00Z',
      ),
    ]);
    mockIssueRepository.get.mockResolvedValue(createMockIssue());

    await runFinish();

    expect(writtenStatusIds()).toEqual([AWAITING_OWNER_ID]);
  });

  it('surfaces a failed fresh Status read without writing and retries successfully on the next run', async () => {
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
      comment(OWNER, 'Please revise this.', '2026-12-29T09:00:00Z'),
    ]);
    mockIssueRepository.get
      .mockResolvedValueOnce(createMockIssue())
      .mockRejectedValueOnce(new Error('fresh Status read failed'));

    await expect(runFinish()).rejects.toThrow('fresh Status read failed');
    expect(writtenStatusIds()).toEqual([]);

    mockIssueRepository.get.mockResolvedValue(createMockIssue());
    await runFinish();

    expect(writtenStatusIds()).toEqual([AWAITING_WORKSPACE_ID]);
  });

  const agentSendBack = (): Comment =>
    comment(
      OWNER,
      'From: :robot: developer (model)\nPlease revise the preparation.',
      '2026-12-29T09:00:00Z',
    );

  const useCaseWithConsoleTabs = (): jest.Mock => {
    const patchIssueTabTransition = jest.fn();
    useCase = new NotifyFinishedIssuePreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockIssueCommentRepository,
      { sendGetRequest: mockExternalRequest },
      {
        listRepositoryNamesWithOwner: () => [],
        patchIssueUpdates: () => false,
        patchIssueTabTransition,
      },
    );
    return patchIssueTabTransition;
  };

  it('patches the console tabs after a send-back keeps Awaiting Workspace, on every route', async () => {
    const cases = AWAITING_OWNER_ROUTES.flatMap((route) => [
      {
        ...route,
        firstComments: [agentReport()],
        freshComments: [agentReport(), agentSendBack()],
        expectedStatusIds: [AWAITING_WORKSPACE_ID],
        expectedPatchCount: 1,
      },
      {
        ...route,
        firstComments: [agentReport()],
        freshComments: [agentReport()],
        expectedStatusIds: [AWAITING_OWNER_ID],
        expectedPatchCount: 1,
      },
    ]);
    for (const testCase of cases) {
      jest.clearAllMocks();
      mockIssueCommentRepository.getCommentsFromIssue.mockReset();
      const patchIssueTabTransition = useCaseWithConsoleTabs();
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(createMockIssue());
      mockIssueCommentRepository.getCommentsFromIssue
        .mockResolvedValueOnce(testCase.firstComments)
        .mockResolvedValue(testCase.freshComments);

      await runFinish(testCase.params);

      expect({
        route: testCase.name,
        statusIds: writtenStatusIds(),
        patchCount: patchIssueTabTransition.mock.calls.length,
      }).toEqual({
        route: testCase.name,
        statusIds: testCase.expectedStatusIds,
        patchCount: testCase.expectedPatchCount,
      });
    }
  });

  it('writes and patches nothing when Status is already Awaiting Workspace at the start of a normal finish', async () => {
    const patchIssueTabTransition = useCaseWithConsoleTabs();
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(
      createMockIssue({ status: 'Awaiting Workspace' }),
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([]);
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(patchIssueTabTransition).not.toHaveBeenCalled();
  });

  it('applies the send-back check when Status is already Awaiting Workspace at the start of an interrupted-session finish', async () => {
    const interruptedRoutes = AWAITING_OWNER_ROUTES.filter(
      (route) => Object.keys(route.params).length > 0,
    );
    const cases = interruptedRoutes.flatMap((route) => [
      {
        ...route,
        firstComments: [agentReport()],
        freshComments: [agentReport(), agentSendBack()],
        expectedStatusIds: [],
        expectedPatchCount: 0,
      },
      {
        ...route,
        firstComments: [agentReport()],
        freshComments: [agentReport()],
        expectedStatusIds: [AWAITING_OWNER_ID],
        expectedPatchCount: 1,
      },
      {
        ...route,
        firstComments: [agentReport(), agentSendBack()],
        freshComments: [agentReport(), agentSendBack()],
        expectedStatusIds: [AWAITING_WORKSPACE_ID],
        expectedPatchCount: 1,
      },
    ]);
    for (const testCase of cases) {
      jest.clearAllMocks();
      mockIssueCommentRepository.getCommentsFromIssue.mockReset();
      const patchIssueTabTransition = useCaseWithConsoleTabs();
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({ status: 'Awaiting Workspace' }),
      );
      mockIssueCommentRepository.getCommentsFromIssue
        .mockResolvedValueOnce(testCase.firstComments)
        .mockResolvedValue(testCase.freshComments);

      await runFinish(testCase.params);

      expect({
        route: testCase.name,
        statusIds: writtenStatusIds(),
        patchCount: patchIssueTabTransition.mock.calls.length,
      }).toEqual({
        route: testCase.name,
        statusIds: testCase.expectedStatusIds,
        patchCount: testCase.expectedPatchCount,
      });
    }
  });

  it('keeps the starting Awaiting Workspace status and patches the console after a send-back', async () => {
    const patchIssueTabTransition = useCaseWithConsoleTabs();
    mockIssueRepository.get.mockResolvedValue(
      createMockIssue({ status: 'Awaiting Workspace' }),
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
      agentSendBack(),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([]);
    expect(patchIssueTabTransition).toHaveBeenCalledTimes(1);
    expect(patchIssueTabTransition.mock.calls[0][0].status).toBe(
      'Awaiting Workspace',
    );
  });

  it('patches Awaiting Workspace when the fresh Status changes during a send-back', async () => {
    const patchIssueTabTransition = useCaseWithConsoleTabs();
    mockIssueRepository.get
      .mockResolvedValueOnce(createMockIssue())
      .mockResolvedValueOnce(createMockIssue({ status: 'Awaiting Workspace' }));
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
      agentSendBack(),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([]);
    expect(patchIssueTabTransition).toHaveBeenCalledTimes(1);
    expect(patchIssueTabTransition.mock.calls[0][0].status).toBe(
      'Awaiting Workspace',
    );
  });

  it('does not write or patch when the fresh Status changes to another status during a send-back', async () => {
    const patchIssueTabTransition = useCaseWithConsoleTabs();
    mockIssueRepository.get
      .mockResolvedValueOnce(createMockIssue())
      .mockResolvedValueOnce(createMockIssue({ status: 'Failed Preparation' }));
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      agentReport(),
      agentSendBack(),
    ]);

    await runFinish();

    expect(writtenStatusIds()).toEqual([]);
    expect(patchIssueTabTransition).not.toHaveBeenCalled();
  });
});
