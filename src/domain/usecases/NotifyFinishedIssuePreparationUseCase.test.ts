import { NotifyFinishedIssuePreparationUseCase } from './NotifyFinishedIssuePreparationUseCase';
import {
  RATE_LIMIT_SESSION_END_MESSAGE,
  SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
} from './autoStatusCheckComments';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { Comment } from '../entities/Comment';
import {
  INVALID_DEPENDED_ISSUE_URL_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE_HEAD,
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
  OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import { StoryObjectMap } from '../entities/StoryObjectMap';
import {
  AGENT_FIELD_NAME,
  NO_STORY_STORY_NAME,
} from '../entities/RequiredProjectField';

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

const createMockComment = (overrides: Partial<Comment> = {}): Comment => {
  const createdAt = overrides.createdAt ?? new Date();
  return {
    author: 'test-user',
    content: '```json\n{"nextStep": null}\n```',
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
};

describe('NotifyFinishedIssuePreparationUseCase', () => {
  let useCase: NotifyFinishedIssuePreparationUseCase;
  let mockProjectRepository: {
    getByUrl: jest.Mock;
    updateAgentList: jest.Mock;
    updateStoryList: jest.Mock;
    createField: jest.Mock;
  };
  let mockIssueRepository: {
    get: jest.Mock;
    update: jest.Mock;
    updateStatus: jest.Mock;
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
  let mockWebhookRepository: {
    sendGetRequest: jest.Mock;
  };
  let mockProject: Project;

  afterEach(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.resetAllMocks();

    mockProject = createMockProject({
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL',
        fieldId: 'depended-field-id',
      },
    });

    mockProjectRepository = {
      getByUrl: jest.fn(),
      updateAgentList: jest.fn().mockResolvedValue([]),
      updateStoryList: jest.fn().mockResolvedValue([]),
      createField: jest.fn().mockResolvedValue(undefined),
    };

    mockIssueRepository = {
      getStoryObjectMap: jest.fn().mockResolvedValue(new Map()),
      get: jest.fn(),
      update: jest.fn(),
      updateStatus: jest.fn(),
      updateLabels: jest.fn().mockResolvedValue(undefined),
      getOrCreateLabel: jest.fn().mockResolvedValue(undefined),
      findRelatedOpenPRs: jest.fn().mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]),
      getOpenPullRequest: jest.fn(),
      getPullRequestChangedFilePaths: jest.fn().mockResolvedValue([]),
      approvePullRequest: jest.fn().mockResolvedValue(undefined),
      requestChangesWithInlineComment: jest.fn().mockResolvedValue(undefined),
      setDependedIssueUrl: jest.fn(),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      searchIssue: jest.fn().mockResolvedValue([]),
      createNewIssue: jest.fn().mockResolvedValue(42),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      updateNextActionDate: jest.fn().mockResolvedValue(undefined),
      updateStory: jest.fn().mockResolvedValue(undefined),
      addIssueToProject: jest.fn().mockResolvedValue(''),
      getIssueByUrl: jest.fn().mockResolvedValue(null),
      updateStoryByProjectItemId: jest.fn().mockResolvedValue(undefined),
      getLatestReopenedEventAt: jest.fn().mockResolvedValue(null),
      getIssueBodyEditHistory: jest.fn().mockResolvedValue([]),
      closeIssueByUrl: jest.fn().mockResolvedValue(undefined),
    };

    mockIssueCommentRepository = {
      getCommentsFromIssue: jest.fn().mockResolvedValue([]),
      createComment: jest.fn(),
      updateComment: jest.fn(),
    };

    mockWebhookRepository = {
      sendGetRequest: jest.fn(),
    };

    useCase = new NotifyFinishedIssuePreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockIssueCommentRepository,
      mockWebhookRepository,
    );
  });

  it('should update issue status from Preparation to Awaiting Owner when last comment starts with From:', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledTimes(1);
    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Awaiting Owner',
      }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Awaiting Owner',
      }),
      'awaiting-owner-id',
    );
    expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
      'https://github.com/user/repo/pull/1',
      mockProject,
      'https://github.com/user/repo/issues/1',
    );
  });

  it('should call setDependedIssueUrl for an approved PR when checks pass', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });
    const prUrl = 'https://github.com/user/repo/pull/42';

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: prUrl,
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
      prUrl,
      mockProject,
      'https://github.com/user/repo/issues/1',
    );
  });

  it('should warn and skip when issue is not found on the project', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(null);
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/999',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'notifyFinishedIssuePreparation skipped: issue https://github.com/user/repo/issues/999 not found on project https://github.com/users/user/projects/1',
    );
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('should warn and skip when a pull request URL has no backing project item', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(null);
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/pull/999',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'notifyFinishedIssuePreparation skipped: issue https://github.com/user/repo/pull/999 not found on project https://github.com/users/user/projects/1',
    );
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('should warn and skip when the issue has no item on the project', async () => {
    const issueUrlOnAnotherProjectOnly =
      'https://github.com/user/repo/issues/7';
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockImplementation(
      async (issueUrl: string, project: Project) =>
        project.id === mockProject.id
          ? null
          : createMockIssue({ url: issueUrl, status: 'Preparation' }),
    );
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: issueUrlOnAnotherProjectOnly,
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      `notifyFinishedIssuePreparation skipped: issue ${issueUrlOnAnotherProjectOnly} not found on project https://github.com/users/user/projects/1`,
    );
    expect(mockIssueRepository.get.mock.calls).toEqual([
      [issueUrlOnAnotherProjectOnly, mockProject],
    ]);
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should return without calling getOpenPullRequest, updateStatus, or posting any comment when the fetched issueUrl resolves to a PR-type project item, instead of processing it as a standalone task card', async () => {
    const prIssue = createMockIssue({
      url: 'https://github.com/user/repo/pull/77',
      number: 77,
      status: 'Preparation',
      isPr: true,
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(prIssue);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/pull/77',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.get).toHaveBeenCalledWith(
      'https://github.com/user/repo/pull/77',
      mockProject,
    );
    expect(mockIssueRepository.getOpenPullRequest).not.toHaveBeenCalled();
    expect(mockIssueRepository.findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(
      mockIssueCommentRepository.getCommentsFromIssue,
    ).not.toHaveBeenCalled();
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
  });

  it('should return without throwing or mutating when issue status is Done', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Done',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should return without throwing or mutating when issue status is Awaiting Workspace', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should return without throwing or mutating when issue status is Todo by human', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Todo by human',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should return without throwing or mutating when issue status is Icebox', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Icebox',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should return without throwing or mutating when issue status is Awaiting Owner', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Owner',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should move issue from Awaiting Owner to Awaiting Workspace when a trusted human posts a comment after agent completion', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Owner',
      author: 'test-user',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
        createdAt: new Date('2026-09-23T23:32:00Z'),
      }),
      createMockComment({
        author: 'test-user',
        content: 'Please investigate the alternative approach instead',
        createdAt: new Date('2026-09-23T23:37:00Z'),
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      'awaiting-workspace-id',
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should not move an Awaiting Owner issue of a non-allowed author back to Awaiting Workspace on a trusted owner reply', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Owner',
      author: 'not-allowed-user',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
        createdAt: new Date('2026-09-23T23:32:00Z'),
      }),
      createMockComment({
        author: 'test-user',
        content: 'Please investigate the alternative approach instead',
        createdAt: new Date('2026-09-23T23:37:00Z'),
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('should move issue from Awaiting Owner to Awaiting Workspace when a trusted bulk approval record follows agent completion', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Owner',
      author: 'test-user',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
        createdAt: new Date('2026-09-23T23:32:00Z'),
      }),
      createMockComment({
        content: `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD}\n- Approved: 1`,
        createdAt: new Date('2026-09-23T23:37:00Z'),
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      'awaiting-workspace-id',
    );
  });

  it('should remain in Awaiting Owner when the last comment is from the agent and owner has not yet responded', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Owner',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
        createdAt: new Date('2026-09-23T23:32:00Z'),
      }),
    ]);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should not post NO_REPORT_AGAIN when owner posts a plain comment after agent completion on a Preparation issue', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: '```json\n{}\n```',
        createdAt: new Date('2026-09-23T23:32:00Z'),
      }),
      createMockComment({
        author: 'test-user',
        content: 'Please also check the configuration file',
        createdAt: new Date('2026-09-23T23:37:00Z'),
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('NO_REPORT_AGAIN'),
    );
  });

  it('should return without throwing or mutating when issue status is Disabled', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Disabled',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should return without throwing or mutating when issue status is Failed Preparation', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Failed Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should return without throwing or mutating when issue status is In Tmux by human', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'In Tmux by human',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).resolves.toBeUndefined();

    expect(mockIssueRepository.update).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should throw IllegalIssueStatusError when issue status is the removed In Tmux by agent status', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'In Tmux by agent',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      }),
    ).rejects.toThrow(
      'Illegal issue status for https://github.com/user/repo/issues/1: expected Preparation, but got In Tmux by agent',
    );
  });

  it('should post NO_REPORT_AGAIN counter comment and skip duplicate rejection comment within dedup window', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
          createdAt: new Date(Date.now() - 30 * 60 * 1000),
        }),
      ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining('NO_REPORT_AGAIN 1/3'),
    );
  });

  it('should post NO_REPORT_AGAIN counter comment on second dispatch without report', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    const existingComments = [
      createMockComment({
        content:
          'Auto Status Check: NO_REPORT_AGAIN 1/3\n\nNo completion comment was posted. Dispatch 1 of 3 before escalation.',
        createdAt: new Date(Date.now() - 90 * 60 * 1000),
      }),
      createMockComment({
        content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
        createdAt: new Date(Date.now() - 30 * 60 * 1000),
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
      existingComments,
    );

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining('NO_REPORT_AGAIN 2/3'),
    );
  });

  it('should record the fingerprint of the token the dispatch ran with when it ended with an API error', async () => {
    const fingerprintOfUsedToken = 'f'.repeat(16);
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      apiErrorEnded: true,
      readDispatchTokenFingerprint: () => fingerprintOfUsedToken,
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining(
        `API_ERROR_TOKEN_FINGERPRINT: ${fingerprintOfUsedToken}`,
      ),
    );
  });

  it('should record the fingerprint of the token on the status check that follows an agent report when the dispatch ended with an API error', async () => {
    const fingerprintOfUsedToken = 'e'.repeat(16);
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        author: 'test-user',
        content: `From: :robot: developer (model)\n\n\`\`\`json\n{}\n\`\`\`\n\nReport.`,
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      apiErrorEnded: true,
      readDispatchTokenFingerprint: () => fingerprintOfUsedToken,
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining(
        `API_ERROR_TOKEN_FINGERPRINT: ${fingerprintOfUsedToken}`,
      ),
    );
  });

  it.each([
    {
      name: 'the threshold transition to Failed Preparation carries the failed token',
      thresholdForAutoReject: 1,
      apiErrorEnded: true,
      expectedCommentPattern: new RegExp(
        `Moved to Failed Preparation\\.[\\s\\S]*API_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}`,
      ),
    },
    {
      name: 'the interrupted comment below the threshold carries the failed token',
      thresholdForAutoReject: 3,
      apiErrorEnded: true,
      expectedCommentPattern: new RegExp(
        `SESSION_INTERRUPTED_BEFORE_COMPLETION[\\s\\S]*API_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}`,
      ),
    },
  ])(
    'writes the API error token fingerprint when $name',
    async ({
      thresholdForAutoReject,
      apiErrorEnded,
      expectedCommentPattern,
    }) => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionTerminatedBySignal: true,
        apiErrorEnded,
        readDispatchTokenFingerprint: () => 'e'.repeat(16),
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringMatching(expectedCommentPattern),
      );
    },
  );

  const escapeForRegExp = (text: string): string =>
    text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const apiErrorTokenRowAt = (hour: number): Date =>
    new Date(`2026-01-01T${String(hour).padStart(2, '0')}:00:00Z`);
  const noNextStepReportRowAt = (hour: number): Comment =>
    createMockComment({
      content: 'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
      createdAt: apiErrorTokenRowAt(hour),
    });
  const ownerConfirmationReportRowAt = (hour: number): Comment =>
    createMockComment({
      content:
        'From: :robot: agent (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
      createdAt: apiErrorTokenRowAt(hour),
    });

  it.each([
    {
      name: 'the NO_REPORT repetition counter carries the failed token',
      params: { thresholdForAutoReject: 3, apiErrorEnded: true },
      comments: [
        createMockComment({
          content:
            'Auto Status Check: NO_REPORT_AGAIN 1/3\n\nNo completion comment was posted. Dispatch 1 of 3 before escalation.',
          createdAt: new Date(Date.now() - 90 * 60 * 1000),
        }),
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
          createdAt: new Date(Date.now() - 30 * 60 * 1000),
        }),
      ],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `NO_REPORT_AGAIN 2/3[\\s\\S]*API_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}`,
      ),
    },
    {
      name: 'the rate-limit session end carries the failed token',
      params: { rateLimitRejected: true, apiErrorEnded: true },
      comments: [],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `${escapeForRegExp(RATE_LIMIT_SESSION_END_MESSAGE)}[\\s\\S]*API_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}`,
      ),
    },
    {
      name: 'the transient failure deferral carries the failed token',
      params: { deferPreparation: true, apiErrorEnded: true },
      comments: [],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `Auto Status Check: DEFERRED_TRANSIENT_FAILURE[\\s\\S]*API_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}`,
      ),
    },
    {
      name: 'the status check after a conflicted pull request carries the failed token',
      issueOverrides: { agent: 'developer' },
      params: {
        thresholdForAutoReject: 3,
        apiErrorEnded: true,
        developerAgentNames: ['developer'],
      },
      comments: [
        createMockComment({
          author: 'test-user',
          content: `From: :robot: developer (model)\n\n\`\`\`json\n{}\n\`\`\`\n\nReport.`,
          createdAt: new Date(Date.now() - 60 * 60 * 1000),
        }),
      ],
      openPullRequests: [
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: true,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ],
      expectedCommentPattern: new RegExp(
        `^Auto Status Check: REJECTED\\n- PULL_REQUEST_CONFLICTED: https://github\\.com/user/repo/pull/1\\n\\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}$`,
      ),
    },
    {
      name: 'the no-report transition to Failed Preparation carries the failed token',
      params: { thresholdForAutoReject: 2, apiErrorEnded: true },
      comments: [
        createMockComment({
          content:
            'Auto Status Check: NO_REPORT_AGAIN 1/2\n\nNo completion comment was posted. Dispatch 1 of 2 before escalation.',
          createdAt: new Date(Date.now() - 90 * 60 * 1000),
        }),
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
          createdAt: new Date(Date.now() - 30 * 60 * 1000),
        }),
      ],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `Moved to Failed Preparation[\\s\\S]*API_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}`,
      ),
    },
    {
      name: 'the silent redispatch escalation carries the failed token',
      issueOverrides: { agent: 'accounting', story: 'regular / some story' },
      params: { thresholdForAutoReject: 3, apiErrorEnded: true },
      comments: [
        createMockComment({
          content: 'Auto Status Check: DISPATCH_AGAIN accounting',
        }),
        createMockComment({
          content: 'Auto Status Check: DISPATCH_AGAIN accounting',
        }),
      ],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `Failed to receive a report from the dispatched agent for 3 consecutive dispatches[\\s\\S]*\\n\\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}$`,
      ),
    },
    {
      name: 'the reporting loop escalation carries the failed token',
      issueOverrides: { agent: 'accounting', story: 'regular / some story' },
      params: {
        thresholdForAutoReject: 3,
        apiErrorEnded: true,
        dispatchStartedAt: apiErrorTokenRowAt(3),
      },
      comments: [
        createMockComment({
          content: 'Auto Status Check: DISPATCH_AGAIN accounting',
          createdAt: apiErrorTokenRowAt(0),
        }),
        createMockComment({
          content:
            'From: :robot: accounting (model)\n```json\n{"nextStep": null}\n```',
          createdAt: apiErrorTokenRowAt(1),
        }),
        createMockComment({
          content: 'Auto Status Check: DISPATCH_AGAIN accounting',
          createdAt: apiErrorTokenRowAt(2),
        }),
      ],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `The agent has been reporting every cycle[\\s\\S]*\\n\\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}$`,
      ),
    },
    {
      name: 'the dispatch loop escalation carries the failed token',
      params: {
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        apiErrorEnded: true,
      },
      comments: [0, 1, 2, 3, 4, 5].map(noNextStepReportRowAt),
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `This no-next-step-agent task has been dispatched[\\s\\S]*\\n\\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}$`,
      ),
    },
    {
      name: 'the APPROVED status of a non-developer task carries the failed token',
      issueOverrides: { agent: 'triager' },
      params: {
        thresholdForAutoReject: 3,
        apiErrorEnded: true,
        agents: ['triager', 'developer'],
      },
      comments: [
        createMockComment({
          content:
            'From: :robot: triager (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```',
        }),
      ],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `^Auto Status Check: APPROVED\\n\\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}$`,
      ),
    },
    {
      name: 'the AWAITING_OWNER status carries the failed token',
      params: {
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        apiErrorEnded: true,
      },
      comments: [
        ...[0, 1, 2, 3].map(noNextStepReportRowAt),
        ownerConfirmationReportRowAt(4),
        ownerConfirmationReportRowAt(5),
      ],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `^Auto Status Check: AWAITING_OWNER\\n\\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}$`,
      ),
    },
    {
      name: 'the AWAITING_WORKSPACE status after a send-back reply carries the failed token',
      params: {
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        apiErrorEnded: true,
      },
      comments: [
        ownerConfirmationReportRowAt(0),
        createMockComment({
          content: 'Please check the scope again.',
          createdAt: apiErrorTokenRowAt(1),
        }),
      ],
      openPullRequests: [],
      expectedCommentPattern: new RegExp(
        `^Auto Status Check: AWAITING_WORKSPACE\\n\\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}$`,
      ),
    },
  ])(
    'writes the API error token fingerprint when $name',
    async ({
      issueOverrides,
      params,
      comments,
      openPullRequests,
      expectedCommentPattern,
    }) => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        ...issueOverrides,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        comments,
      );
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue(
        openPullRequests,
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        thresholdForAutoReject: 3,
        readDispatchTokenFingerprint: () => 'e'.repeat(16),
        ...params,
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringMatching(expectedCommentPattern),
      );
    },
  );

  it('writes the API error token fingerprint as the last line when the Awaiting Workspace keep follows a send-back', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
    });
    const agentReport = ownerConfirmationReportRowAt(0);
    const sendBack = createMockComment({
      content: 'Please check the scope again.',
      createdAt: apiErrorTokenRowAt(1),
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue
      .mockResolvedValueOnce([agentReport])
      .mockResolvedValue([agentReport, sendBack]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      thresholdForAutoReject: 3,
      deferPreparation: true,
      apiErrorEnded: true,
      readDispatchTokenFingerprint: () => 'e'.repeat(16),
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      `Auto Status Check: AWAITING_WORKSPACE\n\nAPI_ERROR_TOKEN_FINGERPRINT: ${'e'.repeat(16)}`,
    );
  });

  it('writes no token fingerprint line when the dispatch did not end with an API error', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      sessionTerminatedBySignal: true,
      apiErrorEnded: false,
      readDispatchTokenFingerprint: () => 'e'.repeat(16),
    });

    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('API_ERROR_TOKEN_FINGERPRINT'),
    );
  });

  it.each([
    {
      name: 'Done',
      status: 'Done',
      comments: [],
      expectedStatusId: null,
    },
    {
      name: 'Awaiting Workspace',
      status: 'Awaiting Workspace',
      comments: [],
      expectedStatusId: null,
    },
    {
      name: 'Todo by human',
      status: 'Todo by human',
      comments: [],
      expectedStatusId: null,
    },
    {
      name: 'Icebox',
      status: 'Icebox',
      comments: [],
      expectedStatusId: null,
    },
    {
      name: 'Awaiting Owner without an owner answer',
      status: 'Awaiting Owner',
      comments: [
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
        }),
      ],
      expectedStatusId: null,
    },
    {
      name: 'Awaiting Owner with an owner answer',
      status: 'Awaiting Owner',
      issueOverrides: { author: 'test-user' },
      comments: [
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
        }),
        createMockComment({ author: 'test-user', content: 'Please continue.' }),
      ],
      expectedStatusId: 'awaiting-workspace-id',
    },
    {
      name: 'Disabled',
      status: 'Disabled',
      comments: [],
      expectedStatusId: null,
    },
    {
      name: 'In Tmux by human',
      status: 'In Tmux by human',
      comments: [],
      expectedStatusId: null,
    },
    {
      name: 'Failed Preparation',
      status: 'Failed Preparation',
      comments: [],
      expectedStatusId: null,
    },
    {
      name: 'pending reactivation trigger',
      status: 'Preparation',
      issueOverrides: {
        dependedIssueUrls: ['https://github.com/user/repo/issues/2'],
      },
      comments: [],
      expectedStatusId: 'awaiting-workspace-id',
    },
  ])(
    'writes one API error end comment with the token fingerprint for $name',
    async ({ status, issueOverrides, comments, expectedStatusId }) => {
      const fingerprintOfUsedToken = 'a'.repeat(16);
      const expectedComment = `Auto Status Check: API_ERROR_END\n\nAPI_ERROR_TOKEN_FINGERPRINT: ${fingerprintOfUsedToken}`;
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status,
        ...issueOverrides,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        comments,
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        apiErrorEnded: true,
        readDispatchTokenFingerprint: () => fingerprintOfUsedToken,
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expectedComment,
      );
      if (expectedStatusId === null) {
        expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      } else {
        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          mockProject,
          expect.objectContaining({ status: 'Awaiting Workspace' }),
          expectedStatusId,
        );
      }
    },
  );

  it('writes a new API error end comment even when the same comment already exists', async () => {
    const fingerprintOfUsedToken = 'b'.repeat(16);
    const expectedComment = `Auto Status Check: API_ERROR_END\n\nAPI_ERROR_TOKEN_FINGERPRINT: ${fingerprintOfUsedToken}`;
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Done',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: expectedComment }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      apiErrorEnded: true,
      readDispatchTokenFingerprint: () => fingerprintOfUsedToken,
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expectedComment,
    );
  });

  it('keeps the reactivation trigger comment and adds exactly one API error end comment when the trigger already posts a message', async () => {
    const fingerprintOfUsedToken = 'c'.repeat(16);
    const expectedComment = `Auto Status Check: API_ERROR_END\n\nAPI_ERROR_TOKEN_FINGERPRINT: ${fingerprintOfUsedToken}`;
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      dependedIssueUrls: ['not-a-github-issue-url'],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      apiErrorEnded: true,
      readDispatchTokenFingerprint: () => fingerprintOfUsedToken,
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      'awaiting-workspace-id',
    );
    expect(
      mockIssueCommentRepository.createComment.mock.calls.filter(
        ([, body]) => body === expectedComment,
      ),
    ).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining(REACTIVATION_TRIGGER_COMMENT_HEAD),
    );
  });

  it.each([
    {
      name: 'without an API error',
      apiErrorEnded: false,
      fingerprint: 'd'.repeat(16),
    },
    {
      name: 'without a token fingerprint',
      apiErrorEnded: true,
      fingerprint: null,
    },
  ])(
    'does not write an API error end comment when the dispatch ended $name',
    async ({ apiErrorEnded, fingerprint }) => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Done',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        apiErrorEnded,
        readDispatchTokenFingerprint: () => fingerprint,
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('API_ERROR_TOKEN_FINGERPRINT'),
      );
    },
  );

  it('writes no token fingerprint line on the dispatch loop escalation when the dispatch did not end with an API error', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
      [0, 1, 2, 3, 4, 5].map(noNextStepReportRowAt),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      thresholdForDispatchLoop: 6,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      apiErrorEnded: false,
      readDispatchTokenFingerprint: () => 'e'.repeat(16),
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(
        'This no-next-step-agent task has been dispatched',
      ),
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('API_ERROR_TOKEN_FINGERPRINT'),
    );
  });

  it('should move to Failed Preparation on third dispatch without report', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'Auto Status Check: NO_REPORT_AGAIN 1/3\n\nNo completion comment was posted. Dispatch 1 of 3 before escalation.',
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
      createMockComment({
        content:
          'Auto Status Check: NO_REPORT_AGAIN 2/3\n\nNo completion comment was posted. Dispatch 2 of 3 before escalation.',
        createdAt: new Date(Date.now() - 30 * 60 * 1000),
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Failed Preparation' }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Failed Preparation' }),
      'failed-preparation-id',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining('3 consecutive dispatches'),
    );
  });

  it('should reset counter after agent report and not escalate prematurely', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'Auto Status Check: NO_REPORT_AGAIN 1/3\n\nNo completion comment was posted. Dispatch 1 of 3 before escalation.',
        createdAt: new Date(Date.now() - 90 * 60 * 1000),
      }),
      createMockComment({
        author: 'test-user',
        content: `From: :robot: developer (model)\n\n\`\`\`json\n{}\n\`\`\`\n\nReport.`,
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Failed Preparation' }),
      expect.anything(),
    );
  });

  it('should pass issue.agent (not null) as agentFieldValue so a same-agent report resets the no-report streak and avoids premature escalation', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });
    const dispatchStartedAt = new Date(Date.now() - 45 * 60 * 1000);

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'Auto Status Check: NO_REPORT_AGAIN 1/3\n\nNo completion comment was posted. Dispatch 1 of 3 before escalation.',
        createdAt: new Date(Date.now() - 90 * 60 * 1000),
      }),
      createMockComment({
        author: 'test-user',
        content: `From: :robot: developer (model)\n\n\`\`\`json\n{}\n\`\`\`\n\nReport.`,
        createdAt: new Date(Date.now() - 70 * 60 * 1000),
      }),
      createMockComment({
        content:
          'Auto Status Check: NO_REPORT_AGAIN 2/3\n\nNo completion comment was posted. Dispatch 2 of 3 before escalation.',
        createdAt: new Date(Date.now() - 20 * 60 * 1000),
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      dispatchStartedAt,
    });

    expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Failed Preparation' }),
      expect.anything(),
    );
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Failed Preparation' }),
      'failed-preparation-id',
    );
  });

  it('should set status to Awaiting Workspace when issue has dependent issue URLs', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      dependedIssueUrls: [
        'https://github.com/user/repo/issues/2',
        'https://github.com/user/repo/issues/3',
      ],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      'awaiting-workspace-id',
    );
    expect(consoleLogSpy).toHaveBeenCalledWith(
      expect.stringContaining('Reactivation trigger fields have been set:'),
    );
    expect(consoleLogSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'https://github.com/user/repo/issues/2, https://github.com/user/repo/issues/3',
      ),
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('Reactivation trigger fields have been set:'),
    );
    consoleLogSpy.mockRestore();
  });

  it('should enrich dependedIssueUrls from storyObjectMap when issue has none', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      dependedIssueUrls: [],
    });

    const storyObjectMap: StoryObjectMap = new Map();
    storyObjectMap.set('Some Story', {
      story: {
        id: 'story-1',
        name: 'Some Story',
        color: 'GRAY',
        description: '',
      },
      storyIssue: null,
      issues: [
        createMockIssue({
          url: 'https://github.com/user/repo/issues/1',
          dependedIssueUrls: ['https://github.com/user/repo/issues/5'],
        }),
      ],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);

    const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
    expect(consoleLogSpy).toHaveBeenCalledWith(
      expect.stringContaining('Reactivation trigger fields have been set:'),
    );
    expect(consoleLogSpy).toHaveBeenCalledWith(
      expect.stringContaining('https://github.com/user/repo/issues/5'),
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('Reactivation trigger fields have been set:'),
    );
    consoleLogSpy.mockRestore();
  });

  it('should set status to Awaiting Workspace when issue has nextActionDate set', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 10, 1, 10, 0, 0));
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      nextActionDate: new Date('2026-12-01'),
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      'awaiting-workspace-id',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining('Reactivation trigger fields have been set:'),
    );
  });

  it('should set status to Awaiting Workspace when issue has nextActionHour set', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 10, 1, 8, 0, 0));
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      nextActionHour: 9,
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      'awaiting-workspace-id',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining('Next Action Hour: 9'),
    );
  });

  it('should not send issue back to Awaiting Workspace when nextActionDate is today or earlier', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 10, 1, 10, 0, 0));
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      nextActionDate: new Date(2026, 10, 1),
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Owner' }),
      'awaiting-owner-id',
    );
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
      mockProject,
      expect.anything(),
      'awaiting-workspace-id',
    );
  });

  it('should not send issue back to Awaiting Workspace when nextActionHour has already been reached', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 10, 1, 10, 0, 0));
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      nextActionHour: 9,
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Owner' }),
      'awaiting-owner-id',
    );
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
      mockProject,
      expect.anything(),
      'awaiting-workspace-id',
    );
  });

  it('should reject and set status to Awaiting Workspace when last comment starts with Auto Status Check:', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'Auto Status Check: REJECTED\n["NO_REPORT"]',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      'awaiting-workspace-id',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('Auto Status Check: REJECTED'),
    );
  });

  it('should reject when last comment does not start with From:', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'Some other comment' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
    );
  });

  it('should reject with NO_REPORT_FROM_AGENT_BOT when last comment is a cross-issue notification starting with From: :warning:', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :warning: This message is from https://github.com/user/repo/tree/i999 AI HS Implement AI Agent (claude-sonnet-4-6)',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
    );
  });

  it('should reject and set status to Awaiting Workspace when no comments exist', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalled();
  });

  it('escalates to Failed Preparation when a dispatch that posts zero comments pushes a self-referencing agent to the silent-redispatch threshold', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'accounting',
      story: 'regular / some story',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN accounting',
      }),
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN accounting',
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.anything(),
      'failed-preparation-id',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('The agent may have crashed or stopped silently'),
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('accounting'),
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(' null'),
    );
  });

  it('should auto-escalate to Failed Preparation after threshold rejections', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'Auto Status Check: REJECTED - first' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - second' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - third' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Failed Preparation',
      }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ status: 'Failed Preparation' }),
      'failed-preparation-id',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('Auto Status Check:'),
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining(
        'Session ended without a completion comment for 4 consecutive dispatches',
      ),
    );
  });

  it('should advance to Awaiting Owner and skip escalation when current check passes even if prior rejection threshold is met', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });
    const prUrl = 'https://github.com/user/repo/pull/1';

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'Auto Status Check: REJECTED - first' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - second' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - third' }),
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: prUrl,
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Owner' }),
      mockProject,
    );
    expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Failed Preparation' }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining(
        'Failed to pass the check automatically for 3 times',
      ),
    );
    expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
      prUrl,
      mockProject,
      'https://github.com/user/repo/issues/1',
    );
  });

  it('should not auto-escalate when rejections are below threshold', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'Auto Status Check: REJECTED - first' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
  });

  it('should not auto-escalate when failed-to-pass-check comment exists even if threshold met', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'Auto Status Check: REJECTED - first' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - second' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - third' }),
      createMockComment({
        content:
          'Auto Status Check: REJECTED\n\nFailed to pass the check automatically for 3 times',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Owner',
      }),
      mockProject,
    );
  });

  it('should handle case-insensitive failed-to-pass-check comment', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'Auto Status Check: REJECTED - first' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - second' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - third' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - fourth' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - fifth' }),
      createMockComment({
        content:
          'AUTO STATUS CHECK: APPROVED\n\nFailed to pass the check automatically for 5 times',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Owner',
      }),
      mockProject,
    );
  });

  it('should not auto-escalate when new-format escalation comment with Auto Status Check prefix exists', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'Auto Status Check: REJECTED - first' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - second' }),
      createMockComment({ content: 'Auto Status Check: REJECTED - third' }),
      createMockComment({
        content:
          'Auto Status Check: APPROVED (escalated due to prior failures)\n\nFailed to pass the check automatically for 3 times',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Owner' }),
      mockProject,
    );
  });

  it('should reject when PR is not found', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :robot: developer (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nTask complete.',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
    );
  });

  it('should reject a draft PR', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'From: :robot: Test report\n```json\n{"nextStep": null}\n```',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isDraft: true,
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('PULL_REQUEST_IS_DRAFT'),
    );
  });

  it('should not reject a missing PR when the issue label is only in labelsNotRequiringPullRequest', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: ['story'],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      labelsAsLlmAgentName: ['chore', 'accounting'],
      labelsNotRequiringPullRequest: ['story'],
    });

    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
    );
  });

  it('should reject a missing PR when the issue agent matches developerAgentNames', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'my-agent',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :robot: my-agent (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nTask complete.',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['my-agent'],
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
    );
  });

  it('should reject when multiple PRs are found', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
      {
        url: 'https://github.com/user/repo/pull/2',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('MULTIPLE_PULL_REQUESTS_FOUND'),
    );
  });

  it('should reject when PR is conflicted', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: true,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('PULL_REQUEST_CONFLICTED'),
    );
  });

  it('should reject when CI job failed', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
    );
  });

  it('should reject with REQUIRED_CI_JOB_NEVER_STARTED when required checks are missing', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: false,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: ['E2E Tests', 'deploy-preview'],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('REQUIRED_CI_JOB_NEVER_STARTED'),
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('E2E Tests'),
    );
  });

  it('should reject with ANY_CI_JOB_FAILED_OR_IN_PROGRESS when CI has failures and required checks are also missing', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: ['deploy-preview'],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('deploy-preview'),
    );
  });

  it('should include PR URL in rejection comment details', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('https://github.com/user/repo/pull/1'),
    );
  });

  it('should reject when review comments are not resolved', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: false,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('ANY_REVIEW_COMMENT_NOT_RESOLVED'),
    );
  });

  it('should reject when PR is in draft state', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: 'From: Test report' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isDraft: true,
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('PULL_REQUEST_IS_DRAFT'),
    );
  });

  it('should skip PR checks and update to Awaiting Owner when issue has category label', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: ['category:frontend'],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Owner',
      }),
      mockProject,
    );
  });

  it('should check PRs when issue has category:e2e label', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: ['category:e2e'],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs).toHaveBeenCalled();
    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Owner',
      }),
      mockProject,
    );
  });

  it('should still check for report comment even when issue has category label', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: ['category:backend'],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'Auto Status Check: REJECTED\n["NO_REPORT"]',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://github.com/user/repo/issues/1',
      }),
      expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
    );
  });

  it('should skip PR checks and route to Awaiting Workspace when issue has non-developer agent field', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: [],
      agent: 'chore',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
  });

  it('should skip PR checks and route to Awaiting Workspace when issue has non-developer agent field value', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: [],
      agent: 'accounting',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
  });

  it('should route non-developer agent completing with no routing signal to Awaiting Workspace', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: [],
      agent: 'chore',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
    expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Owner' }),
      mockProject,
    );
  });

  it('should still check for report comment even when issue has llm-agent:research label', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      labels: ['llm-agent:research'],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'Auto Status Check: REJECTED\n["NO_REPORT"]',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://github.com/user/repo/issues/1' }),
      expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
    );
  });

  it('should never call setDependedIssueUrlForAllOpenPRs or its underlying findRelatedOpenPRs/getOpenPullRequest/setDependedIssueUrl calls when the fetched issue is itself a PR item', async () => {
    const prIssue = createMockIssue({
      url: 'https://github.com/user/repo/pull/10',
      status: 'Preparation',
      isPr: true,
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(prIssue);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/pull/10',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(mockIssueRepository.getOpenPullRequest).not.toHaveBeenCalled();
    expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    expect(mockIssueRepository.update).not.toHaveBeenCalled();
  });

  it('should end the dispatch loop when the dispatched agent reports with the prefix behind a leading fenced json block', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'accounting',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'From: :robot: triager\n```json\n{"nextStep": null}\n```',
      }),
      createMockComment({
        content:
          'Auto Status Check: RETURNED_TO_AWAITING_WORKSPACE\nThe report declared that this task needs no pull request.',
      }),
      createMockComment({
        content:
          '```json\n{ "nextStep": null }\n```\n\nFrom: :robot: accounting (model)\n\n## Result\nDone.',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'Awaiting Workspace',
      }),
      mockProject,
    );
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.anything(),
      'awaiting-workspace-id',
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('Auto Status Check: DISPATCH_AGAIN accounting'),
    );
  });

  it('should escalate to Failed Preparation when the assigned agent was already dispatched up to the threshold without a report', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'accounting',
      story: 'regular / some story',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN accounting',
      }),
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN accounting',
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.anything(),
      'failed-preparation-id',
    );
    expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(
        'Failed to receive a report from the dispatched agent for 3 consecutive dispatches',
      ),
    );
  });

  it('should not escalate to Failed Preparation when triager keeps dispatching the same agent', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      story: 'regular / NO STORY',
      agent: 'developer',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'From: :robot: triager\n```json\n{"nextStep": null}\n```',
      }),
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN developer',
      }),
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN developer',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
      mockProject,
      expect.anything(),
      'failed-preparation-id',
    );
  });

  it('should escalate to Failed Preparation when agent has been reporting but cannot advance past threshold', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      agent: 'accounting',
      story: 'regular / some story',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN accounting',
      }),
      createMockComment({
        content: 'From: :robot: accounting\n```json\n{}\n```',
      }),
      createMockComment({
        content: 'Auto Status Check: DISPATCH_AGAIN accounting',
      }),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
      dispatchStartedAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.anything(),
      'failed-preparation-id',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(
        'This task has been marked as Failed Preparation',
      ),
    );
  });

  describe('setDependedIssueUrl for open PRs', () => {
    it('should call setDependedIssueUrl for a non-approved PR', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      const prUrl = 'https://github.com/user/repo/pull/10';

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: 'From: Agent report' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl,
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        prUrl,
        mockProject,
        'https://github.com/user/repo/issues/1',
      );
    });

    it('should call setDependedIssueUrl for an approved PR', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      const prUrl = 'https://github.com/user/repo/pull/20';

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: 'From: Agent report' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl,
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        prUrl,
        mockProject,
        'https://github.com/user/repo/issues/1',
      );
    });

    it('should call setDependedIssueUrl for multiple PRs when multiple are linked to the issue', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      const prUrl1 = 'https://github.com/user/repo/pull/30';
      const prUrl2 = 'https://github.com/user/repo/pull/31';

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: 'From: Agent report' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl1,
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
        {
          url: prUrl2,
          isConflicted: true,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: false,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        prUrl1,
        mockProject,
        'https://github.com/user/repo/issues/1',
      );
      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        prUrl2,
        mockProject,
        'https://github.com/user/repo/issues/1',
      );
      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledTimes(2);
    });

    it('should delegate the skip-if-already-set check to the repository (setDependedIssueUrl is always called per PR)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      const prUrl = 'https://github.com/user/repo/pull/40';

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: 'From: Agent report' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl,
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
      mockIssueRepository.setDependedIssueUrl.mockResolvedValue(undefined);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        prUrl,
        mockProject,
        'https://github.com/user/repo/issues/1',
      );
    });

    it('should not call setDependedIssueUrl for a related-PR entry from findRelatedOpenPRs whose URL matches the issue URL itself (self-reference prevention)', async () => {
      const issueUrl = 'https://github.com/user/repo/issues/30';
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: issueUrl,
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.findRelatedOpenPRs).toHaveBeenCalledWith(
        issueUrl,
      );
      expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    });

    it('should log a warning and skip setDependedIssueUrl when dependedIssueUrlSeparatedByComma is not configured in project', async () => {
      const projectWithoutDependedField = createMockProject({
        dependedIssueUrlSeparatedByComma: null,
      });
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithoutDependedField,
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: 'From: Agent report' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/10',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('dependedIssueUrlSeparatedByComma'),
      );
      expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();

      consoleWarnSpy.mockRestore();
    });
  });

  describe('workflow blocker webhook notification', () => {
    const createWorkflowBlockerStoryObjectMap = (
      issueUrl: string,
    ): StoryObjectMap => {
      const map: StoryObjectMap = new Map();
      map.set('Workflow Blocker Story', {
        story: {
          id: 'story-1',
          name: 'Workflow Blocker Story',
          color: 'GRAY',
          description: '',
        },
        storyIssue: null,
        issues: [createMockIssue({ url: issueUrl })],
      });
      return map;
    };

    const createNonBlockerStoryObjectMap = (): StoryObjectMap => {
      const map: StoryObjectMap = new Map();
      map.set('Regular Story', {
        story: {
          id: 'story-2',
          name: 'Regular Story',
          color: 'GRAY',
          description: '',
        },
        storyIssue: null,
        issues: [
          createMockIssue({
            url: 'https://github.com/user/repo/issues/99',
          }),
        ],
      });
      return map;
    };

    it('should send webhook when workflow blocker issue status changes to awaitingOwnerStatus on checks pass', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createWorkflowBlockerStoryObjectMap(
          'https://github.com/user/repo/issues/1',
        ),
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl:
          'https://example.com/webhook?url={URL}&msg={MESSAGE}',
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockWebhookRepository.sendGetRequest).toHaveBeenCalledWith(
        `https://example.com/webhook?url=${encodeURIComponent('https://github.com/user/repo/issues/1')}&msg=${encodeURIComponent('Workflow blocker resolved: https://github.com/user/repo/issues/1')}`,
      );
    });

    it('should send webhook when workflow blocker issue auto-escalates', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content: 'Auto Status Check: REJECTED - first',
        }),
        createMockComment({
          content: 'Auto Status Check: REJECTED - second',
        }),
        createMockComment({
          content: 'Auto Status Check: REJECTED - third',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createWorkflowBlockerStoryObjectMap(
          'https://github.com/user/repo/issues/1',
        ),
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl:
          'https://example.com/notify={MESSAGE}',
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockWebhookRepository.sendGetRequest).toHaveBeenCalledTimes(1);
      expect(mockWebhookRepository.sendGetRequest).toHaveBeenCalledWith(
        expect.stringContaining('https://example.com/notify='),
      );
    });

    it('should not send webhook for non-blocker issues', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createNonBlockerStoryObjectMap(),
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl:
          'https://example.com/webhook?msg={MESSAGE}',
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockWebhookRepository.sendGetRequest).not.toHaveBeenCalled();
    });

    it('should not send webhook when URL is null', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockWebhookRepository.sendGetRequest).not.toHaveBeenCalled();
    });

    it('should log warning and not block workflow when webhook fails', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createWorkflowBlockerStoryObjectMap(
          'https://github.com/user/repo/issues/1',
        ),
      );
      mockWebhookRepository.sendGetRequest.mockRejectedValue(
        new Error('Network error'),
      );

      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl:
          'https://example.com/webhook?msg={MESSAGE}',
        allowedIssueAuthors: ['test-user'],
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'Failed to send workflow blocker notification:',
        expect.any(Error),
      );
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'Awaiting Owner',
        }),
        mockProject,
      );

      consoleWarnSpy.mockRestore();
    });

    it('should URL-encode placeholders in webhook URL', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createWorkflowBlockerStoryObjectMap(
          'https://github.com/user/repo/issues/1',
        ),
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl:
          'https://example.com/runTasker/notify=:={MESSAGE}',
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockWebhookRepository.sendGetRequest).toHaveBeenCalledTimes(1);
      expect(mockWebhookRepository.sendGetRequest).not.toHaveBeenCalledWith(
        expect.stringContaining('{MESSAGE}'),
      );
      expect(mockWebhookRepository.sendGetRequest).not.toHaveBeenCalledWith(
        expect.stringContaining('{URL}'),
      );
      expect(mockWebhookRepository.sendGetRequest).toHaveBeenCalledWith(
        expect.stringContaining(
          encodeURIComponent('Workflow blocker resolved:'),
        ),
      );
    });

    it('should not post Auto Status Check: AWAITING_OWNER comment when moving to Awaiting Owner', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(new Map());

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl:
          'https://example.com/webhook?url={URL}&msg={MESSAGE}',
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        'Auto Status Check: AWAITING_OWNER',
      );
    });
  });

  it('should continue and not enrich dependedIssueUrls when getStoryObjectMap throws', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
      dependedIssueUrls: [],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueRepository.getStoryObjectMap.mockRejectedValue(
      new Error('Story map unavailable'),
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'Failed to enrich dependedIssueUrls from story object map:',
      expect.any(Error),
    );
    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Owner' }),
      mockProject,
    );

    consoleWarnSpy.mockRestore();
  });

  it('should move to Awaiting Workspace when the only JSON block is invalid (not a parseable object)', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'From: :robot: agent (model)\n```json\n{invalid json}\n```',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
  });

  it('should move to Awaiting Workspace when the only JSON block contains null (not an object)', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'From: :robot: agent (model)\n```json\nnull\n```',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
  });

  it('should advance to Awaiting Owner when report JSON has no nextStep property', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content:
          'From: :robot: agent (model)\n```json\n{"status": "done", "result": "success"}\n```',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Owner' }),
      mockProject,
    );
  });

  it('should move to Awaiting Workspace when the only JSON block is a non-object (string or other primitive)', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.get.mockResolvedValue(issue);
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createMockComment({
        content: 'From: :robot: agent (model)\n```json\n"just a string"\n```',
      }),
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        url: 'https://github.com/user/repo/pull/1',
        isConflicted: false,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      issueUrl: 'https://github.com/user/repo/issues/1',
      thresholdForAutoReject: 3,
      workflowBlockerResolvedWebhookUrl: null,
      allowedIssueAuthors: ['test-user'],
    });

    expect(mockIssueRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
      mockProject,
    );
  });

  describe('author verification (allowedIssueAuthors)', () => {
    it('should treat From: comment from untrusted author as NO_REPORT_FROM_AGENT_BOT', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'attacker',
          content: 'From: :robot: Fake report',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['trusted-bot'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });

    it('should accept agent report from trusted author and route to Awaiting Owner', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'trusted-bot',
          content: '```json\n{"nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['trusted-bot'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
    });

    it('should not auto-escalate to Failed Preparation when REJECTED comments come from untrusted authors', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'attacker',
          content: 'Auto Status Check: REJECTED - first',
        }),
        createMockComment({
          author: 'attacker',
          content: 'Auto Status Check: REJECTED - second',
        }),
        createMockComment({
          author: 'attacker',
          content: 'Auto Status Check: REJECTED - third',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['trusted-bot'],
      });

      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        mockProject,
      );
    });

    it('should auto-escalate to Failed Preparation when REJECTED comments come from trusted authors', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'trusted-bot',
          content: 'Auto Status Check: REJECTED - first',
        }),
        createMockComment({
          author: 'trusted-bot',
          content: 'Auto Status Check: REJECTED - second',
        }),
        createMockComment({
          author: 'trusted-bot',
          content: 'Auto Status Check: REJECTED - third',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['trusted-bot'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
    });

    it('should ignore attacker-injected "failed to pass the check automatically" string and still escalate when trusted REJECTED comments meet threshold', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'attacker',
          content: 'failed to pass the check automatically',
        }),
        createMockComment({
          author: 'trusted-bot',
          content: 'Auto Status Check: REJECTED - first',
        }),
        createMockComment({
          author: 'trusted-bot',
          content: 'Auto Status Check: REJECTED - second',
        }),
        createMockComment({
          author: 'trusted-bot',
          content: 'Auto Status Check: REJECTED - third',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['trusted-bot'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
    });

    it('should reject author not in allowedIssueAuthors list (fail-closed)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'arbitrary-user',
          content: 'From: :robot: Report',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['trusted-bot'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        mockProject,
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });

    it('should reject all authors when allowedIssueAuthors is omitted (fail-closed)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'arbitrary-user',
          content: 'From: :robot: Report',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        mockProject,
      );
    });
  });

  describe('change-target label auto-approve', () => {
    const setupApprovedPrScenario = (issueOverrides: Partial<Issue> = {}) => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'developer',
        ...issueOverrides,
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content: 'From: :robot: developer\n```json\n{"nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
    };

    it('should not approve PR when issue has no change-target label', async () => {
      setupApprovedPrScenario();

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(
        mockIssueRepository.getPullRequestChangedFilePaths,
      ).not.toHaveBeenCalled();
      expect(mockIssueRepository.approvePullRequest).not.toHaveBeenCalled();
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        mockProject,
      );
    });

    it('should approve PR when issue has change-target label and all files are confined', async () => {
      setupApprovedPrScenario({ labels: ['change-target:src/domain'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/domain/entities/Foo.ts',
        'src/domain/usecases/Bar.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(
        mockIssueRepository.getPullRequestChangedFilePaths,
      ).toHaveBeenCalledWith('https://github.com/user/repo/pull/1');
      expect(mockIssueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/1',
      );
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        mockProject,
      );
    });

    it('should not approve PR when any changed file is outside the labeled path', async () => {
      setupApprovedPrScenario({ labels: ['change-target:src/domain'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/domain/entities/Foo.ts',
        'src/adapter/repositories/Outside.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(
        mockIssueRepository.getPullRequestChangedFilePaths,
      ).toHaveBeenCalledWith('https://github.com/user/repo/pull/1');
      expect(mockIssueRepository.approvePullRequest).not.toHaveBeenCalled();
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        mockProject,
      );
    });

    it('should approve when files are confined under any of multiple change-target labels', async () => {
      setupApprovedPrScenario({
        labels: ['change-target:src/domain', 'change-target:docs'],
      });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/domain/entities/Foo.ts',
        'docs/intro.md',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/1',
      );
    });

    it('should not approve when PR has more than 100 changed files and one file beyond entry 100 is outside the labeled path', async () => {
      setupApprovedPrScenario({ labels: ['change-target:src/domain'] });
      const filePaths: string[] = [];
      for (let i = 0; i < 150; i += 1) {
        filePaths.push(`src/domain/file${i}.ts`);
      }
      filePaths.push('src/adapter/Outside.ts');
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue(
        filePaths,
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.approvePullRequest).not.toHaveBeenCalled();
    });

    it('should match boundary-safely (change-target:foo matches foo/bar.ts but not foobar/baz.ts)', async () => {
      setupApprovedPrScenario({ labels: ['change-target:foo'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'foo/bar.ts',
        'foobar/baz.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.approvePullRequest).not.toHaveBeenCalled();
    });

    it('should approve when changed files match exact path or subpath of the labeled path', async () => {
      setupApprovedPrScenario({ labels: ['change-target:foo'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'foo/bar.ts',
        'foo/nested/baz.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/1',
      );
    });

    it('should not approve when PR has zero changed files', async () => {
      setupApprovedPrScenario({ labels: ['change-target:src/domain'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(
        mockIssueRepository.getPullRequestChangedFilePaths,
      ).toHaveBeenCalledWith('https://github.com/user/repo/pull/1');
      expect(mockIssueRepository.approvePullRequest).not.toHaveBeenCalled();
    });

    it('should not approve when there is no approved PR even if change-target label is present', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        labels: ['change-target:src/domain'],
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(
        mockIssueRepository.getPullRequestChangedFilePaths,
      ).not.toHaveBeenCalled();
      expect(mockIssueRepository.approvePullRequest).not.toHaveBeenCalled();
    });

    it('should normalize trailing slashes in change-target label paths', async () => {
      setupApprovedPrScenario({ labels: ['change-target:src/domain/'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/domain/entities/Foo.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/1',
      );
    });

    it('should normalize leading slashes in change-target label paths', async () => {
      setupApprovedPrScenario({ labels: ['change-target:/src/domain'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/domain/entities/Foo.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/1',
      );
    });

    it('should expand changeTargetPathAliases when alias matches a change-target label', async () => {
      setupApprovedPrScenario({ labels: ['change-target:adapters'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/domain/usecases/adapter-interfaces/IssueRepository.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
        changeTargetPathAliases: {
          adapters: 'src/domain/usecases/adapter-interfaces',
        },
      });

      expect(mockIssueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/1',
      );
    });

    it('should not approve when file is outside the alias-expanded path', async () => {
      setupApprovedPrScenario({ labels: ['change-target:adapters'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/domain/usecases/SomeOtherUseCase.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        changeTargetPathAliases: {
          adapters: 'src/domain/usecases/adapter-interfaces',
        },
      });

      expect(mockIssueRepository.approvePullRequest).not.toHaveBeenCalled();
    });

    it('should request changes on the pull request when a change-target-must path has no changed file', async () => {
      setupApprovedPrScenario({ labels: ['change-target-must:src/domain'] });
      mockIssueRepository.getPullRequestChangedFilePaths.mockResolvedValue([
        'src/adapter/Bar.ts',
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(
        mockIssueRepository.requestChangesWithInlineComment,
      ).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/1',
        'src/adapter/Bar.ts',
        expect.stringContaining('src/domain'),
      );
    });
  });

  describe('consoleTabsRepository integration', () => {
    let mockConsoleTabsRepository: {
      patchIssueTabTransition: jest.Mock<
        void,
        [{ item: { updatedAt: string | null } }]
      >;
      listRepositoryNamesWithOwner: jest.Mock;
      patchIssueUpdates: jest.Mock;
    };

    beforeEach(() => {
      mockConsoleTabsRepository = {
        patchIssueTabTransition: jest.fn<
          void,
          [{ item: { updatedAt: string | null } }]
        >(),
        listRepositoryNamesWithOwner: jest.fn(),
        patchIssueUpdates: jest.fn(),
      };
      useCase = new NotifyFinishedIssuePreparationUseCase(
        mockProjectRepository,
        mockIssueRepository,
        mockIssueCommentRepository,
        mockWebhookRepository,
        mockConsoleTabsRepository,
      );
    });

    it('calls patchIssueTabTransition with prs tab when issue transitions to Awaiting Owner', async () => {
      const issue = createMockIssue({
        status: 'Preparation',
        itemId: 'item-1',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(
        mockConsoleTabsRepository.patchIssueTabTransition,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          projectItemId: 'item-1',
          targetTabName: 'prs',
        }),
      );
    });

    it('passes the issue updatedAt in the patched tab item as an ISO string', async () => {
      const issue = createMockIssue({
        status: 'Preparation',
        itemId: 'item-1',
        updatedAt: new Date('2026-06-15T10:00:00.000Z'),
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(
        mockConsoleTabsRepository.patchIssueTabTransition.mock.calls[0][0].item
          .updatedAt,
      ).toBe('2026-06-15T10:00:00.000Z');
    });

    it('calls patchIssueTabTransition with null tab when issue transitions to Awaiting Workspace', async () => {
      const issue = createMockIssue({
        status: 'Preparation',
        itemId: 'item-2',
        dependedIssueUrls: ['https://github.com/user/repo/issues/99'],
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(
        mockConsoleTabsRepository.patchIssueTabTransition,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          projectItemId: 'item-2',
          targetTabName: null,
        }),
      );
    });

    it('passes relatedOpenPullRequestUrls from findRelatedOpenPRs into the prs tab item', async () => {
      const issue = createMockIssue({
        status: 'Preparation',
        itemId: 'item-1',
        isPr: false,
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/42',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);
      let capturedArg: unknown = undefined;
      mockConsoleTabsRepository.patchIssueTabTransition.mockImplementation(
        (arg: unknown) => {
          capturedArg = arg;
        },
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(capturedArg).toMatchObject({
        targetTabName: 'prs',
        item: {
          relatedOpenPullRequestUrls: ['https://github.com/user/repo/pull/42'],
        },
      });
    });

    const tabTransitions = [
      {
        targetTabName: 'prs',
        lastCommentContent: '```json\n{"nextStep": null}\n```',
      },
      {
        targetTabName: 'failed-preparation',
        lastCommentContent:
          'From: :robot: developer (model)\n```json\n{"workflowError": "fatal", "nextStep": null}\n```',
      },
    ];
    const storyOptionIdCases = [
      {
        storyOptionIdDescription: 'present',
        storyOptionId: 'opt-story-alpha',
        expectedItemStoryOptionId: 'opt-story-alpha',
      },
      {
        storyOptionIdDescription: 'null',
        storyOptionId: null,
        expectedItemStoryOptionId: null,
      },
      {
        storyOptionIdDescription: 'undefined',
        storyOptionId: undefined,
        expectedItemStoryOptionId: null,
      },
    ];

    it.each(
      tabTransitions.flatMap((tabTransition) =>
        storyOptionIdCases.map((storyOptionIdCase) => ({
          ...tabTransition,
          ...storyOptionIdCase,
        })),
      ),
    )(
      'copies the issue story option id ($storyOptionIdDescription) into the $targetTabName tab item as $expectedItemStoryOptionId',
      async ({
        targetTabName,
        lastCommentContent,
        storyOptionId,
        expectedItemStoryOptionId,
      }) => {
        const issue = createMockIssue({
          status: 'Preparation',
          itemId: 'item-1',
          story: 'Story Alpha',
          storyOptionId,
        });
        mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
        mockIssueRepository.get.mockResolvedValue(issue);
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
          createMockComment({ content: lastCommentContent }),
        ]);
        let capturedArg: unknown = undefined;
        mockConsoleTabsRepository.patchIssueTabTransition.mockImplementation(
          (arg: unknown) => {
            capturedArg = arg;
          },
        );

        await useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl: 'https://github.com/user/repo/issues/1',
          thresholdForAutoReject: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
        });

        expect(capturedArg).toMatchObject({
          projectItemId: 'item-1',
          targetTabName,
          item: {
            story: 'Story Alpha',
            storyOptionId: expectedItemStoryOptionId,
          },
        });
      },
    );

    it('does not call patchIssueTabTransition when consoleTabsRepository is not provided', async () => {
      useCase = new NotifyFinishedIssuePreparationUseCase(
        mockProjectRepository,
        mockIssueRepository,
        mockIssueCommentRepository,
        mockWebhookRepository,
      );
      const issue = createMockIssue({
        status: 'Preparation',
        dependedIssueUrls: ['https://github.com/user/repo/issues/99'],
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await expect(
        useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl: 'https://github.com/user/repo/issues/1',
          thresholdForAutoReject: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
        }),
      ).resolves.not.toThrow();
      expect(
        mockConsoleTabsRepository.patchIssueTabTransition,
      ).not.toHaveBeenCalled();
    });
  });

  describe('when missingAgentName is provided', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const taskIssueTitle = 'Register missing agent definition: impl';
    const taskIssueUrl = 'https://github.com/user/repo/issues/42';

    it('creates a task issue and sets depended issue URL when no existing open task issue exists', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
        sessionErrorLine:
          "Error: Agent 'impl' not found at /path/agents/impl.md",
      });

      expect(mockIssueRepository.searchIssue).toHaveBeenCalledWith({
        owner: 'user',
        repositoryName: 'repo',
        type: 'issue',
        state: 'open',
        title: taskIssueTitle,
      });
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        'user',
        'repo',
        taskIssueTitle,
        expect.stringContaining(issueUrl),
        ['alice'],
        [],
      );
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        'user',
        'repo',
        taskIssueTitle,
        expect.stringContaining('impl'),
        ['alice'],
        [],
      );
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        'user',
        'repo',
        taskIssueTitle,
        expect.stringContaining(
          "Error: Agent 'impl' not found at /path/agents/impl.md",
        ),
        ['alice'],
        [],
      );
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalledWith(
        'user',
        'repo',
        taskIssueTitle,
        expect.stringContaining('From: :robot:'),
        ['alice'],
        [],
      );
      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        issueUrl,
        mockProject,
        taskIssueUrl,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('impl'),
      );
    });

    it('reuses an existing open task issue and does not create a new one', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([
        {
          url: taskIssueUrl,
          title: taskIssueTitle,
          number: '42',
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
      });

      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        issueUrl,
        mockProject,
        taskIssueUrl,
      );
    });

    it('skips setDependedIssueUrl when project has no dependedIssueUrlSeparatedByComma field but still creates the task issue and returns to Awaiting Workspace', async () => {
      const projectWithoutDependedField = createMockProject({
        dependedIssueUrlSeparatedByComma: null,
      });
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithoutDependedField,
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
      });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        projectWithoutDependedField,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });

    it('uses (not captured) as error line when sessionErrorLine is not provided', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
      });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        'user',
        'repo',
        taskIssueTitle,
        expect.stringContaining('(not captured)'),
        ['alice'],
        [],
      );
    });

    it('passes the manager as the assignee to createNewIssue when manager is provided', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
      });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        'user',
        'repo',
        taskIssueTitle,
        expect.any(String),
        ['alice'],
        [],
      );
    });

    it('throws an error and does not call createNewIssue when manager is absent', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);

      await expect(
        useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl,
          thresholdForAutoReject: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
          missingAgentName: 'impl',
        }),
      ).rejects.toThrow('manager');

      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
    });

    it('creates the task issue in the tdpmReportingRepository owner/repo when configured', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(99);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
        tdpmReportingRepository: 'tdpm-owner/tdpm-repo',
      });

      expect(mockIssueRepository.searchIssue).toHaveBeenCalledWith({
        owner: 'tdpm-owner',
        repositoryName: 'tdpm-repo',
        type: 'issue',
        state: 'open',
        title: taskIssueTitle,
      });
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        'tdpm-owner',
        'tdpm-repo',
        taskIssueTitle,
        expect.stringContaining(issueUrl),
        ['alice'],
        [],
      );
      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        issueUrl,
        mockProject,
        'https://github.com/tdpm-owner/tdpm-repo/issues/99',
      );
    });

    it('falls back to the product repo when tdpmReportingRepository is not configured', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
      });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        'user',
        'repo',
        taskIssueTitle,
        expect.any(String),
        ['alice'],
        [],
      );
    });

    it('includes projectName in the missing-agent issue body when provided', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
        projectName: 'my-tdpm-project',
      });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        taskIssueTitle,
        expect.stringContaining('TDPM project: my-tdpm-project'),
        ['alice'],
        [],
      );
    });

    it('omits the TDPM project line from the missing-agent issue body when projectName is null', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        missingAgentName: 'impl',
        manager: 'alice',
        projectName: null,
      });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        taskIssueTitle,
        expect.not.stringContaining('TDPM project'),
        ['alice'],
        [],
      );
    });
  });

  describe('when deferPreparation is true', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    it('sets nextActionDate to start of tomorrow and returns item to Awaiting Workspace without creating any issue', async () => {
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
      const now = new Date('2026-08-24T10:00:00Z');
      jest.useFakeTimers();
      jest.setSystemTime(now);

      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
      });

      expect(mockIssueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateNextActionDate).toHaveBeenCalledWith(
        issueUrl,
        mockProject,
        new Date('2026-08-25T00:00:00'),
      );

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('2026-08-25'),
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'Preparation deferred due to transient failure',
        ),
      );

      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
      consoleLogSpy.mockRestore();
    });

    it('takes precedence over missingAgentName and defers without creating any issue', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
        missingAgentName: 'some-agent',
        manager: 'alice',
      });

      expect(mockIssueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    });

    it('does not defer when deferPreparation is false', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: false,
      });

      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
    });

    it('states the session stop reason in the deferral log output', async () => {
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
        sessionErrorLine:
          'Task failed 3 consecutive times with terminal_reason=api_error',
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'Task failed 3 consecutive times with terminal_reason=api_error',
        ),
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'Preparation deferred due to transient failure',
        ),
      );
      consoleLogSpy.mockRestore();
    });

    it('states that no stop reason was captured when sessionErrorLine is absent', async () => {
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('(not captured)'),
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'Preparation deferred due to transient failure',
        ),
      );
      consoleLogSpy.mockRestore();
    });

    it('defers and sets next action date even when issue status is Awaiting Workspace', async () => {
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
      const now = new Date('2026-09-05T21:00:00Z');
      jest.useFakeTimers();
      jest.setSystemTime(now);

      const issue = createMockIssue({
        url: issueUrl,
        status: 'Awaiting Workspace',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
        sessionErrorLine:
          'Task failed 3 consecutive times with terminal_reason=aborted_tools',
      });

      expect(mockIssueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'Task failed 3 consecutive times with terminal_reason=aborted_tools',
        ),
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'Preparation deferred due to transient failure',
        ),
      );
      consoleLogSpy.mockRestore();
    });

    it('routes to Awaiting Owner and does not call updateNextActionDate when the last report asked for owner confirmation with no reply at all (row 9)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('keeps Awaiting Workspace and sets the next action date to tomorrow when a reply followed the owner-confirmation report (row 10)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
        createMockComment({
          author: 'the-owner',
          content: 'Please go ahead.',
          createdAt: new Date('2026-09-25T09:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueRepository.updateNextActionDate).toHaveBeenCalledWith(
        issueUrl,
        mockProject,
        expect.any(Date),
      );
    });

    it('still routes to Awaiting Owner without calling updateNextActionDate when a reply exists only before the owner-confirmation report, none after (row 12 regression guard)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'the-owner',
          content: 'Still working on it.',
          createdAt: new Date('2026-09-25T07:00:00Z'),
        }),
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        deferPreparation: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });
  });

  describe('when moveToFailedPreparation is true', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    it('posts the Failed Preparation reason when an identical reason was posted before the current failure cycle began', async () => {
      const now = Date.now();
      const sessionErrorLine =
        'Task failed 3 consecutive times with terminal_reason=api_error; moving to Failed Preparation status.';
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content: `Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\nSession stop reason: ${sessionErrorLine}`,
          createdAt: new Date(now - 30 * 60 * 1000),
        }),
        createMockComment({
          author: 'test-user',
          content:
            '{"openedToActionMs":142,"action":"set_status","value":"Awaiting Workspace"}<!-- tdpm-console-elapsed-time -->',
          createdAt: new Date(now - 20 * 60 * 1000),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        moveToFailedPreparation: true,
        sessionErrorLine,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining(sessionErrorLine),
      );
    });

    it('moves item to Failed Preparation status without creating any issue or setting nextActionDate', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        moveToFailedPreparation: true,
      });

      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('Failed Preparation'),
      );
      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
    });

    it('resets the host-side failure streak once the status update has moved the item', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      const resetFailureStreakAfterMove = jest
        .fn()
        .mockResolvedValue(undefined);
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        moveToFailedPreparation: true,
        resetFailureStreakAfterMove,
      });

      expect(resetFailureStreakAfterMove).toHaveBeenCalledTimes(1);
      expect(
        mockIssueRepository.updateStatus.mock.invocationCallOrder[0],
      ).toBeLessThan(resetFailureStreakAfterMove.mock.invocationCallOrder[0]);
    });

    it('keeps the host-side failure streak when the status update fails', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      const resetFailureStreakAfterMove = jest
        .fn()
        .mockResolvedValue(undefined);
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.updateStatus.mockRejectedValue(
        new Error('status update failed'),
      );

      await expect(
        useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl,
          thresholdForAutoReject: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
          moveToFailedPreparation: true,
          resetFailureStreakAfterMove,
        }),
      ).rejects.toThrow('status update failed');

      expect(resetFailureStreakAfterMove).not.toHaveBeenCalled();
    });

    it('states the session stop reason in the comment', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        moveToFailedPreparation: true,
        sessionErrorLine:
          'Task failed 3 consecutive times with terminal_reason=api_error; moving to Failed Preparation status.',
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining(
          'Task failed 3 consecutive times with terminal_reason=api_error',
        ),
      );
    });

    it('states that no stop reason was captured when sessionErrorLine is absent', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        moveToFailedPreparation: true,
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('(not captured)'),
      );
    });

    it('takes precedence over deferPreparation', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        moveToFailedPreparation: true,
        deferPreparation: true,
      });

      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
    });
  });

  describe('when rateLimitRejected is true', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    it('returns the issue to Awaiting Workspace without posting a NO_REPORT_AGAIN comment (SC-3)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT'),
      );
    });

    it('does not call updateNextActionDate unlike deferPreparation (SC-4)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
    });

    it('does not move to Failed Preparation even when 2 prior NO_REPORT_FROM_AGENT_BOT rejections exist (SC-5)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
        }),
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
    });

    it('does not trigger rateLimitRejected behavior when rateLimitRejected is false (pinned existing behavior)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: 'From: :robot: Test report' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: false,
      });

      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
    });

    it('posts the rate-limit session-end comment using the shared RATE_LIMIT_SESSION_END_MESSAGE constant (AC5)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        issue,
        RATE_LIMIT_SESSION_END_MESSAGE,
      );
    });

    it('routes to Awaiting Owner and posts no comment when the last report asked for owner confirmation with no reply at all (row 1)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('keeps Awaiting Workspace and posts the rate-limit comment when a reply followed the owner-confirmation report (row 2)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
        createMockComment({
          author: 'the-owner',
          content: 'Please go ahead.',
          createdAt: new Date('2026-09-25T09:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        issue,
        RATE_LIMIT_SESSION_END_MESSAGE,
      );
    });

    it('keeps Awaiting Workspace and posts the rate-limit comment when there is no trusted-agent report at all (row 3)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        issue,
        RATE_LIMIT_SESSION_END_MESSAGE,
      );
    });

    it('still routes to Awaiting Owner when a reply exists only before the owner-confirmation report, none after (row 4 regression guard)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'the-owner',
          content: 'Still working on it.',
          createdAt: new Date('2026-09-25T07:00:00Z'),
        }),
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });
  });

  describe('when promptTooLongOnResume is true', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    it('returns the issue to Awaiting Workspace without posting a NO_REPORT comment', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT'),
      );
    });

    it('does not call updateNextActionDate unlike deferPreparation', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: true,
      });

      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
    });

    it('does not move to Failed Preparation even when 2 prior NO_REPORT_FROM_AGENT_BOT rejections exist', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
        }),
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: true,
      });

      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
    });

    it('does not trigger promptTooLongOnResume behavior when promptTooLongOnResume is false (pinned existing behavior)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: 'From: :robot: Test report' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: false,
      });

      expect(mockIssueRepository.updateNextActionDate).not.toHaveBeenCalled();
    });

    it('routes to Awaiting Owner and posts no comment when the last report asked for owner confirmation with no reply at all (row 5)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('keeps Awaiting Workspace and posts the prompt-too-long comment when a reply followed the owner-confirmation report (row 6)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
        createMockComment({
          author: 'the-owner',
          content: 'Please go ahead.',
          createdAt: new Date('2026-09-25T09:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        issue,
        expect.stringContaining(
          'the resumed conversation exceeded the model prompt length limit',
        ),
      );
    });

    it('keeps Awaiting Workspace and posts the prompt-too-long comment when there is no trusted-agent report at all (row 7)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        issue,
        expect.stringContaining(
          'the resumed conversation exceeded the model prompt length limit',
        ),
      );
    });

    it('still routes to Awaiting Owner when a reply exists only before the owner-confirmation report, none after (row 8 regression guard)', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'the-owner',
          content: 'Still working on it.',
          createdAt: new Date('2026-09-25T07:00:00Z'),
        }),
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        promptTooLongOnResume: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });
  });

  describe('allowedIssueAuthors fail-closed behavior', () => {
    it('should reject agent reports from any author when allowedIssueAuthors is null (fail-closed)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'any-author',
          content: 'From: :robot: Real report',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        mockProject,
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });
  });

  describe('PULL_REQUEST_NOT_FOUND suppressed when latest report is from non-developer agent', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    it('does not reject with PULL_REQUEST_NOT_FOUND when issue agent is triager and triager posted nextStep:null with no PR', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'triager',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: triager (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nWaiting for owner approval.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        agents: ['triager', 'developer'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
    });

    it('still rejects with PULL_REQUEST_NOT_FOUND when developer agent posted nextStep:null and no PR exists', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'developer',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nTask complete.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        mockProject,
      );
    });

    it('does not reject with PULL_REQUEST_NOT_FOUND when agents is not configured and triager posted nextStep:null with no PR', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'triager',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: triager (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nWaiting for owner.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
    });

    it('does not reject with PULL_REQUEST_NOT_FOUND when triager posted waitingForOwnerApproval:true with nextStep:null and no PR', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'triager',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: triager (claude-sonnet-4-6)\n```json\n{"waitingForOwnerApproval": true, "nextStep": null}\n```\n\nWaiting for owner.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        agents: ['triager', 'developer'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
    });

    it('does not reject with PULL_REQUEST_NOT_FOUND when accounting agent posted nextStep:null and issue agent is accounting', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'accounting',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: accounting (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nInvestigation complete.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        agents: ['accounting', 'developer', 'pr-reviewer'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
    });

    it('does not reject with PULL_REQUEST_NOT_FOUND when liaison agent posted nextStep:null and issue agent is liaison', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'liaison',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: liaison (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nCommunication task complete.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        agents: ['liaison', 'developer', 'pr-reviewer'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
    });

    it('does not reject with PULL_REQUEST_NOT_FOUND when pr-reviewer agent posted nextStep:null and issue agent is pr-reviewer', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'pr-reviewer',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: pr-reviewer (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nReview complete.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        agents: ['developer', 'pr-reviewer'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
    });

    it('does not reject with PULL_REQUEST_NOT_FOUND when newly added agent absent from agents config posted nextStep:null and issue agent is new-functional-agent', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'new-functional-agent',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: new-functional-agent (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nInvestigation complete.',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        agents: ['triager', 'developer', 'pr-reviewer'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
    });

    it('does not reject with PULL_REQUEST_NOT_FOUND when there is no prior agent report and no PR exists', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'developer',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        agents: ['triager', 'developer', 'pr-reviewer'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('PULL_REQUEST_NOT_FOUND'),
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });
  });

  describe('non-developer agent CI failure reassignment', () => {
    const makeProjectWithDeveloper = (developerName = 'developer') =>
      createMockProject({
        dependedIssueUrlSeparatedByComma: {
          name: 'Depended Issue URL',
          fieldId: 'depended-field-id',
        },
        agent: {
          name: 'Agent',
          fieldId: 'agent-field-id',
          options: [
            {
              id: 'opt-developer',
              name: developerName,
              color: 'GRAY',
              description: '',
            },
          ],
        },
      });

    it('should return issue to Awaiting Workspace and keep its chore agent when chore agent has exactly one linked PR with failing CI', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'chore',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        projectWithDeveloper,
      );
      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringContaining('https://github.com/user/repo/pull/99'),
      );
    });

    it('should route to Awaiting Workspace when chore agent has exactly one linked PR where all CI passes', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'chore',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        projectWithDeveloper,
      );
      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('should not trigger reassignment when chore agent has no linked PRs', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'chore',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        projectWithDeveloper,
      );
    });

    it('should not trigger the new path when developer agent has a failing CI PR', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'developer',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        projectWithDeveloper,
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
      );
    });

    it('should keep the chore agent and not write the Agent field when chore agent has a failing CI PR with developerAgentNames configured', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'chore',
      });
      const projectWithCustomDeveloper =
        makeProjectWithDeveloper('custom-developer');
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithCustomDeveloper,
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
        developerAgentNames: ['custom-developer'],
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('should not trigger the new path when agent is null', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: null,
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('should not trigger the new path when agent is pr-reviewer', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'pr-reviewer',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
      );
    });

    it('pins the CI-failing routing of a chore agent issue with unset, null or empty developerAgentNames: no Agent field write and no CI-failure comment', async () => {
      const cases: { developerAgentNames: string[] | null | undefined }[] = [
        { developerAgentNames: undefined },
        { developerAgentNames: null },
        { developerAgentNames: [] },
      ];
      for (const { developerAgentNames } of cases) {
        jest.clearAllMocks();
        const issue = createMockIssue({
          url: 'https://github.com/user/repo/issues/1',
          status: 'Preparation',
          agent: 'chore',
        });
        const project = makeProjectWithDeveloper();
        mockProjectRepository.getByUrl.mockResolvedValue(project);
        mockIssueRepository.get.mockResolvedValue(issue);
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
          createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
        ]);
        mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
          {
            url: 'https://github.com/user/repo/pull/99',
            isConflicted: false,
            isPassedAllCiJob: false,
            isCiStateSuccess: false,
            isResolvedAllReviewComments: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
          },
        ]);

        await useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl: 'https://github.com/user/repo/issues/1',
          thresholdForAutoReject: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: null,
          developerAgentNames,
        });

        expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
        expect(mockIssueRepository.update).toHaveBeenCalledTimes(1);
        expect(mockIssueRepository.update).toHaveBeenCalledWith(
          expect.objectContaining({ status: 'Awaiting Workspace' }),
          expect.anything(),
        );
        expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'awaiting-workspace-id',
        );
        expect(
          mockIssueCommentRepository.createComment,
        ).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
        );
      }
    });

    it('should not reject issue when developerAgentNames is null even when agent has a failing CI PR', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'pr-reviewer',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
        developerAgentNames: null,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
      );
    });

    it('should keep the pr-reviewer agent and not write the Agent field when pr-reviewer agent has a failing CI PR and developerAgentNames is set', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'pr-reviewer',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        projectWithDeveloper,
      );
      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
        }),
        expect.stringContaining('ANY_CI_JOB_FAILED_OR_IN_PROGRESS'),
      );
    });

    it('should not trigger the new path when chore agent has two failing CI linked PRs', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        agent: 'chore',
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/99',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
        {
          url: 'https://github.com/user/repo/pull/100',
          isConflicted: false,
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('should never reach the CI-failure reassignment check at all for a PR-type Preparation item, calling neither findRelatedOpenPRs, getOpenPullRequest nor setIssueAgentField', async () => {
      const prIssue = createMockIssue({
        url: 'https://github.com/user/repo/pull/1',
        status: 'Preparation',
        agent: 'chore',
        isPr: true,
      });
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      mockIssueRepository.get.mockResolvedValue(prIssue);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/pull/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: null,
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.findRelatedOpenPRs).not.toHaveBeenCalled();
      expect(mockIssueRepository.getOpenPullRequest).not.toHaveBeenCalled();
      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });
  });

  describe('null routing field dispatch loop detection', () => {
    it('should escalate to Failed Preparation when a task with no routing field has been re-dispatched up to the dispatch loop threshold', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'This no-next-step-agent task has been dispatched',
        ),
      );
    });

    it('should not escalate when only one null-nextStep report exists below the threshold', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        expect.anything(),
      );
    });
  });

  describe('getLatestReopenedEventAt integration into the dispatch loop (issue #2814)', () => {
    it('passes issueRepository.getLatestReopenedEventAt through to the dispatch-loop escalation decision, and its value changes whether escalation fires', async () => {
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      const nullStepComment = (createdAt: Date) =>
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt,
        });
      const comments = [
        nullStepComment(new Date('2026-01-01T00:00:00Z')),
        nullStepComment(new Date('2026-01-02T00:00:00Z')),
        nullStepComment(new Date('2026-01-03T00:00:00Z')),
      ];
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        comments,
      );

      const runParams = {
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      };

      const issueBeforeReopen = createMockIssue({
        url: runParams.issueUrl,
        status: 'Preparation',
        story: 'regular / some story',
      });
      mockIssueRepository.get.mockResolvedValue(issueBeforeReopen);
      mockIssueRepository.getLatestReopenedEventAt.mockResolvedValueOnce(null);

      await useCase.run(runParams);

      expect(mockIssueRepository.getLatestReopenedEventAt).toHaveBeenCalledWith(
        issueBeforeReopen,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'failed-preparation-id',
      );

      mockIssueRepository.getLatestReopenedEventAt.mockClear();
      mockIssueRepository.updateStatus.mockClear();
      mockIssueRepository.update.mockClear();
      mockIssueCommentRepository.createComment.mockClear();

      const issueAfterReopen = createMockIssue({
        url: runParams.issueUrl,
        status: 'Preparation',
        story: 'regular / some story',
      });
      mockIssueRepository.get.mockResolvedValue(issueAfterReopen);
      mockIssueRepository.getLatestReopenedEventAt.mockResolvedValueOnce(
        new Date('2026-01-01T12:00:00Z'),
      );

      await useCase.run(runParams);

      expect(mockIssueRepository.getLatestReopenedEventAt).toHaveBeenCalledWith(
        issueAfterReopen,
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
    });
  });

  describe('RepositoryArchivedError handling', () => {
    it('returns without throwing when issueRepository.update throws RepositoryArchivedError', async () => {
      const { RepositoryArchivedError } =
        await import('./NotifyFinishedIssuePreparationUseCase');
      const issue = createMockIssue({
        url: 'https://github.com/user/archived-repo/issues/1',
        status: 'Preparation',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.update.mockRejectedValue(
        new RepositoryArchivedError('user', 'archived-repo'),
      );

      await expect(
        useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl: 'https://github.com/user/archived-repo/issues/1',
          thresholdForAutoReject: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe('workflowError routing', () => {
    const projectWithAwaitingOwner = () =>
      createMockProject({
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
              color: 'GRAY',
              description: '',
            },
            {
              id: 'failed-preparation-id',
              name: 'Failed Preparation',
              color: 'RED',
              description: '',
            },
            {
              id: 'awaiting-quality-check-id',
              name: 'Awaiting Quality Check',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'todo-by-human-id',
              name: 'Todo by human',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'awaiting-owner-id',
              name: 'Awaiting Owner',
              color: 'PINK',
              description: '',
            },
          ],
        },
        dependedIssueUrlSeparatedByComma: {
          name: 'Depended Issue URL',
          fieldId: 'depended-field-id',
        },
      });

    it('moves the issue to Failed Preparation when the last agent report has a non-empty workflowError', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"workflowError": "missing required configuration", "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        expect.anything(),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        'Workflow error: missing required configuration',
      );
    });

    it('calls setDependedIssueUrl for open PRs when workflowError routes to Failed Preparation', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"workflowError": "fatal", "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/2',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        'https://github.com/user/repo/pull/2',
        expect.anything(),
        'https://github.com/user/repo/issues/1',
      );
    });

    it('trims the workflowError value in the comment', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"workflowError": "  needs attention  ", "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        'Workflow error: needs attention',
      );
    });

    it('does not route to Failed Preparation when workflowError is an empty string', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"workflowError": "", "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        expect.anything(),
      );
    });

    it("does not route to Failed Preparation when the only report's self-declared posting agent does not match the issue agent field", async () => {
      const issue = createMockIssue({
        status: 'Preparation',
        agent: 'developer',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: pr-reviewer (model)\n```json\n{"workflowError": "missing required configuration", "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        expect.anything(),
      );
    });
  });

  describe('needOwnerConfirmationOrApproval routing', () => {
    const projectWithAwaitingOwner = () =>
      createMockProject({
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
              color: 'GRAY',
              description: '',
            },
            {
              id: 'failed-preparation-id',
              name: 'Failed Preparation',
              color: 'RED',
              description: '',
            },
            {
              id: 'awaiting-quality-check-id',
              name: 'Awaiting Quality Check',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'todo-by-human-id',
              name: 'Todo by human',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'awaiting-owner-id',
              name: 'Awaiting Owner',
              color: 'PINK',
              description: '',
            },
          ],
        },
        dependedIssueUrlSeparatedByComma: {
          name: 'Depended Issue URL',
          fieldId: 'depended-field-id',
        },
      });

    it('moves the issue to Awaiting Owner when the last agent report has needOwnerConfirmationOrApproval true', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        expect.anything(),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        'Owner confirmation or approval required',
      );
    });

    it('does not create the needOwnerConfirmation comment when the field is false', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": false, "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        'Owner confirmation or approval required',
      );
    });

    it('logs an error and returns early when project has no Awaiting Owner status', async () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation();
      const projectWithoutAwaitingOwner = createMockProject({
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
              color: 'GRAY',
              description: '',
            },
            {
              id: 'failed-preparation-id',
              name: 'Failed Preparation',
              color: 'RED',
              description: '',
            },
          ],
        },
        dependedIssueUrlSeparatedByComma: {
          name: 'Depended Issue URL',
          fieldId: 'depended-field-id',
        },
      });
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithoutAwaitingOwner,
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('Awaiting Owner'),
      );
      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        expect.anything(),
      );
      consoleError.mockRestore();
    });

    it('workflowError takes priority over needOwnerConfirmationOrApproval when both are set', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: developer (model)\n```json\n{"workflowError": "blocking error", "needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Failed Preparation' }),
        expect.anything(),
      );
      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        expect.anything(),
      );
    });

    it("does not move the issue to Awaiting Owner when the only report's self-declared posting agent does not match the issue agent field", async () => {
      const issue = createMockIssue({
        status: 'Preparation',
        agent: 'developer',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: pr-reviewer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        expect.anything(),
      );
    });
  });

  describe('needOwnerConfirmationOrApproval priority over dispatch-loop escalation (issue #3193)', () => {
    const atHour = (hour: number): Date =>
      new Date(`2026-01-01T${String(hour).padStart(2, '0')}:00:00Z`);
    const noNextStepReport = (createdAt: Date): Comment =>
      createMockComment({
        content:
          'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        createdAt,
      });
    const noNextStepReportRequestingOwnerConfirmation = (
      createdAt: Date,
    ): Comment =>
      createMockComment({
        content:
          'From: :robot: agent (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
        createdAt,
      });

    it('routes to Awaiting Owner instead of escalating to Failed Preparation when the 6th consecutive no-next-step-agent report also requests owner confirmation with no reply (CC1)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        noNextStepReport(atHour(0)),
        noNextStepReport(atHour(1)),
        noNextStepReport(atHour(2)),
        noNextStepReport(atHour(3)),
        noNextStepReportRequestingOwnerConfirmation(atHour(4)),
        noNextStepReportRequestingOwnerConfirmation(atHour(5)),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        expect.anything(),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'awaiting-owner-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'This no-next-step-agent task has been dispatched',
        ),
      );
    });

    it('still escalates to Failed Preparation at the dispatch loop threshold when none of the 6 consecutive reports requests owner confirmation (CC2 regression guard)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        noNextStepReport(atHour(0)),
        noNextStepReport(atHour(1)),
        noNextStepReport(atHour(2)),
        noNextStepReport(atHour(3)),
        noNextStepReport(atHour(4)),
        noNextStepReport(atHour(5)),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'This no-next-step-agent task has been dispatched',
        ),
      );
    });

    it('still escalates to Failed Preparation when a trusted human reply resets the cycle after an earlier owner-confirmation report (CC3 regression guard)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        noNextStepReportRequestingOwnerConfirmation(atHour(0)),
        createMockComment({
          author: 'the-owner',
          content: 'Go ahead.',
          createdAt: atHour(1),
        }),
        noNextStepReport(atHour(2)),
        noNextStepReport(atHour(3)),
        noNextStepReport(atHour(4)),
        noNextStepReport(atHour(5)),
        noNextStepReport(atHour(6)),
        noNextStepReport(atHour(7)),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'This no-next-step-agent task has been dispatched',
        ),
      );
    });
  });

  describe('notification suppression: prohibited GitHub Issue comment cases', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    const prohibitedCases = [
      {
        description: 'transient failure deferral notification',
        setup: () => {
          const issue = createMockIssue({
            url: issueUrl,
            status: 'Preparation',
          });
          mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
          mockIssueRepository.get.mockResolvedValue(issue);
          return {
            runArgs: {
              projectUrl: 'https://github.com/users/user/projects/1',
              issueUrl,
              thresholdForAutoReject: 3,
              workflowBlockerResolvedWebhookUrl: null,
              allowedIssueAuthors: ['test-user'],
              deferPreparation: true,
              sessionErrorLine: 'api_error_transient',
            },
            expectedLogFragment:
              'Preparation deferred due to transient failure',
          };
        },
      },
      {
        description: 'dependency URL notification',
        setup: () => {
          const issue = createMockIssue({
            url: issueUrl,
            status: 'Preparation',
            dependedIssueUrls: ['https://github.com/user/repo/issues/2'],
          });
          mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
          mockIssueRepository.get.mockResolvedValue(issue);
          return {
            runArgs: {
              projectUrl: 'https://github.com/users/user/projects/1',
              issueUrl,
              thresholdForAutoReject: 3,
              workflowBlockerResolvedWebhookUrl: null,
              allowedIssueAuthors: ['test-user'],
            },
            expectedLogFragment: 'Reactivation trigger fields have been set:',
          };
        },
      },
    ];

    it.each(prohibitedCases)(
      'outputs $description to console.log and does not post a GitHub Issue comment',
      async ({ setup }) => {
        const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
        const { runArgs, expectedLogFragment } = setup();

        await useCase.run(runArgs);

        expect(consoleLogSpy).toHaveBeenCalledWith(
          expect.stringContaining(expectedLogFragment),
        );
        expect(
          mockIssueCommentRepository.createComment,
        ).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining(expectedLogFragment),
        );
        consoleLogSpy.mockRestore();
      },
    );
  });

  describe('agent report posted before the dispatch start of the finished session', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const minutesAgo = (minutes: number): Date =>
      new Date(Date.now() - minutes * 60 * 1000);
    const reportWithoutRoutingSignal = (createdAt: Date): Comment =>
      createMockComment({
        author: 'test-user',
        content:
          'From: :robot: chore (model)\n\nCompleted the task.\n\n```json\n{}\n```',
        createdAt,
      });
    const noReportCounterComment = (
      dispatchCount: number,
      createdAt: Date,
    ): Comment =>
      createMockComment({
        author: 'test-user',
        content: `Auto Status Check: NO_REPORT_AGAIN ${dispatchCount}/3\n\nNo completion comment was posted. Dispatch ${dispatchCount} of 3 before escalation.`,
        createdAt,
      });
    const noReportRejectionComment = (createdAt: Date): Comment =>
      createMockComment({
        author: 'test-user',
        content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
        createdAt,
      });

    beforeEach(() => {
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: issueUrl,
          status: 'Preparation',
          agent: 'chore',
        }),
      );
    });

    it('treats a report posted before the dispatch start as no report and posts the first no-report counter', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithoutRoutingSignal(minutesAgo(180)),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: minutesAgo(60),
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('NO_REPORT_AGAIN 1/3'),
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });

    it('treats a report created before the dispatch start and edited after it as no report and posts the first no-report counter', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          ...reportWithoutRoutingSignal(minutesAgo(180)),
          updatedAt: minutesAgo(30),
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: minutesAgo(60),
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('NO_REPORT_AGAIN 1/3'),
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });

    it('treats an owner-confirmation report created before the owner question and edited after the dispatch start as no report and posts the first no-report counter', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: minutesAgo(180),
          updatedAt: minutesAgo(30),
        }),
        createMockComment({
          author: 'test-user',
          content: 'Why did this come to me?',
          createdAt: minutesAgo(90),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: minutesAgo(60),
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('NO_REPORT_AGAIN 1/3'),
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });

    it('increments the no-report counter on the second dispatch that posts nothing after an earlier report', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithoutRoutingSignal(minutesAgo(600)),
        noReportCounterComment(1, minutesAgo(300)),
        noReportRejectionComment(minutesAgo(300)),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: minutesAgo(60),
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('NO_REPORT_AGAIN 2/3'),
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });

    it('moves the issue to Failed Preparation on the third dispatch that posts nothing after an earlier report', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithoutRoutingSignal(minutesAgo(600)),
        noReportCounterComment(1, minutesAgo(500)),
        noReportRejectionComment(minutesAgo(500)),
        noReportCounterComment(2, minutesAgo(300)),
        noReportRejectionComment(minutesAgo(300)),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: minutesAgo(60),
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('3 consecutive dispatches'),
      );
    });

    it('honors a report posted after the dispatch start', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithoutRoutingSignal(minutesAgo(600)),
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: minutesAgo(30),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: minutesAgo(60),
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT'),
      );
    });

    it('honors a report posted exactly at the dispatch start', async () => {
      const dispatchStartedAt = minutesAgo(60);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date(dispatchStartedAt.getTime()),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
    });

    it('honors the latest report whatever its age when no dispatch start is given', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithoutRoutingSignal(minutesAgo(180)),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT'),
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
    });
  });

  describe('NO_REPORT_FROM_AGENT_BOT path respects an unanswered owner-confirmation request from an earlier dispatch', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    beforeEach(() => {
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: issueUrl,
          status: 'Preparation',
          agent: 'chore',
        }),
      );
    });

    it('routes to Awaiting Owner instead of escalating NO_REPORT_FROM_AGENT_BOT when the unscoped last report asked for owner confirmation with no reply at all (row 13)', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2026-09-25T09:00:00Z'),
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
    });

    it('keeps the existing no-report escalation when a reply followed the owner-confirmation report, even though both predate this dispatch (row 14)', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date('2026-09-25T06:00:00Z'),
        }),
        createMockComment({
          author: 'the-owner',
          content: 'Go ahead.',
          createdAt: new Date('2026-09-25T07:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2026-09-25T09:00:00Z'),
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('NO_REPORT_AGAIN 1/3'),
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });

    it('still routes to Awaiting Owner when a reply exists only before the owner-confirmation report, none after (row 16 regression guard)', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'the-owner',
          content: 'Still working on it.',
          createdAt: new Date('2026-09-25T05:00:00Z'),
        }),
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date('2026-09-25T06:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2026-09-25T09:00:00Z'),
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('routes a no-worker dispatch to Awaiting Workspace when only an earlier report requested owner confirmation', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date('2026-09-25T08:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2026-09-25T09:00:00Z'),
        noWorkerAdmitted: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
    });

    it('routes a worker-ran dispatch to Awaiting Owner when its report requests owner confirmation', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content:
            'From: :robot: chore (model)\n\nNeeds the owner.\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date('2026-09-25T10:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2026-09-25T09:00:00Z'),
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
    });

    it('routes a no-worker dispatch with no report or earlier owner request to Awaiting Workspace', async () => {
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2026-09-25T09:00:00Z'),
        noWorkerAdmitted: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Owner' }),
        'awaiting-owner-id',
      );
    });
  });

  describe('STORY_SET_WITH_EMPTY_BODY rejection', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    const reportWithNoDeclaredAgent = (): Comment =>
      createMockComment({
        author: 'test-user',
        content:
          'From: :robot: triager (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nWaiting for owner approval.',
      });

    it('rejects with STORY_SET_WITH_EMPTY_BODY when Story is set to an active value and body is empty', async () => {
      mockIssueRepository.getIssueBodyEditHistory.mockResolvedValue([
        'Earlier body text',
        '',
      ]);
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        story: 'regular / some story',
        body: '',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Auto Status Check: REJECTED\n- STORY_SET_WITH_EMPTY_BODY',
      );
    });

    it('rejects with STORY_SET_WITH_EMPTY_BODY when Story is set to an active value and body is whitespace only', async () => {
      mockIssueRepository.getIssueBodyEditHistory.mockResolvedValue([
        'Earlier body text',
      ]);
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        story: 'regular / some story',
        body: '   ',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({
          url: issueUrl,
          status: 'Awaiting Workspace',
        }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Auto Status Check: REJECTED\n- STORY_SET_WITH_EMPTY_BODY',
      );
    });

    it('does not reject with STORY_SET_WITH_EMPTY_BODY when Story is set to an active value and body has content', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        story: 'regular / some story',
        body: 'Some real content',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('STORY_SET_WITH_EMPTY_BODY'),
      );
    });

    it('does not reject with STORY_SET_WITH_EMPTY_BODY when Story is unset and body is empty', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        story: null,
        body: '',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('STORY_SET_WITH_EMPTY_BODY'),
      );
    });

    it('does not reject with STORY_SET_WITH_EMPTY_BODY when Story is set to the no-story value and body is empty', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        story: NO_STORY_STORY_NAME,
        body: '',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('STORY_SET_WITH_EMPTY_BODY'),
      );
    });

    it('does not reject with STORY_SET_WITH_EMPTY_BODY when the item is a pull request even with an active Story and empty body', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        story: 'regular / some story',
        body: '',
        isPr: true,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('STORY_SET_WITH_EMPTY_BODY'),
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    });
  });

  describe('STORY_SET_WITH_EMPTY_BODY edit history', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';

    const reportWithNoNextStepAgent = (): Comment =>
      createMockComment({
        author: 'test-user',
        content:
          'From: :robot: triager (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nWaiting for owner approval.',
      });

    const runWithIssue = async (
      overrides: Parameters<typeof createMockIssue>[0],
    ): Promise<void> => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        ...overrides,
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoNextStepAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });
    };

    it.each([
      {
        name: 'no edit is recorded',
        body: '',
        history: [],
      },
      {
        name: 'every recorded version is empty or whitespace-only',
        body: '',
        history: ['', '   ', '\n\t'],
      },
      {
        name: 'every recorded version is whitespace-only and the body is whitespace-only',
        body: '  ',
        history: ['  ', ''],
      },
    ])(
      'does not reject when the body has been empty since creation: $name',
      async ({ body, history }) => {
        mockIssueRepository.getIssueBodyEditHistory.mockResolvedValue(history);

        await runWithIssue({ story: 'regular / some story', body });

        expect(
          mockIssueRepository.getIssueBodyEditHistory,
        ).toHaveBeenCalledWith(issueUrl);
        expect(
          mockIssueCommentRepository.createComment,
        ).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining('STORY_SET_WITH_EMPTY_BODY'),
        );
      },
    );

    it.each([
      {
        name: 'the only earlier version has text',
        history: ['Earlier body text'],
      },
      {
        name: 'an earlier version has text among empty versions',
        history: ['', 'Earlier body text', ''],
      },
    ])(
      'rejects with STORY_SET_WITH_EMPTY_BODY when the body is empty now and $name',
      async ({ history }) => {
        mockIssueRepository.getIssueBodyEditHistory.mockResolvedValue(history);

        await runWithIssue({ story: 'regular / some story', body: '' });

        expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
          expect.objectContaining({ url: issueUrl }),
          'Auto Status Check: REJECTED\n- STORY_SET_WITH_EMPTY_BODY',
        );
      },
    );

    it.each([
      {
        name: 'the body has content',
        overrides: { body: 'Some real content' },
      },
      {
        name: 'Story is unset',
        overrides: { story: null, body: '' },
      },
      {
        name: 'Story is the no-story value',
        overrides: { story: NO_STORY_STORY_NAME, body: '' },
      },
      {
        name: 'the item is a pull request',
        overrides: { body: '', isPr: true },
      },
    ])(
      'does not fetch the body edit history when $name',
      async ({ overrides }) => {
        await runWithIssue({ story: 'regular / some story', ...overrides });

        expect(
          mockIssueRepository.getIssueBodyEditHistory,
        ).not.toHaveBeenCalled();
      },
    );

    it('rejects with STORY_SET_WITH_EMPTY_BODY and logs the error when the body edit history cannot be fetched', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        mockIssueRepository.getIssueBodyEditHistory.mockRejectedValue(
          new Error('GitHub GraphQL API unavailable'),
        );

        await runWithIssue({ story: 'regular / some story', body: '' });

        expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
          expect.objectContaining({ url: issueUrl }),
          'Auto Status Check: REJECTED\n- STORY_SET_WITH_EMPTY_BODY',
        );
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining(issueUrl),
          expect.any(Error),
        );
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });
  });

  describe('NO_REPORT_FROM_AGENT_BOT rejection with silent-dispatch marker', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const silentDispatchMarkerBody =
      'Some issue instructions.\n\n<!-- TDPM_SILENT_DISPATCH_ALLOWED -->';
    const normalBody = 'Test issue body content';

    const reportWithNoDeclaredAgent = (): Comment =>
      createMockComment({
        author: 'test-user',
        content:
          'From: :robot: triager (claude-sonnet-4-6)\n```json\n{"nextStep": null}\n```\n\nWaiting for owner approval.',
      });

    it('does not push NO_REPORT_FROM_AGENT_BOT when lastAgentReport is present and marker is present', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        body: silentDispatchMarkerBody,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });

    it('does not push NO_REPORT_FROM_AGENT_BOT when lastAgentReport is present and marker is absent', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        body: normalBody,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        reportWithNoDeclaredAgent(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });

    it('does not push NO_REPORT_FROM_AGENT_BOT when lastAgentReport is absent and marker is present', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        body: silentDispatchMarkerBody,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });

    it('pushes NO_REPORT_FROM_AGENT_BOT when lastAgentReport is absent and marker is absent', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        body: normalBody,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
      );
    });
  });

  describe('routing a finished preparation without a designated agent', () => {
    const projectWithAgent = () =>
      createMockProject({
        agent: {
          name: AGENT_FIELD_NAME,
          fieldId: 'agent-field-id',
          options: [
            { id: 'opt-impl', name: 'impl', color: 'GRAY', description: '' },
          ],
        },
      });

    it('should move the issue to Awaiting Owner without touching the agent field when the report designates no agent', async () => {
      const issue = createMockIssue({ status: 'Preparation' });
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithAgent());
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: '```json\n{"nextStep": null}\n```' }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/user/repo/pull/1',
          isConflicted: false,
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'Awaiting Owner' }),
        expect.anything(),
      );
      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });
  });

  describe('closeIssueAs result JSON routing', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const projectUrl = 'https://github.com/users/user/projects/1';
    const openClosingPullRequestUrl = 'https://github.com/user/repo/pull/7';
    const invalidNotPlannedValueComment =
      'Invalid closeIssueAs value "not planned": allowed values are "completed" and "not_planned". The issue was not closed.';
    const investigationTaskTitle = 'Please research the login failure';
    const investigationTaskBody =
      'Users cannot log in since yesterday. Please research this.';

    const statusOptionsWithoutDone: Project['status']['statuses'] = [
      {
        id: 'preparation-id',
        name: 'Preparation',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'awaiting-workspace-id',
        name: 'Awaiting Workspace',
        color: 'GRAY',
        description: '',
      },
      {
        id: 'failed-preparation-id',
        name: 'Failed Preparation',
        color: 'RED',
        description: '',
      },
      {
        id: 'awaiting-quality-check-id',
        name: 'Awaiting Quality Check',
        color: 'BLUE',
        description: '',
      },
      {
        id: 'todo-by-human-id',
        name: 'Todo by human',
        color: 'GREEN',
        description: '',
      },
      {
        id: 'awaiting-owner-id',
        name: 'Awaiting Owner',
        color: 'PINK',
        description: '',
      },
    ];

    const projectWithStatusOptions = (
      statuses: Project['status']['statuses'],
    ): Project =>
      createMockProject({
        status: { name: 'Status', fieldId: 'field-1', statuses },
        dependedIssueUrlSeparatedByComma: {
          name: 'Depended Issue URL',
          fieldId: 'depended-field-id',
        },
        agent: {
          name: 'Agent',
          fieldId: 'agent-field-id',
          options: [
            {
              id: 'opt-developer',
              name: 'developer',
              color: 'GRAY',
              description: '',
            },
          ],
        },
      });

    const projectWithDoneStatus = (): Project =>
      projectWithStatusOptions([
        ...statusOptionsWithoutDone,
        { id: 'done-id', name: 'Done', color: 'PURPLE', description: '' },
      ]);

    const projectWithoutDoneStatus = (): Project =>
      projectWithStatusOptions(statusOptionsWithoutDone);

    const agentReportEndingWith = (
      resultJson: string,
      createdAt: Date = new Date(),
    ): Comment =>
      createMockComment({
        author: 'test-user',
        content: `From: :robot: chore (model)\n\nThe deliverable is finished and verified against every acceptance criterion.\n\n\`\`\`json\n${resultJson}\n\`\`\``,
        createdAt,
      });

    const fiveEarlierReportsWithoutDeclaredAgent = (): Comment[] =>
      [0, 1, 2, 3, 4].map((hourOffset) =>
        agentReportEndingWith(
          '{"nextStep": null}',
          new Date(Date.UTC(2026, 0, 2, hourOffset)),
        ),
      );

    const sixthReportCreatedAt = new Date(Date.UTC(2026, 0, 2, 5));

    const openClosingPullRequest = {
      url: openClosingPullRequestUrl,
      branchName: 'i1',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
    };

    type CloseIssueAsScenario = {
      project: Project;
      comments: Comment[];
      openPullRequests: (typeof openClosingPullRequest)[];
      issueOverrides?: Partial<Issue>;
      runOverrides?: { thresholdForDispatchLoop?: number; agents?: string[] };
    };

    const runScenario = async (
      scenario: CloseIssueAsScenario,
    ): Promise<void> => {
      mockProjectRepository.getByUrl.mockResolvedValue(scenario.project);
      mockIssueRepository.get.mockImplementation(async () =>
        createMockIssue({
          url: issueUrl,
          status: 'Preparation',
          story: 'regular / some story',
          ...scenario.issueOverrides,
        }),
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        scenario.comments,
      );
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue(
        scenario.openPullRequests,
      );
      await useCase.run({
        projectUrl,
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        ...scenario.runOverrides,
      });
    };

    const statusIdsPassedToUpdateStatus = (): unknown[] =>
      mockIssueRepository.updateStatus.mock.calls.map(
        (call: unknown[]) => call[2],
      );

    const statusIdsForScenario = async (
      scenario: CloseIssueAsScenario,
    ): Promise<unknown[]> => {
      mockIssueRepository.updateStatus.mockClear();
      await runScenario(scenario);
      return statusIdsPassedToUpdateStatus();
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([
      { criterion: 1, stateReason: 'completed' },
      { criterion: 2, stateReason: 'not_planned' },
    ])(
      'closes an open issue as $stateReason, then sets Done without a comment when no open pull request closes it (closeIssueAs criterion $criterion)',
      async ({ stateReason }) => {
        const project = projectWithDoneStatus();

        await runScenario({
          project,
          comments: [
            agentReportEndingWith(`{"closeIssueAs": "${stateReason}"}`),
          ],
          openPullRequests: [],
        });

        expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
        expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          issueUrl,
          stateReason,
        );
        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          project,
          expect.objectContaining({ url: issueUrl }),
          'done-id',
        );
        expect(statusIdsPassedToUpdateStatus()).toEqual(['done-id']);
        expect(
          mockIssueRepository.closeIssueByUrl.mock.invocationCallOrder[0],
        ).toBeLessThan(
          mockIssueRepository.updateStatus.mock.invocationCallOrder[0],
        );
        expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
      },
    );

    it('keeps workflowError routing and does not close the issue when the same block also sets a non-empty workflowError (closeIssueAs criterion 4)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [
          agentReportEndingWith(
            '{"closeIssueAs": "completed", "workflowError": "missing required configuration"}',
          ),
        ],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual([
        'failed-preparation-id',
      ]);
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Workflow error: missing required configuration',
      );
    });

    it('keeps needOwnerConfirmationOrApproval routing and does not close the issue when the same block also sets it to true (closeIssueAs criterion 5)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [
          agentReportEndingWith(
            '{"closeIssueAs": "completed", "needOwnerConfirmationOrApproval": true}',
          ),
        ],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual(['awaiting-owner-id']);
    });

    it('does not close the issue, warns naming the open pull request and routes exactly as without closeIssueAs when an open pull request closes the issue (closeIssueAs criterion 6)', async () => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      const statusIdsWithCloseIssueAs = await statusIdsForScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{"closeIssueAs": "completed"}')],
        openPullRequests: [openClosingPullRequest],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        `closeIssueAs not applied to ${issueUrl} because an open pull request closes it on merge: ${openClosingPullRequestUrl}`,
      );

      const statusIdsWithoutCloseIssueAs = await statusIdsForScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{}')],
        openPullRequests: [openClosingPullRequest],
      });

      expect(statusIdsWithCloseIssueAs).toEqual(statusIdsWithoutCloseIssueAs);
    });

    it('does not call closeIssueByUrl and sets Done when the issue is already closed (closeIssueAs criterion 7)', async () => {
      const project = projectWithDoneStatus();

      await runScenario({
        project,
        comments: [agentReportEndingWith('{"closeIssueAs": "completed"}')],
        openPullRequests: [],
        issueOverrides: {
          state: 'CLOSED',
          isClosed: true,
          stateReason: 'COMPLETED',
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ url: issueUrl }),
        'done-id',
      );
      expect(statusIdsPassedToUpdateStatus()).toEqual(['done-id']);
    });

    it('posts the invalid-value comment once, does not close the issue and sets Awaiting Workspace when closeIssueAs is "not planned" (closeIssueAs criterion 8)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{"closeIssueAs": "not planned"}')],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        invalidNotPlannedValueComment,
      );
      expect(
        mockIssueCommentRepository.createComment.mock.calls.filter(
          (call: unknown[]) => call[1] === invalidNotPlannedValueComment,
        ),
      ).toHaveLength(1);
      expect(statusIdsPassedToUpdateStatus()).toEqual([
        'awaiting-workspace-id',
      ]);
    });

    it('still applies the dispatch loop escalation to an invalid closeIssueAs value instead of posting the invalid-value comment (closeIssueAs requirement 8 ordering)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [
          ...fiveEarlierReportsWithoutDeclaredAgent(),
          agentReportEndingWith(
            '{"closeIssueAs": "not planned"}',
            sixthReportCreatedAt,
          ),
        ],
        openPullRequests: [],
        runOverrides: { thresholdForDispatchLoop: 6 },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual([
        'failed-preparation-id',
      ]);
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        invalidNotPlannedValueComment,
      );
    });

    it('treats closeIssueAs null exactly like an absent field and does not close the issue (closeIssueAs criterion 9)', async () => {
      const statusIdsWithNull = await statusIdsForScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{"closeIssueAs": null}')],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();

      const statusIdsWithoutField = await statusIdsForScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{}')],
        openPullRequests: [],
      });

      expect(statusIdsWithNull).toEqual(statusIdsWithoutField);
    });

    it('closes the issue, leaves Status unchanged and reports the missing Done option when the project has no Done status (closeIssueAs criterion 10)', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      await runScenario({
        project: projectWithoutDoneStatus(),
        comments: [agentReportEndingWith('{"closeIssueAs": "completed"}')],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        issueUrl,
        'completed',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        `Done status option 'Done' not found in project ${projectUrl}; closed ${issueUrl} without changing its Status.`,
      );
    });

    it('does not close the issue and sets Awaiting Workspace while the Depended Issue URL field holds an open issue (closeIssueAs criterion 11)', async () => {
      const dependedOpenIssueUrl = 'https://github.com/user/repo/issues/2';
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      mockIssueRepository.getIssueByUrl.mockResolvedValue(
        createMockIssue({
          url: dependedOpenIssueUrl,
          number: 2,
          status: 'Preparation',
        }),
      );

      await runScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{"closeIssueAs": "completed"}')],
        openPullRequests: [],
        issueOverrides: { dependedIssueUrls: [dependedOpenIssueUrl] },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual([
        'awaiting-workspace-id',
      ]);
    });

    it('closes the issue and sets Done instead of the dispatch loop escalation when the sixth report at thresholdForDispatchLoop 6 requests closeIssueAs completed (closeIssueAs criterion 12)', async () => {
      const project = projectWithDoneStatus();

      await runScenario({
        project,
        comments: [
          ...fiveEarlierReportsWithoutDeclaredAgent(),
          agentReportEndingWith(
            '{"closeIssueAs": "completed"}',
            sixthReportCreatedAt,
          ),
        ],
        openPullRequests: [],
        runOverrides: { thresholdForDispatchLoop: 6 },
      });

      expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        issueUrl,
        'completed',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ url: issueUrl }),
        'done-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
    });

    it('escalates the criterion 12 input without closeIssueAs to Failed Preparation at thresholdForDispatchLoop 6 (dispatch loop pin for closeIssueAs criterion 12)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [
          ...fiveEarlierReportsWithoutDeclaredAgent(),
          agentReportEndingWith('{}', sixthReportCreatedAt),
        ],
        openPullRequests: [],
        runOverrides: { thresholdForDispatchLoop: 6 },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual([
        'failed-preparation-id',
      ]);
    });

    it('routes a closed Preparation issue whose last report carries no closeIssueAs to Awaiting Owner (closed issue pin for closeIssueAs criterion 7)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{}')],
        openPullRequests: [],
        issueOverrides: {
          state: 'CLOSED',
          isClosed: true,
          stateReason: 'COMPLETED',
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual(['awaiting-owner-id']);
    });

    it("does not close the issue when the only report's self-declared posting agent does not match the issue agent field", async () => {
      const project = projectWithDoneStatus();

      await runScenario({
        project,
        comments: [agentReportEndingWith('{"closeIssueAs": "completed"}')],
        openPullRequests: [],
        issueOverrides: { agent: 'developer' },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    });

    it.each([
      {
        title: investigationTaskTitle,
        body: investigationTaskBody,
      },
      {
        title: 'ログイン障害の調査',
        body: 'ログインできない原因を明らかにしてください。',
      },
      {
        title: 'ログイン障害',
        body: '原因を報告してください。',
      },
    ])(
      'closes the issue as completed, sets Done and posts no comment when the title/body contains investigation-type words (closeIssueAs criterion 13)',
      async ({ title, body }) => {
        const project = projectWithDoneStatus();

        await runScenario({
          project,
          comments: [agentReportEndingWith('{"closeIssueAs": "completed"}')],
          openPullRequests: [],
          issueOverrides: { title, body },
        });

        expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
        expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          issueUrl,
          'completed',
        );
        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          project,
          expect.objectContaining({ url: issueUrl }),
          'done-id',
        );
        expect(statusIdsPassedToUpdateStatus()).toEqual(['done-id']);
        expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
      },
    );

    it('routes to Awaiting Owner and posts no comment when needOwnerConfirmationOrApproval is true alongside investigation-type title/body (closeIssueAs criterion 14)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [
          agentReportEndingWith(
            '{"closeIssueAs": "completed", "needOwnerConfirmationOrApproval": true}',
          ),
        ],
        openPullRequests: [],
        issueOverrides: {
          title: investigationTaskTitle,
          body: investigationTaskBody,
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual(['awaiting-owner-id']);
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('routes to Awaiting Owner and posts no comment when a triager-authored report (not matching the issue agent field) already set needOwnerConfirmationOrApproval alongside investigation-type title/body (closeIssueAs criterion 19)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [
          createMockComment({
            author: 'test-user',
            content:
              'From: :robot: triager (model)\n\nThe deliverable is finished and verified against every acceptance criterion.\n\n```json\n{"closeIssueAs": "completed", "needOwnerConfirmationOrApproval": true}\n```',
            createdAt: new Date(),
          }),
        ],
        openPullRequests: [],
        issueOverrides: {
          agent: 'developer',
          title: investigationTaskTitle,
          body: investigationTaskBody,
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual(['awaiting-owner-id']);
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('closes the issue and sets Done when the body has a calendar edit-template link and report-type wording (closeIssueAs criterion 15)', async () => {
      const project = projectWithDoneStatus();

      await runScenario({
        project,
        comments: [agentReportEndingWith('{"closeIssueAs": "completed"}')],
        openPullRequests: [],
        issueOverrides: {
          title: 'Weekly report',
          body: 'Produce the performance evaluation report. [edit this template](https://calendar.google.com/calendar/event?eid=abc123)',
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        issueUrl,
        'completed',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ url: issueUrl }),
        'done-id',
      );
      expect(statusIdsPassedToUpdateStatus()).toEqual(['done-id']);
      expect(
        mockIssueRepository.closeIssueByUrl.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mockIssueRepository.updateStatus.mock.invocationCallOrder[0],
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('keeps workflowError routing and does not close the issue when closeIssueAs is combined with workflowError on investigation-type title/body (closeIssueAs criterion 17)', async () => {
      await runScenario({
        project: projectWithDoneStatus(),
        comments: [
          agentReportEndingWith(
            '{"closeIssueAs": "completed", "workflowError": "missing required configuration"}',
          ),
        ],
        openPullRequests: [],
        issueOverrides: {
          title: investigationTaskTitle,
          body: investigationTaskBody,
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual([
        'failed-preparation-id',
      ]);
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        'Workflow error: missing required configuration',
      );
    });

    it('has no effect on routing when closeIssueAs was not requested even though the title/body contains investigation-type words (closeIssueAs criterion 18)', async () => {
      const statusIdsWithInvestigationTitleAndBody = await statusIdsForScenario(
        {
          project: projectWithDoneStatus(),
          comments: [agentReportEndingWith('{}')],
          openPullRequests: [],
          issueOverrides: {
            title: investigationTaskTitle,
            body: investigationTaskBody,
          },
        },
      );

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();

      const statusIdsWithDefaultTitleAndBody = await statusIdsForScenario({
        project: projectWithDoneStatus(),
        comments: [agentReportEndingWith('{}')],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsWithInvestigationTitleAndBody).toEqual(
        statusIdsWithDefaultTitleAndBody,
      );
    });
  });

  describe('sessionEndedWithoutCompletingTurn (issue 3325)', () => {
    describe('interrupted end comment is counted once per launch', () => {
      const launchStartedAt = new Date(Date.now() - 10 * 60 * 1000);
      const interruptedAt = (createdAt: Date): Comment =>
        createMockComment({
          author: 'test-user',
          content: SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
          createdAt,
        });
      const runInterruptedLaunch = (comments: Comment[]): Promise<void> => {
        mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
        mockIssueRepository.get.mockResolvedValue(
          createMockIssue({
            url: 'https://github.com/user/repo/issues/1',
            status: 'Preparation',
            story: 'regular / some story',
            agent: 'general',
          }),
        );
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
          comments,
        );
        mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);
        return useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl: 'https://github.com/user/repo/issues/1',
          thresholdForAutoReject: 3,
          thresholdForDispatchLoop: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
          sessionEndedWithoutCompletingTurn: true,
          sessionTerminatedBySignal: true,
          dispatchStartedAt: launchStartedAt,
        });
      };

      it('posts the interrupted end of a new launch even when an identical one from an earlier launch is within 2 hours', async () => {
        await runInterruptedLaunch([
          interruptedAt(new Date(launchStartedAt.getTime() - 30 * 60 * 1000)),
        ]);

        expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
          expect.anything(),
          SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
        );
      });

      it('does not post a second interrupted end for the same launch', async () => {
        await runInterruptedLaunch([
          interruptedAt(new Date(launchStartedAt.getTime() + 60 * 1000)),
        ]);

        expect(
          mockIssueCommentRepository.createComment,
        ).not.toHaveBeenCalledWith(
          expect.anything(),
          SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
        );
      });
    });

    it('posts the session-interrupted comment instead of escalating to Failed Preparation when the current dispatch was interrupted before completing its turn (criterion 6, 7)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: true,
        sessionTerminatedBySignal: true,
      });

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE),
      );
    });

    it('returns a signal-terminated session to Awaiting Workspace and writes no counted rejection when the session had no completion comment', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
        agent: 'general',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: true,
        sessionTerminatedBySignal: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE),
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });

    it('counts a session without a completed turn and without signal termination as a no-report dispatch', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: true,
        sessionTerminatedBySignal: false,
      });

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      expect(mockIssueRepository.update).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE),
      );
    });

    it('counts a signal-terminated session as a failure and moves to Failed Preparation when earlier missing reports already reached the threshold (issue 39440 spec)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
          createdAt: new Date(Date.now() - 90 * 60 * 1000),
        }),
        createMockComment({
          content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
          createdAt: new Date(Date.now() - 30 * 60 * 1000),
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: true,
        sessionTerminatedBySignal: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Auto Status Check: REJECTED'),
      );
    });

    it('moves a signal-terminated session to Failed Preparation when its dispatch reaches the dispatch-loop ceiling, instead of returning it to Awaiting Workspace', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 1,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: true,
        sessionTerminatedBySignal: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Failed Preparation' }),
        'failed-preparation-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'awaiting-workspace-id',
      );
    });

    it('does not return an interrupted session whose report asks the owner for a decision to Awaiting Workspace', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
        agent: 'general',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: general (model)\n種別: 判断依頼\n\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date(Date.now() + 60 * 1000),
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: true,
        sessionTerminatedBySignal: true,
        dispatchStartedAt: new Date(Date.now() - 60 * 60 * 1000),
      });

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'awaiting-workspace-id',
      );
    });

    it('returns an interrupted session whose last progress report named no next-step agent to Awaiting Workspace', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
        agent: 'general',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: general (model)\n種別: 進捗報告\n\n```json\n{}\n```',
          createdAt: new Date(Date.now() + 60 * 1000),
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: true,
        sessionTerminatedBySignal: true,
        dispatchStartedAt: new Date(Date.now() - 60 * 60 * 1000),
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('SESSION_INTERRUPTED_BEFORE_COMPLETION'),
      );
    });

    it('still escalates to Failed Preparation at the dispatch loop threshold when sessionEndedWithoutCompletingTurn is explicitly false (criterion 8, pinning)', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
        story: 'regular / some story',
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
        createMockComment({
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
        }),
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        sessionEndedWithoutCompletingTurn: false,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'failed-preparation-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'This no-next-step-agent task has been dispatched',
        ),
      );
    });
  });

  describe('owner decision or invalid dependency under a reactivation trigger', () => {
    const ISSUE_URL = 'https://github.com/user/repo/issues/1';
    const OWNER_DECISION_REPORT =
      'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```';
    const NO_DECISION_REPORT =
      'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": false}\n```';
    const INVALID_URL = 'https://github.com/user/repo/issues/new?projects=1';
    const VALID_URL = 'https://github.com/user/repo/issues/2';
    const DISPATCH_STARTED_AT = new Date('2026-12-07T01:00:00Z');

    const runUseCase = async (): Promise<void> => {
      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: ISSUE_URL,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: DISPATCH_STARTED_AT,
      });
    };

    const agentComment = (content: string, createdAtIso: string): Comment =>
      createMockComment({ content, createdAt: new Date(createdAtIso) });

    const triggerCommentBodies = (): string[] =>
      mockIssueCommentRepository.createComment.mock.calls
        .flatMap((call: unknown[]) =>
          typeof call[1] === 'string' ? [call[1]] : [],
        )
        .filter((body: string) =>
          body.startsWith('Reactivation trigger fields have been set:'),
        );

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-07T03:00:00Z'));
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      jest.spyOn(console, 'log').mockImplementation();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const expectMovedTo = (statusName: string, optionId: string): void => {
      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: statusName }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: statusName }),
        optionId,
      );
    };

    const expectNeverMovedToAwaitingOwner = (): void => {
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'awaiting-owner-id',
      );
    };

    it('moves to Awaiting Workspace and keeps the trigger fields when a Next Action Date is pending and the owner confirmation request is unanswered', async () => {
      const nextActionDate = new Date('2026-12-09T00:00:00Z');
      const issue = createMockIssue({
        agent: 'developer',
        nextActionDate,
        nextActionHour: 9,
      });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(OWNER_DECISION_REPORT, '2026-12-07T02:23:08Z'),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expectNeverMovedToAwaitingOwner();
      expect(issue.nextActionDate).toBe(nextActionDate);
      expect(issue.nextActionHour).toBe(9);
      const bodies = triggerCommentBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain('- Next Action Date: 2026-12-09');
      expect(bodies[0]).toContain('- Next Action Hour: 9');
      expect(bodies[0]).toContain(
        OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
      );
      expect(bodies[0]).not.toContain('Moved to Awaiting Owner');
    });

    it('moves to Awaiting Workspace when only a Next Action Hour is pending and the last report since dispatch asks for the owner even though a later comment exists', async () => {
      const issue = createMockIssue({ agent: 'developer', nextActionHour: 9 });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(OWNER_DECISION_REPORT, '2026-12-07T02:00:00Z'),
        agentComment('Auto Status Check: APPROVED', '2026-12-07T02:10:00Z'),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expectNeverMovedToAwaitingOwner();
      expect(triggerCommentBodies()[0]).toContain(
        OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
      );
    });

    it('moves to Awaiting Workspace and posts the trigger comment when valid Depended Issue URLs are set and the owner confirmation request is unanswered', async () => {
      const issue = createMockIssue({
        agent: 'developer',
        dependedIssueUrls: [VALID_URL],
      });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(OWNER_DECISION_REPORT, '2026-12-07T02:23:08Z'),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expectNeverMovedToAwaitingOwner();
      expect(issue.dependedIssueUrls).toEqual([VALID_URL]);
      const bodies = triggerCommentBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain(`- Depended Issue URL: ${VALID_URL}`);
      expect(bodies[0]).toContain(
        OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
      );
    });

    it('moves to Awaiting Workspace and names the invalid Depended Issue URL in the trigger comment', async () => {
      const issue = createMockIssue({
        agent: 'developer',
        dependedIssueUrls: [VALID_URL, INVALID_URL],
      });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(NO_DECISION_REPORT, '2026-12-07T02:23:08Z'),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expectNeverMovedToAwaitingOwner();
      expect(issue.dependedIssueUrls).toEqual([VALID_URL, INVALID_URL]);
      const bodies = triggerCommentBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain(
        `${INVALID_DEPENDED_ISSUE_URL_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE_HEAD} ${INVALID_URL}`,
      );
      expect(bodies[0]).not.toContain(
        OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
      );
      expect(bodies[0]).not.toContain('Moved to Awaiting Owner');
    });

    it('adds both lines when the dependency URL is invalid and an owner decision is pending', async () => {
      const issue = createMockIssue({
        agent: 'developer',
        dependedIssueUrls: [INVALID_URL],
      });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(OWNER_DECISION_REPORT, '2026-12-07T02:23:08Z'),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expectNeverMovedToAwaitingOwner();
      const bodies = triggerCommentBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain(
        `${INVALID_DEPENDED_ISSUE_URL_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE_HEAD} ${INVALID_URL}`,
      );
      expect(bodies[0]).toContain(
        OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
      );
    });

    it.each([
      ['workflowError reported', '{"workflowError": "boom"}'],
      [
        'needOwnerConfirmationOrApproval true',
        '{"needOwnerConfirmationOrApproval": true}',
      ],
    ])(
      'moves to Awaiting Workspace for a pending trigger when the result JSON has %s',
      async (_name, json) => {
        const issue = createMockIssue({
          agent: 'developer',
          nextActionDate: new Date('2026-12-09T00:00:00Z'),
        });
        mockIssueRepository.get.mockResolvedValue(issue);
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
          agentComment(
            `From: :robot: developer (model)\n\`\`\`json\n${json}\n\`\`\``,
            '2026-12-07T02:23:08Z',
          ),
        ]);

        await runUseCase();

        expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
        expectNeverMovedToAwaitingOwner();
      },
    );

    it.each([
      [
        'an unreached Next Action Hour',
        { nextActionHour: 23 },
        'Awaiting Workspace',
      ],
      [
        'an expired Next Action Date',
        { nextActionDate: new Date('2026-12-06T00:00:00Z') },
        'Awaiting Owner',
      ],
    ])(
      'routes an owner confirmation report for %s (trigger %j) to %s',
      async (_name, trigger, expectedStatus) => {
        const issue = createMockIssue({ agent: 'developer', ...trigger });
        mockIssueRepository.get.mockResolvedValue(issue);
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
          agentComment(OWNER_DECISION_REPORT, '2026-12-07T02:23:08Z'),
        ]);

        await runUseCase();

        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          mockProject,
          expect.objectContaining({ status: expectedStatus }),
          expectedStatus === 'Awaiting Owner'
            ? 'awaiting-owner-id'
            : 'awaiting-workspace-id',
        );
      },
    );

    it('keeps Awaiting Workspace and the trigger comment without the owner line when a Next Action Date is pending and no owner decision is pending', async () => {
      const issue = createMockIssue({
        agent: 'developer',
        nextActionDate: new Date('2026-12-09T00:00:00Z'),
      });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(NO_DECISION_REPORT, '2026-12-07T02:23:08Z'),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'awaiting-owner-id',
      );
      const bodies = triggerCommentBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).not.toContain(
        OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
      );
    });

    it('ignores an owner decision request from before the dispatch that the owner already answered', async () => {
      const issue = createMockIssue({
        agent: 'developer',
        nextActionDate: new Date('2026-12-09T00:00:00Z'),
      });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(OWNER_DECISION_REPORT, '2026-12-06T02:00:00Z'),
        createMockComment({
          author: 'test-user',
          content: 'Approved, go ahead.',
          createdAt: new Date('2026-12-06T03:00:00Z'),
        }),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expect(triggerCommentBodies()[0]).not.toContain(
        OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
      );
    });

    it('keeps Awaiting Workspace with no comment when valid Depended Issue URLs are set and no owner decision is pending', async () => {
      const issue = createMockIssue({
        agent: 'developer',
        dependedIssueUrls: [VALID_URL],
      });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        agentComment(NO_DECISION_REPORT, '2026-12-07T02:23:08Z'),
      ]);

      await runUseCase();

      expectMovedTo('Awaiting Workspace', 'awaiting-workspace-id');
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'awaiting-owner-id',
      );
      expect(triggerCommentBodies()).toHaveLength(0);
    });
  });

  describe('param-driven branches under a pending reactivation trigger', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const VALID_URL = 'https://github.com/user/repo/issues/2';
    const OWNER_CONFIRMATION_REPORT =
      'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```';

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-07T03:00:00Z'));
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({ content: OWNER_CONFIRMATION_REPORT }),
      ]);
      jest.spyOn(console, 'log').mockImplementation();
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    const branches: [string, Record<string, boolean>, string][] = [
      ['deferPreparation', { deferPreparation: true }, 'Awaiting Owner'],
      ['rateLimitRejected', { rateLimitRejected: true }, 'Awaiting Owner'],
      [
        'promptTooLongOnResume',
        { promptTooLongOnResume: true },
        'Awaiting Owner',
      ],
      [
        'moveToFailedPreparation',
        { moveToFailedPreparation: true },
        'Failed Preparation',
      ],
    ];
    const triggers: [string, Record<string, unknown>, boolean][] = [
      ['a Depended Issue URL', { dependedIssueUrls: [VALID_URL] }, true],
      [
        'a future Next Action Date',
        { nextActionDate: new Date('2026-12-09T00:00:00Z') },
        true,
      ],
      ['an unreached Next Action Hour', { nextActionHour: 23 }, true],
      [
        'an expired Next Action Date',
        { nextActionDate: new Date('2026-12-06T00:00:00Z') },
        false,
      ],
    ];

    describe.each(branches)('%s', (_branchName, flag, todayStatus) => {
      it.each(triggers)(
        'with %s the status is Awaiting Workspace only while the trigger is pending',
        async (_triggerName, trigger, isPending) => {
          const issue = createMockIssue({
            url: issueUrl,
            status: 'Preparation',
            ...trigger,
          });
          mockIssueRepository.get.mockResolvedValue(issue);

          await useCase.run({
            projectUrl: 'https://github.com/users/user/projects/1',
            issueUrl,
            thresholdForAutoReject: 3,
            workflowBlockerResolvedWebhookUrl: null,
            allowedIssueAuthors: ['test-user'],
            ...flag,
          });

          const expectedStatus = isPending
            ? 'Awaiting Workspace'
            : flag.moveToFailedPreparation === true
              ? 'Failed Preparation'
              : todayStatus;
          const expectedOptionId = {
            'Awaiting Workspace': 'awaiting-workspace-id',
            'Awaiting Owner': 'awaiting-owner-id',
            'Failed Preparation': 'failed-preparation-id',
          }[expectedStatus];
          expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
          expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
            mockProject,
            expect.objectContaining({ status: expectedStatus }),
            expectedOptionId,
          );
          if (isPending) {
            expect(
              mockIssueRepository.updateNextActionDate,
            ).not.toHaveBeenCalled();
          }
        },
      );
    });

    it('treats a Depended Issue URL found only in the story object map as a pending trigger', async () => {
      const issue = createMockIssue({ url: issueUrl, status: 'Preparation' });
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        new Map([
          [
            'story',
            {
              issues: [{ url: issueUrl, dependedIssueUrls: [VALID_URL] }],
            },
          ],
        ]),
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        rateLimitRejected: true,
      });

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });
  });
  describe('dispatch whose worker was never admitted', () => {
    const oneEarlierCountedNoReportDispatch = [
      createMockComment({
        content:
          'Auto Status Check: NO_REPORT_AGAIN 1/3\n\nNo completion comment was posted. Dispatch 1 of 3 before escalation.',
        createdAt: new Date(Date.now() - 90 * 60 * 1000),
      }),
      createMockComment({
        content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
        createdAt: new Date(Date.now() - 30 * 60 * 1000),
      }),
    ];

    it.each<[string, boolean | undefined]>([
      ['absent', undefined],
      ['false', false],
    ])(
      'still counts a missing report toward Failed Preparation when noWorkerAdmitted is %s',
      async (_label, noWorkerAdmitted) => {
        const issue = createMockIssue({
          url: 'https://github.com/user/repo/issues/1',
          status: 'Preparation',
        });
        mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
        mockIssueRepository.get.mockResolvedValue(issue);
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
          oneEarlierCountedNoReportDispatch,
        );

        await useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl: 'https://github.com/user/repo/issues/1',
          thresholdForAutoReject: 2,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
          noWorkerAdmitted,
        });

        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          mockProject,
          expect.objectContaining({ status: 'Failed Preparation' }),
          'failed-preparation-id',
        );
        expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
          expect.objectContaining({
            url: 'https://github.com/user/repo/issues/1',
          }),
          expect.stringContaining('Moved to Failed Preparation'),
        );
      },
    );

    it.each([2, 3])(
      'never escalates a refused start to Failed Preparation at threshold %s',
      async (thresholdForAutoReject) => {
        const issue = createMockIssue({
          url: 'https://github.com/user/repo/issues/1',
          status: 'Preparation',
        });
        const refusedStartHistory = Array.from({ length: 5 }, (_, index) =>
          createMockComment({
            content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
            createdAt: new Date(Date.now() - (index + 1) * 60 * 1000),
          }),
        );
        mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
        mockIssueRepository.get.mockResolvedValue(issue);
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
          refusedStartHistory,
        );

        await useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl: 'https://github.com/user/repo/issues/1',
          thresholdForAutoReject,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
          noWorkerAdmitted: true,
        });

        expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
          mockProject,
          expect.anything(),
          'failed-preparation-id',
        );
        expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
      },
    );

    it('logs that the dispatch returned to Awaiting Workspace because no worker was admitted', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        noWorkerAdmitted: true,
      });

      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'no worker was admitted; returned to Awaiting Workspace without counting a missing report: https://github.com/user/repo/issues/1',
        ),
      );
      logSpy.mockRestore();
    });

    it('returns the issue to Awaiting Workspace without counting or commenting when noWorkerAdmitted is true', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        oneEarlierCountedNoReportDispatch,
      );

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl: 'https://github.com/user/repo/issues/1',
        thresholdForAutoReject: 2,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        noWorkerAdmitted: true,
      });

      expect(mockIssueRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://github.com/user/repo/issues/1',
          status: 'Awaiting Workspace',
        }),
        mockProject,
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });
  });

  describe('owner-decision holds after the reactivation trigger is no longer pending', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const ownerConfirmationReport =
      'From: :robot: chore (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```';
    const triggerBody = `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n${OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE}`;

    const runHeldCase = async (
      flags: Record<string, boolean> = {},
    ): Promise<void> => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'chore',
        nextActionDate: new Date('2020-01-01T00:00:00Z'),
        nextActionHour: null,
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content: ownerConfirmationReport,
          createdAt: new Date('2020-01-01T00:00:00Z'),
        }),
        createMockComment({
          author: 'test-user',
          content: triggerBody,
          createdAt: new Date('2020-01-01T01:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2020-01-02T00:00:00Z'),
        ...flags,
      });
    };

    it('returns a no-report dispatch to Awaiting Workspace and posts its rejection comment', async () => {
      await runHeldCase();

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'awaiting-owner-id',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ url: issueUrl }),
        expect.stringContaining('NO_REPORT_FROM_AGENT_BOT'),
      );
    });

    it.each([
      ['transient failure', { deferPreparation: true }],
      ['rate limit rejection', { rateLimitRejected: true }],
      ['prompt too long on resume', { promptTooLongOnResume: true }],
    ])(
      'returns a held issue to Awaiting Workspace for %s',
      async (_name, flags) => {
        await runHeldCase(flags);

        expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
          mockProject,
          expect.anything(),
          'awaiting-owner-id',
        );
        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          mockProject,
          expect.objectContaining({ status: 'Awaiting Workspace' }),
          'awaiting-workspace-id',
        );
      },
    );

    it.each([
      ['no-report', {}],
      ['transient failure', { deferPreparation: true }],
      ['rate limit rejection', { rateLimitRejected: true }],
      ['prompt too long on resume', { promptTooLongOnResume: true }],
    ])(
      'keeps an unanswered owner confirmation request in Awaiting Owner without an owner-decision line for %s',
      async (_name, flags) => {
        const issue = createMockIssue({
          url: issueUrl,
          status: 'Preparation',
          agent: 'chore',
          nextActionDate: new Date('2020-01-01T00:00:00Z'),
          nextActionHour: null,
        });
        mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
        mockIssueRepository.get.mockResolvedValue(issue);
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
          createMockComment({
            author: 'test-user',
            content: ownerConfirmationReport,
            createdAt: new Date('2020-01-01T00:00:00Z'),
          }),
        ]);

        await useCase.run({
          projectUrl: 'https://github.com/users/user/projects/1',
          issueUrl,
          thresholdForAutoReject: 3,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: ['test-user'],
          dispatchStartedAt: new Date('2020-01-02T00:00:00Z'),
          ...flags,
        });

        expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
          mockProject,
          expect.objectContaining({ status: 'Awaiting Owner' }),
          'awaiting-owner-id',
        );
      },
    );

    it('recognises the Moved owner-decision line in the held trigger setup', async () => {
      const issue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
        agent: 'chore',
        nextActionDate: new Date('2020-01-01T00:00:00Z'),
        nextActionHour: null,
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.get.mockResolvedValue(issue);
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        createMockComment({
          author: 'test-user',
          content: ownerConfirmationReport,
          createdAt: new Date('2020-01-01T00:00:00Z'),
        }),
        createMockComment({
          author: 'test-user',
          content: `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n${OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE}`,
          createdAt: new Date('2020-01-01T01:00:00Z'),
        }),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/users/user/projects/1',
        issueUrl,
        thresholdForAutoReject: 3,
        workflowBlockerResolvedWebhookUrl: null,
        allowedIssueAuthors: ['test-user'],
        dispatchStartedAt: new Date('2020-01-02T00:00:00Z'),
      });

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        expect.anything(),
        'awaiting-owner-id',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ status: 'Awaiting Workspace' }),
        'awaiting-workspace-id',
      );
    });
  });
});
