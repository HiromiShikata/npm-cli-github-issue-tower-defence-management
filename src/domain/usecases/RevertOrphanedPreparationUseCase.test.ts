import { RevertOrphanedPreparationUseCase } from './RevertOrphanedPreparationUseCase';
import { SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE } from './autoStatusCheckComments';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { Comment } from '../entities/Comment';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';
import { GitHubRateLimitError } from '../../adapter/repositories/issue/githubRateLimitRetry';
import {
  OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
  OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;

const createMockIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'user/repo',
  number: 1,
  title: 'Test Issue',
  state: 'OPEN',
  status: 'Backlog',
  story: 'Default Story',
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
  body: '',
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

const createMockProject = (): Project => ({
  id: 'project-1',
  url: 'https://github.com/orgs/user/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: [
      { id: '1', name: 'Awaiting Workspace', color: 'GRAY', description: '' },
      { id: '2', name: 'Preparation', color: 'YELLOW', description: '' },
      { id: '3', name: 'Done', color: 'GREEN', description: '' },
      {
        id: '4',
        name: 'Awaiting Owner',
        color: 'GREEN',
        description: '',
      },
      {
        id: '5',
        name: 'Failed Preparation',
        color: 'RED',
        description: '',
      },
      {
        id: '6',
        name: 'Todo by human',
        color: 'GREEN',
        description: '',
      },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story-field-id',
    databaseId: 1,
    stories: [
      {
        id: 'story-1',
        name: 'Default Story',
        color: 'GRAY',
        description: '',
      },
    ],
    workflowManagementStory: {
      id: 'wf-1',
      name: 'Workflow Management',
    },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});

const buildGitHubCommentFetchHttpError = (statusCode: number): Error => {
  const error = Object.assign(
    new Error(
      `Failed to fetch comments from GitHub REST API: ${statusCode} Some Status`,
    ),
    { statusCode },
  );
  error.name = 'GitHubCommentFetchHttpError';
  return error;
};

const createPassingPr = () => ({
  url: 'https://github.com/user/repo/pull/5',
  branchName: 'i1',
  createdAt: new Date('2024-01-01T00:00:00Z'),
  isDraft: false,
  isConflicted: false,
  mergeable: null,
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isResolvedAllReviewComments: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
  reviewDecision: null,
  ciStatusAvailability: 'AVAILABLE' as const,
});

describe('RevertOrphanedPreparationUseCase', () => {
  let useCase: RevertOrphanedPreparationUseCase;
  let mockProjectRepository: Mocked<
    Pick<
      ProjectRepository,
      | 'findProjectIdByUrl'
      | 'getProject'
      | 'createField'
      | 'getByUrl'
      | 'updateAgentList'
    >
  >;
  let mockIssueRepository: Mocked<
    Pick<
      IssueRepository,
      | 'getAllIssues'
      | 'updateStatus'
      | 'findRelatedOpenPRs'
      | 'getOpenPullRequest'
      | 'get'
      | 'setIssueAgentField'
      | 'searchIssue'
      | 'createNewIssue'
      | 'createCommentByUrl'
      | 'getIssueOrPullRequestComments'
      | 'addIssueToProject'
      | 'updateStoryByProjectItemId'
      | 'getLatestReopenedEventAt'
      | 'closeIssueByUrl'
    >
  >;
  let mockIssueCommentRepository: Mocked<
    Pick<IssueCommentRepository, 'getCommentsFromIssue' | 'createComment'>
  >;
  let mockLocalCommandRunner: Mocked<LocalCommandRunner>;
  let mockProject: Project;

  beforeEach(() => {
    jest.resetAllMocks();
    mockProject = createMockProject();
    mockProjectRepository = {
      findProjectIdByUrl: jest.fn().mockResolvedValue('project-1'),
      getProject: jest.fn().mockResolvedValue(mockProject),
      createField: jest.fn().mockResolvedValue(undefined),
      getByUrl: jest.fn().mockResolvedValue(mockProject),
      updateAgentList: jest.fn().mockResolvedValue([]),
    };
    mockIssueRepository = {
      getAllIssues: jest.fn().mockResolvedValue({
        project: mockProject,
        issues: [],
        cacheUsed: false,
      }),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      findRelatedOpenPRs: jest.fn().mockResolvedValue([]),
      getOpenPullRequest: jest.fn().mockResolvedValue(null),
      get: jest
        .fn()
        .mockImplementation(async (issueUrl: string) =>
          createMockIssue({ url: issueUrl, status: 'Preparation' }),
        ),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      searchIssue: jest.fn().mockResolvedValue([]),
      createNewIssue: jest.fn().mockResolvedValue(42),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      addIssueToProject: jest.fn().mockResolvedValue(''),
      updateStoryByProjectItemId: jest.fn().mockResolvedValue(undefined),
      getLatestReopenedEventAt: jest.fn().mockResolvedValue(null),
      closeIssueByUrl: jest.fn().mockResolvedValue(undefined),
    };
    mockIssueCommentRepository = {
      getCommentsFromIssue: jest.fn().mockResolvedValue([]),
      createComment: jest.fn().mockResolvedValue(undefined),
    };
    mockLocalCommandRunner = {
      runCommand: jest
        .fn()
        .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
      spawnInteractive: jest.fn(),
    };
    useCase = new RevertOrphanedPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockIssueCommentRepository,
      mockLocalCommandRunner,
    );
  });

  it('uses one local process listing for 100 listed Preparation workers', async () => {
    const issues = Array.from({ length: 100 }, (_, index) =>
      createMockIssue({
        url: `https://github.com/example-org/example-repo/issues/${index + 1}`,
        org: 'example-org',
        repo: 'example-repo',
        number: index + 1,
        status: 'Preparation',
      }),
    );
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues,
      cacheUsed: false,
    });
    const processTable = issues
      .map((issue) => `claude-agent ${issue.url}`)
      .join('\n');
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) => ({
        stdout: program === 'ps' ? processTable : '',
        stderr: '',
        exitCode: 0,
      }),
    );

    await useCase.run({
      projectUrl: 'https://github.com/example-org/example-repo',
      preparationProcessCheckCommand: 'pgrep -fa "[c]laude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'ps',
      ['-ww', '-eo', 'args='],
    ]);
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('uses one local and one remote process listing for 100 shape D workers', async () => {
    const issues = Array.from({ length: 100 }, (_, index) =>
      createMockIssue({
        url: `https://github.com/example-org/example-repo/issues/${index + 1}`,
        org: 'example-org',
        repo: 'example-repo',
        number: index + 1,
        status: 'Preparation',
      }),
    );
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues,
      cacheUsed: false,
    });
    const processTable = issues
      .map((issue) => `Take ownership of ${issue.url}`)
      .join('\n');
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) => ({
        stdout: program === 'ssh' ? processTable : '',
        stderr: '',
        exitCode: 0,
      }),
    );
    const template = String.raw`u="{URL}"; pgrep -fa "Take ownership of $u" || ssh -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -p 9922 worker@worker-host.example "pgrep -fa \"[T]ake ownership of $u([^0-9]|\\$)\""`;

    await useCase.run({
      projectUrl: 'https://github.com/example-org/example-repo',
      preparationProcessCheckCommand: template,
      thresholdForAutoReject: 3,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'ps',
      ['-ww', '-eo', 'args='],
    ]);
    expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=30',
        '-o',
        'ServerAliveInterval=5',
        '-o',
        'ServerAliveCountMax=2',
        '-p',
        '9922',
        'worker@worker-host.example',
        'ps -ww -eo args=',
      ],
    ]);
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('rechecks an unlisted worker with the configured command before reverting it', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/example-org/example-repo/issues/101',
      org: 'example-org',
      repo: 'example-repo',
      number: 101,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [issue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) => ({
        stdout: '',
        stderr: '',
        exitCode: program === 'ps' ? 0 : 1,
      }),
    );

    await useCase.run({
      projectUrl: 'https://github.com/example-org/example-repo',
      preparationProcessCheckCommand: 'pgrep -fa "[c]laude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(
      mockLocalCommandRunner.runCommand.mock.calls.map(([program]) => program),
    ).toEqual(['ps', 'sh', 'ps']);
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
  });

  it('does not revert a worker found by the recheck after it was absent from the listing', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/example-org/example-repo/issues/102',
      org: 'example-org',
      repo: 'example-repo',
      number: 102,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [issue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) => ({
        stdout: program === 'sh' ? '' : '',
        stderr: '',
        exitCode: program === 'sh' ? 0 : 0,
      }),
    );

    await useCase.run({
      projectUrl: 'https://github.com/example-org/example-repo',
      preparationProcessCheckCommand: 'pgrep -fa "[c]laude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(
      mockLocalCommandRunner.runCommand.mock.calls.map(([program]) => program),
    ).toEqual(['ps', 'sh']);
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('runs an unrecognized custom command once per Preparation issue', async () => {
    const issues = [
      createMockIssue({
        url: 'https://github.com/example-org/example-repo/issues/103',
        org: 'example-org',
        repo: 'example-repo',
        number: 103,
        status: 'Preparation',
      }),
      createMockIssue({
        url: 'https://github.com/example-org/example-repo/issues/104',
        org: 'example-org',
        repo: 'example-repo',
        number: 104,
        status: 'Preparation',
      }),
    ];
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues,
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) => ({
        stdout: '',
        stderr: '',
        exitCode: program === 'sh' ? 1 : 0,
      }),
    );

    await useCase.run({
      projectUrl: 'https://github.com/example-org/example-repo',
      preparationProcessCheckCommand: 'custom-check --url {URL}',
      thresholdForAutoReject: 3,
    });

    expect(
      mockLocalCommandRunner.runCommand.mock.calls.filter(
        ([program]) => program === 'sh',
      ),
    ).toHaveLength(2);
  });

  it('should revert stuck-Preparation issue to Awaiting Workspace when check command exits non-zero and no agent report present', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(mockProject);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toBe(stuckIssue);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][0]).toBe('sh');
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][0]).toBe('ps');
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toEqual([
      '-c',
      'pgrep -fa "claude-agent.*$1"',
      '--',
      'https://github.com/user/repo/issues/10',
    ]);
  });

  it('should advance orphaned issue to Awaiting Owner when agent report and passing PR are present', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      createPassingPr(),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
  });

  it('should exclude a PR-type Preparation item from the orphaned-preparation sweep entirely after the fix, while a sibling task issue in the same status is still evaluated via findRelatedOpenPRs', async () => {
    const stuckPrIssue = createMockIssue({
      url: 'https://github.com/user/repo/pull/10',
      status: 'Preparation',
      isPr: true,
    });
    const stuckTaskIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/11',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckPrIssue, stuckTaskIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.getOpenPullRequest.mockResolvedValue(createPassingPr());
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      createPassingPr(),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.getOpenPullRequest).not.toHaveBeenCalled();
    expect(
      mockIssueRepository.updateStatus.mock.calls.some(
        (call) => call[1].url === stuckPrIssue.url,
      ),
    ).toBe(false);
    expect(
      mockLocalCommandRunner.runCommand.mock.calls.some(
        (call) => call[1][3] === stuckPrIssue.url,
      ),
    ).toBe(false);
    expect(
      mockIssueRepository.updateStatus.mock.calls.some(
        (call) => call[1].url === stuckTaskIssue.url,
      ),
    ).toBe(true);
  });

  it('should revert orphaned issue to Awaiting Workspace when agent report present but PR CI is failing', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        ...createPassingPr(),
        isPassedAllCiJob: false,
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('should revert orphaned issue to Awaiting Workspace when agent report present but PR is conflicted', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        ...createPassingPr(),
        isConflicted: true,
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('should revert orphaned issue to Awaiting Workspace when agent report present but PR has unresolved review comments', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      {
        ...createPassingPr(),
        isResolvedAllReviewComments: false,
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('should revert orphaned issue to Awaiting Workspace when agent report present but no PR found', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('should keep rejecting an orphaned issue whose own status comments follow a report that declares nothing', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'agent-bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        author: 'agent-bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['agent-bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toContain(
      'Auto Status Check: REJECTED',
    );
  });

  it('should advance orphaned issue with non-developer agent field to Awaiting Workspace when no linked PRs exist and no trusted agent report requests owner confirmation', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: [],
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('sets Awaiting Owner status without posting a comment when last trusted agent report has needOwnerConfirmationOrApproval true', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: [],
      agent: 'liaison',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'agent-bot',
        content:
          'From: :robot: liaison (model)\n\n```json\n{ "needOwnerConfirmationOrApproval": true }\n```\n',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['agent-bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('keeps routing a non-developer agent issue to Awaiting Owner when its last trusted agent report has needOwnerConfirmationOrApproval true', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: [],
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'agent-bot',
        content:
          'From: :robot: chore (model)\n\n```json\n{ "needOwnerConfirmationOrApproval": true }\n```\n',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['agent-bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
      [mockProject, stuckIssue, '4'],
    ]);
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('does not let an untrusted trailing comment override an earlier trusted report that requested owner confirmation', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: [],
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'agent-bot',
        content:
          'From: :robot: chore (model)\n\n```json\n{ "needOwnerConfirmationOrApproval": true }\n```\n',
        createdAt: new Date('2024-01-02T00:00:00Z'),
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      },
      {
        author: 'untrusted-bot',
        content: '```json\n{}\n```',
        createdAt: new Date('2024-01-02T01:00:00Z'),
        updatedAt: new Date('2024-01-02T01:00:00Z'),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['agent-bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
      [mockProject, stuckIssue, '1'],
    ]);
  });

  it('keeps routing a non-developer agent issue to Awaiting Owner when it also carries a label in labelsNotRequiringPullRequest and its last trusted report is an empty completion', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['story'],
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'agent-bot',
        content: 'From: :robot: chore (model)\n\n```json\n{}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      labelsNotRequiringPullRequest: ['story'],
      allowedIssueAuthors: ['agent-bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
      [mockProject, stuckIssue, '4'],
    ]);
  });

  it('keeps routing a non-developer agent issue to Awaiting Owner when it also carries a non-e2e category label and its last trusted report is an empty completion', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['category:bug'],
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'agent-bot',
        content: 'From: :robot: chore (model)\n\n```json\n{}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['agent-bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
      [mockProject, stuckIssue, '4'],
    ]);
  });

  it('should not escalate to Failed Preparation for a dispatch-loop-shaped comment history when dependedIssueUrls is set, and should post an informational comment naming the dependency URL instead', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      agent: 'systems-analyst',
      dependedIssueUrls: ['https://github.com/user/repo/issues/999'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    const namesReviewer = {
      author: 'bot',
      content: 'From: :robot: systems-analyst\n```json\n{"nextStep":null}\n```',
      createdAt: new Date('2024-01-02T00:00:00Z'),
      updatedAt: new Date('2024-01-02T00:00:00Z'),
    };
    const namesAnalyst = {
      author: 'bot',
      content:
        'From: :robot: system-design-reviewer\n```json\n{"nextStep":null}\n```',
      createdAt: new Date('2024-01-02T01:00:00Z'),
      updatedAt: new Date('2024-01-02T01:00:00Z'),
    };
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      namesReviewer,
      namesAnalyst,
      namesReviewer,
      namesAnalyst,
      namesReviewer,
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      thresholdForDispatchLoop: 3,
      allowedIssueAuthors: ['bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      stuckIssue,
      expect.stringContaining('https://github.com/user/repo/issues/999'),
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      stuckIssue,
      expect.stringContaining(
        'dispatched 3 times since the last human comment',
      ),
    );
  });

  describe('needOwnerConfirmationOrApproval priority over dispatch-loop and PR-state escalation (issue #3193)', () => {
    it('routes to Awaiting Owner instead of escalating the dispatch loop when the report reaching the dispatch-loop threshold requests owner confirmation with no reply after it', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        story: 'Default Story',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
        },
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T01:00:00Z'),
          updatedAt: new Date('2024-01-02T01:00:00Z'),
        },
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null, "needOwnerConfirmationOrApproval": true}\n```',
          createdAt: new Date('2024-01-02T02:00:00Z'),
          updatedAt: new Date('2024-01-02T02:00:00Z'),
        },
      ]);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: 'https://github.com/user/repo/issues/10',
          status: 'Preparation',
        }),
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        allowedIssueAuthors: ['bot'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
    });

    it('routes a developer-agent issue with a failing-CI pull request to its PR-state outcome in Awaiting Workspace, not Awaiting Owner, even though the last report requests owner confirmation and an untrusted reply follows it', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/11',
        status: 'Preparation',
        agent: 'developer',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'agent-bot',
          content:
            'From: :robot: developer (model)\n\n```json\n{ "needOwnerConfirmationOrApproval": true }\n```\n',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
        },
        {
          author: 'untrusted-bot',
          content: '```json\n{}\n```',
          createdAt: new Date('2024-01-02T01:00:00Z'),
          updatedAt: new Date('2024-01-02T01:00:00Z'),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          isPassedAllCiJob: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['agent-bot'],
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });

    it('routes a non-developer-agent issue to Awaiting Owner based on the issue-agent-matched report, not an earlier stray report from a different agent', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/12',
        status: 'Preparation',
        labels: [],
        agent: 'pr-reviewer',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'agent-bot',
          content:
            'From: :robot: some-other-agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-01T23:00:00Z'),
          updatedAt: new Date('2024-01-01T23:00:00Z'),
        },
        {
          author: 'agent-bot',
          content:
            'From: :robot: pr-reviewer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['agent-bot'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
    });
  });

  it('advances an orphaned issue with a developer agent field to Awaiting Owner when its single linked PR passes every check', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['llm-agent:developer'],
      agent: 'developer',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      createPassingPr(),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
      [mockProject, stuckIssue, '4'],
    ]);
  });

  it('should reject orphaned issue with non-developer agent field to Awaiting Workspace when PR is conflicted', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: [],
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      { ...createPassingPr(), isConflicted: true },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toContain(
      'Auto Status Check: REJECTED',
    );
  });

  it('should check PR for orphaned issue with developer agent field', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['llm-agent:developer'],
      agent: 'developer',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('calls findRelatedOpenPRs with { bypassCache: true } for the non-developer-agent branch reject decision', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: [],
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.findRelatedOpenPRs).toHaveBeenCalledWith(
      stuckIssue.url,
      { bypassCache: true },
    );
  });

  it('calls findRelatedOpenPRs with { bypassCache: true } for the single-developer-agent-PR branch reject decision', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['llm-agent:developer'],
      agent: 'developer',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      developerAgentNames: ['developer'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs).toHaveBeenCalledWith(
      stuckIssue.url,
      { bypassCache: true },
    );
  });

  it('should advance orphaned issue with a labelsAsLlmAgentName label (story) to Awaiting Owner when no conflicting PR exists', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['story'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      labelsAsLlmAgentName: ['story'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
  });

  it('should advance an orphaned issue whose label is only in labelsNotRequiringPullRequest to Awaiting Owner when no conflicting PR exists', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['story'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      labelsAsLlmAgentName: ['chore'],
      labelsNotRequiringPullRequest: ['story'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
  });

  it('should reject orphaned issue with labelsNotRequiringPullRequest label to Awaiting Workspace when PR is conflicted', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['story'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      { ...createPassingPr(), isConflicted: true },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      labelsAsLlmAgentName: ['chore'],
      labelsNotRequiringPullRequest: ['story'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toContain(
      'Auto Status Check: REJECTED',
    );
  });

  it('should advance orphaned issue with non-e2e category label to Awaiting Owner when no conflicting PR exists', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['category:bug'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
  });

  it('should reject orphaned issue with non-e2e category label to Awaiting Workspace when PR is conflicted', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['category:bug'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      { ...createPassingPr(), isConflicted: true },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toContain(
      'Auto Status Check: REJECTED',
    );
  });

  it('should revert orphaned issue to Awaiting Workspace when its label is not in labelsAsLlmAgentName and no PR is found', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      labels: ['story'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      labelsAsLlmAgentName: ['bug'],
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('should revert orphaned issue to Awaiting Workspace when last comment is a cross-issue notification starting with From: :warning:', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content:
          'From: :warning: This message is from https://github.com/user/repo/tree/i999 AI HS Implement AI Agent (claude-sonnet-4-6)',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
  });

  it('should post Auto Status Check: REJECTED comment when orphan path reverts to Awaiting Workspace', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][0]).toBe(
      stuckIssue,
    );
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toBe(
      'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
    );
  });

  it('should leave in-flight Preparation issue untouched when check command exits zero', async () => {
    const inFlightIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/20',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [inFlightIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: 'claude-agent process found',
              stderr: '',
              exitCode: 0,
            },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(
      mockIssueCommentRepository.getCommentsFromIssue.mock.calls,
    ).toHaveLength(0);
  });

  it('should only process issues in Preparation status and skip others', async () => {
    const preparationIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/11',
      status: 'Awaiting Workspace',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [preparationIssue, awaitingIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'check {URL}',
      thresholdForAutoReject: 3,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][0]).toBe('sh');
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][0]).toBe('ps');
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toEqual([
      '-c',
      'check $1',
      '--',
      'https://github.com/user/repo/issues/10',
    ]);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
  });

  it('should handle mixed in-flight and stuck Preparation issues correctly', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    const inFlightIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/20',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue, inFlightIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 1 })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 })
      .mockResolvedValueOnce({
        stdout: 'found',
        stderr: '',
        exitCode: 0,
      });
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'check {URL}',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toBe(stuckIssue);
  });

  it('should throw when project is not found by URL', async () => {
    mockProjectRepository.findProjectIdByUrl.mockResolvedValue(null);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'check {URL}',
        thresholdForAutoReject: 3,
      }),
    ).rejects.toThrow('Project not found');
  });

  it('should throw when getProject returns null after findProjectIdByUrl succeeds', async () => {
    mockProjectRepository.findProjectIdByUrl.mockResolvedValue('project-1');
    mockProjectRepository.getProject.mockResolvedValue(null);

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'check {URL}',
        thresholdForAutoReject: 3,
      }),
    ).rejects.toThrow('Project not found. projectId: project-1');
  });

  it('should do nothing when Awaiting Workspace status is not found in project statuses', async () => {
    const preparationIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    const projectWithoutAwaitingWorkspace = {
      ...mockProject,
      status: {
        ...mockProject.status,
        statuses: mockProject.status.statuses.filter(
          (s) => s.name !== 'Awaiting Workspace',
        ),
      },
    };
    mockProjectRepository.getProject.mockResolvedValue(
      projectWithoutAwaitingWorkspace,
    );
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [preparationIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'check {URL}',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
  });

  it('should do nothing when there are no Preparation issues', async () => {
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [
        createMockIssue({ status: 'Awaiting Workspace' }),
        createMockIssue({ status: 'Done' }),
      ],
      cacheUsed: false,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'check {URL}',
      thresholdForAutoReject: 3,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
  });

  it('should revert zombie-wrapper issue when pgrep exits zero but aw log file is stale', async () => {
    const zombieIssue = createMockIssue({
      url: 'https://github.com/myorg/myrepo/issues/42',
      org: 'myorg',
      repo: 'myrepo',
      number: 42,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [zombieIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand
      .mockResolvedValueOnce({
        stdout: 'xfce4-terminal found',
        stderr: '',
        exitCode: 0,
      })
      .mockResolvedValueOnce({
        stdout: '/home/user/logs-aw/myorg_myrepo_42_2024.log\n',
        stderr: '',
        exitCode: 0,
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -f "[c]laude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      awLogDirectoryPath: '/home/user/logs-aw',
      awLogStaleThresholdMinutes: 15,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(5);
    expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
      'sh',
      [
        '-c',
        'find "$1" -name "$2"',
        '--',
        '/home/user/logs-aw',
        'myorg_myrepo_42_*',
      ],
    ]);
    expect(mockLocalCommandRunner.runCommand.mock.calls[2]).toEqual([
      'sh',
      [
        '-c',
        'find "$1" -name "$2" -mmin -$3',
        '--',
        '/home/user/logs-aw',
        'myorg_myrepo_42_*',
        '15',
      ],
    ]);
    expect(mockLocalCommandRunner.runCommand.mock.calls[4]).toEqual([
      'sh',
      [
        '-c',
        'find "$1/" -maxdepth 1 -name "$2"',
        '--',
        '/home/user/logs-aw',
        'myorg_myrepo_42_*',
      ],
    ]);
  });

  it('reverts a recognized check-command worker when its aw log is stale', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/myorg/myrepo/issues/142',
      org: 'myorg',
      repo: 'myrepo',
      number: 142,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [issue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string, args: string[]) => {
        if (program === 'sh' && args[1]?.includes('pgrep')) {
          return { stdout: '', stderr: '', exitCode: 0 };
        }
        if (program === 'sh' && args[1] === 'find "$1" -name "$2"') {
          return {
            stdout: '/home/user/logs-aw/myorg_myrepo_142_2024.log\n',
            stderr: '',
            exitCode: 0,
          };
        }
        return { stdout: '', stderr: '', exitCode: 0 };
      },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "[c]laude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      awLogDirectoryPath: '/home/user/logs-aw',
      awLogStaleThresholdMinutes: 15,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
  });

  it('leaves issue in Preparation and posts no exception comment when pgrep exits zero and aw log file is recent', async () => {
    const activeIssue = createMockIssue({
      url: 'https://github.com/myorg/myrepo/issues/42',
      org: 'myorg',
      repo: 'myrepo',
      number: 42,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [activeIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand
      .mockResolvedValueOnce({
        stdout: 'xfce4-terminal found',
        stderr: '',
        exitCode: 0,
      })
      .mockResolvedValueOnce({
        stdout: '/home/user/logs-aw/myorg_myrepo_42_2024.log\n',
        stderr: '',
        exitCode: 0,
      })
      .mockResolvedValueOnce({
        stdout: '/home/user/logs-aw/myorg_myrepo_42_2024.log\n',
        stderr: '',
        exitCode: 0,
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 1 });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "Please handover {URL}"',
      thresholdForAutoReject: 3,
      awLogDirectoryPath: '/home/user/logs-aw',
      awLogStaleThresholdMinutes: 15,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(0);
  });

  it('leaves issue in Preparation and posts no exception comment when pgrep exits zero and no aw log files exist yet', async () => {
    const newIssue = createMockIssue({
      url: 'https://github.com/myorg/myrepo/issues/42',
      org: 'myorg',
      repo: 'myrepo',
      number: 42,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [newIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand
      .mockResolvedValueOnce({
        stdout: 'xfce4-terminal found',
        stderr: '',
        exitCode: 0,
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 1 });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "Please handover {URL}"',
      thresholdForAutoReject: 3,
      awLogDirectoryPath: '/home/user/logs-aw',
      awLogStaleThresholdMinutes: 15,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(0);
  });

  it('should skip aw log check when awLogDirectoryPath is not configured', async () => {
    const inFlightIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/20',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [inFlightIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: 'claude-agent process found',
              stderr: '',
              exitCode: 0,
            },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should revert issue when pgrep exits non-zero even when awLogDirectoryPath is configured', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/myorg/myrepo/issues/42',
      org: 'myorg',
      repo: 'myrepo',
      number: 42,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 1 })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -f "[c]laude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      awLogDirectoryPath: '/home/user/logs-aw',
      awLogStaleThresholdMinutes: 15,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(4);
    expect(mockLocalCommandRunner.runCommand.mock.calls[3]).toEqual([
      'sh',
      [
        '-c',
        'find "$1/" -maxdepth 1 -name "$2"',
        '--',
        '/home/user/logs-aw',
        'myorg_myrepo_42_*',
      ],
    ]);
  });

  it('reverts a recognized check-command worker after the command exits non-zero', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/myorg/myrepo/issues/143',
      org: 'myorg',
      repo: 'myrepo',
      number: 143,
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [issue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string, args: string[]) => {
        if (program === 'sh' && args[1]?.includes('pgrep')) {
          return { stdout: '', stderr: '', exitCode: 1 };
        }
        return { stdout: '', stderr: '', exitCode: 0 };
      },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "[c]laude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      awLogDirectoryPath: '/home/user/logs-aw',
      awLogStaleThresholdMinutes: 15,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
  });

  it('should substitute {URL} placeholder with the issue URL in the check command', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/org/project/issues/99',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [issue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 0,
            },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][0]).toBe('sh');
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toEqual([
      '-c',
      'pgrep -fa "claude-agent.*$1"',
      '--',
      'https://github.com/org/project/issues/99',
    ]);
  });

  it('should advance closed orphaned issue to Awaiting Owner without checking PRs', async () => {
    const closedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      isClosed: true,
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [closedIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.get).toHaveBeenCalledWith(
      closedIssue.url,
      mockProject,
    );
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
  });

  it('should leave a closed orphaned issue unchanged when getCommentsFromIssue fails with a GitHubRateLimitError', async () => {
    const closedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      isClosed: true,
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [closedIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new GitHubRateLimitError(
        'HTTP 403 GitHub API primary rate limit exceeded',
        '2026-10-17T17:00:00Z',
      ),
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('should leave a closed orphaned issue unchanged when getCommentsFromIssue fails with an unrelated generic error', async () => {
    const closedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      isClosed: true,
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [closedIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new Error('Failed to fetch comments from GitHub REST API: 404 Not Found'),
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('should continue processing other orphaned issues and retry a closed issue after its comment read succeeds', async () => {
    const failedClosedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      isClosed: true,
    });
    const otherClosedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/11',
      status: 'Preparation',
      isClosed: true,
    });
    mockIssueRepository.getAllIssues
      .mockResolvedValueOnce({
        project: mockProject,
        issues: [failedClosedIssue, otherClosedIssue],
        cacheUsed: false,
      })
      .mockResolvedValue({
        project: mockProject,
        issues: [failedClosedIssue],
        cacheUsed: false,
      });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue
      .mockRejectedValueOnce(new Error('temporary comment read failure'))
      .mockResolvedValue([]);
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const params = {
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    };

    await useCase.run(params);

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      expect.objectContaining({ url: otherClosedIssue.url }),
      '4',
    );
    expect(consoleErrorSpy).toHaveBeenCalled();

    await useCase.run(params);

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(2);
    expect(mockIssueRepository.updateStatus).toHaveBeenLastCalledWith(
      mockProject,
      expect.objectContaining({ url: failedClosedIssue.url }),
      '4',
    );
  });

  it('should transition orphaned issue to Failed Preparation when rejection threshold is met', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['bot', 'umino-bot'],
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(mockProject);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toBe(stuckIssue);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('5');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][0]).toBe(
      stuckIssue,
    );
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toBe(
      'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n\nFailed to pass the check automatically for 3 times',
    );
  });

  it('counts a signal-terminated dispatch as a failure and moves to Failed Preparation when it reaches the threshold (issue 39440 spec)', async () => {
    const interruptedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      org: 'user',
      repo: 'repo',
      number: 10,
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [interruptedIssue],
      cacheUsed: false,
    });
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string, args: string[]) => {
        if (program === 'sh' && args[1]?.includes('pgrep'))
          return { stdout: '', stderr: '', exitCode: 1 };
        if (program === 'grep') return { stdout: '', stderr: '', exitCode: 1 };
        if (program === 'tail')
          return {
            stdout: 'Worker scope unit ended with exit code 143\n',
            stderr: '',
            exitCode: 0,
          };
        return {
          stdout: '/home/user/logs-aw/user_repo_10_20261227_101814\n',
          stderr: '',
          exitCode: 0,
        };
      },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['bot', 'umino-bot'],
      awLogDirectoryPath: '/home/user/logs-aw',
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      interruptedIssue,
      '5',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toContain(
      'Moved to Failed Preparation.',
    );
  });

  it('posts the Failed Preparation reason again in a new cycle when the same reason was posted before the cycle boundary', async () => {
    const reopenedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/11',
      status: 'Preparation',
      org: 'user',
      repo: 'repo',
      number: 11,
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [reopenedIssue],
      cacheUsed: false,
    });
    const reasonText = `${SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE}\n\nSession ended before completing its turn for 3 consecutive dispatches. Moved to Failed Preparation.`;
    const now = Date.now();
    const rejectedAt = (minutesAgo: number) => ({
      author: 'bot',
      content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
      createdAt: new Date(now - minutesAgo * 60 * 1000),
      updatedAt: new Date(now - minutesAgo * 60 * 1000),
    });
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: reasonText,
        createdAt: new Date(now - 90 * 60 * 1000),
        updatedAt: new Date(now - 90 * 60 * 1000),
      },
      rejectedAt(30),
      rejectedAt(20),
    ]);
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string, args: string[]) => {
        if (program === 'sh' && args[1]?.includes('pgrep'))
          return { stdout: '', stderr: '', exitCode: 1 };
        if (program === 'grep') return { stdout: '', stderr: '', exitCode: 1 };
        if (program === 'tail')
          return {
            stdout: 'Worker scope unit ended with exit code 143\n',
            stderr: '',
            exitCode: 0,
          };
        return {
          stdout: '/home/user/logs-aw/user_repo_11_20261227_101814\n',
          stderr: '',
          exitCode: 0,
        };
      },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['bot', 'umino-bot'],
      awLogDirectoryPath: '/home/user/logs-aw',
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      reopenedIssue,
      '5',
    );
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toBe(
      reasonText,
    );
  });

  it('posts an interrupted end for a later launch even when an identical interrupted end was posted within two hours', async () => {
    const orphanedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/12',
      status: 'Preparation',
      org: 'user',
      repo: 'repo',
      number: 12,
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [orphanedIssue],
      cacheUsed: false,
    });
    const now = Date.now();
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
        createdAt: new Date(now - 30 * 60 * 1000),
        updatedAt: new Date(now - 30 * 60 * 1000),
      },
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(now - 60 * 1000),
        updatedAt: new Date(now - 60 * 1000),
      },
    ]);
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string, args: string[]) => {
        if (program === 'sh' && args[1]?.includes('pgrep'))
          return { stdout: '', stderr: '', exitCode: 1 };
        if (program === 'grep') return { stdout: '', stderr: '', exitCode: 1 };
        if (program === 'tail')
          return {
            stdout: 'Worker scope unit ended with exit code 143\n',
            stderr: '',
            exitCode: 0,
          };
        return {
          stdout: '/home/user/logs-aw/user_repo_12_20261227_101814\n',
          stderr: '',
          exitCode: 0,
        };
      },
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 10,
      allowedIssueAuthors: ['bot', 'umino-bot'],
      awLogDirectoryPath: '/home/user/logs-aw',
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toBe(
      SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
    );
  });

  it('should not escalate to Failed Preparation when the pre-existing REJECTED-comment count meets the rejection threshold but dependedIssueUrls is set, and should post an informational comment naming the dependency URL instead', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      dependedIssueUrls: ['https://github.com/user/repo/issues/999'],
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(mockProject);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toBe(stuckIssue);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
      stuckIssue,
      expect.stringContaining('https://github.com/user/repo/issues/999'),
    );
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalledWith(
      stuckIssue,
      'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n\nFailed to pass the check automatically for 3 times',
    );
  });

  it('should revert orphaned issue to Awaiting Workspace when rejection threshold is not yet met', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toBe(
      'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
    );
  });

  it('should not transition to Failed Preparation when an earlier escalation comment is already in the recent window', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content:
          'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n\nFailed to pass the check automatically for 3 times',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toBe(
      'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
    );
  });

  it('should not post a rejection comment when orphaned issue advances to Awaiting Owner', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: '```json\n{"nextStep": null}\n```',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      createPassingPr(),
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('4');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(0);
  });

  it('should revert to Awaiting Workspace when Failed Preparation status option is not present even at threshold', async () => {
    const projectWithoutFailedPreparation = {
      ...mockProject,
      status: {
        ...mockProject.status,
        statuses: mockProject.status.statuses.filter(
          (s) => s.name !== 'Failed Preparation',
        ),
      },
    };
    mockProjectRepository.getProject.mockResolvedValue(
      projectWithoutFailedPreparation,
    );
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        author: 'bot',
        content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toBe(
      'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
    );
  });

  describe('labelsAsLlmAgentName routing for orphaned Preparation issues with a non-developer Agent field', () => {
    const arrangeOrphanedPreparationIssue = (
      issueOverrides: Partial<Issue>,
      resultJson: string,
    ): Issue => {
      const agentName = issueOverrides.agent ?? 'example-agent';
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        ...issueOverrides,
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'agent-bot',
          content: `From: :robot: ${agentName} (model)\n\n\`\`\`json\n${resultJson}\n\`\`\``,
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);
      return stuckIssue;
    };

    it('should route an orphaned non-developer agent issue with a labelsAsLlmAgentName label to Awaiting Workspace when its last trusted report has no owner-confirmation request', async () => {
      const stuckIssue = arrangeOrphanedPreparationIssue(
        { labels: ['example-agent-label'], agent: 'example-agent' },
        '{}',
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['agent-bot'],
        labelsAsLlmAgentName: ['example-agent-label'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
        [mockProject, stuckIssue, '1'],
      ]);
    });

    it('should route an orphaned non-developer agent issue carrying both a labelsNotRequiringPullRequest label and a labelsAsLlmAgentName label to Awaiting Workspace when its last trusted report has no owner-confirmation request', async () => {
      const stuckIssue = arrangeOrphanedPreparationIssue(
        {
          labels: ['story', 'example-agent-label'],
          agent: 'example-agent',
        },
        '{}',
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['agent-bot'],
        labelsAsLlmAgentName: ['example-agent-label'],
        labelsNotRequiringPullRequest: ['story'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
        [mockProject, stuckIssue, '1'],
      ]);
    });

    it('should keep an orphaned non-developer agent issue with a labelsAsLlmAgentName label on the quality-check option when its last trusted report requests owner confirmation and the owner has not answered', async () => {
      const stuckIssue = arrangeOrphanedPreparationIssue(
        { labels: ['example-agent-label'], agent: 'example-agent' },
        '{"needOwnerConfirmationOrApproval": true, "nextStep": null}',
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['agent-bot'],
        labelsAsLlmAgentName: ['example-agent-label'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
        [mockProject, stuckIssue, '4'],
      ]);
    });

    it('keeps the orphaned-issue routing unchanged for labels in labelsNotRequiringPullRequest only, category labels, labels outside labelsAsLlmAgentName and issues with no Agent field', async () => {
      const cases: {
        name: string;
        issue: Partial<Issue>;
        resultJson: string;
        labelsAsLlmAgentName?: string[];
        labelsNotRequiringPullRequest?: string[];
        developerAgentNames?: string[];
        expectedStatusId: string;
      }[] = [
        {
          name: 'non-developer agent with a labelsNotRequiringPullRequest label only',
          issue: { labels: ['story'], agent: 'example-agent' },
          resultJson: '{}',
          labelsAsLlmAgentName: ['example-agent-label'],
          labelsNotRequiringPullRequest: ['story'],
          expectedStatusId: '4',
        },
        {
          name: 'non-developer agent with a non-e2e category label',
          issue: { labels: ['category:bug'], agent: 'example-agent' },
          resultJson: '{}',
          labelsAsLlmAgentName: ['example-agent-label'],
          expectedStatusId: '4',
        },
        {
          name: 'non-developer agent whose label is not in labelsAsLlmAgentName',
          issue: { labels: ['other-label'], agent: 'example-agent' },
          resultJson: '{}',
          labelsAsLlmAgentName: ['example-agent-label'],
          expectedStatusId: '1',
        },
        {
          name: 'issue with no Agent field and a labelsAsLlmAgentName label',
          issue: { labels: ['example-agent-label'], agent: null },
          resultJson: '{}',
          labelsAsLlmAgentName: ['example-agent-label'],
          expectedStatusId: '4',
        },
        {
          name: 'developer agent with a labelsAsLlmAgentName label',
          issue: { labels: ['example-agent-label'], agent: 'developer' },
          resultJson: '{}',
          labelsAsLlmAgentName: ['example-agent-label'],
          developerAgentNames: ['developer'],
          expectedStatusId: '4',
        },
      ];

      for (const testCase of cases) {
        mockIssueRepository.updateStatus.mockClear();
        arrangeOrphanedPreparationIssue(testCase.issue, testCase.resultJson);

        await useCase.run({
          projectUrl: 'https://github.com/user/repo',
          preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
          thresholdForAutoReject: 3,
          allowedIssueAuthors: ['agent-bot'],
          labelsAsLlmAgentName: testCase.labelsAsLlmAgentName,
          labelsNotRequiringPullRequest: testCase.labelsNotRequiringPullRequest,
          developerAgentNames: testCase.developerAgentNames,
        });

        const statusIds = mockIssueRepository.updateStatus.mock.calls.map(
          (call) => call[2],
        );
        expect({ case: testCase.name, statusIds }).toEqual({
          case: testCase.name,
          statusIds: [testCase.expectedStatusId],
        });
      }
    });
  });

  describe('live status re-read before writing', () => {
    const arrangeSnapshotSaysPreparation = (
      liveStatus: string | null,
      comments: {
        author: string;
        content: string;
        createdAt: Date;
        updatedAt: Date;
      }[],
    ): Issue => {
      const snapshotIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [snapshotIssue],
        cacheUsed: false,
      });
      mockIssueRepository.get.mockResolvedValue(
        liveStatus === null
          ? null
          : createMockIssue({
              url: snapshotIssue.url,
              status: liveStatus,
            }),
      );
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        comments,
      );
      return snapshotIssue;
    };

    it('does not write Failed Preparation when the live status has already moved to Awaiting Workspace', async () => {
      arrangeSnapshotSaysPreparation('Awaiting Workspace', [
        {
          author: 'bot',
          content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          author: 'bot',
          content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          author: 'bot',
          content:
            'Issue has next action date or hour set: nextActionDate=null, nextActionHour=null',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(
        mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
      ).toEqual([]);
      expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(
        0,
      );
      expect(mockIssueRepository.get.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.get.mock.calls[0][0]).toBe(
        'https://github.com/user/repo/issues/10',
      );
      expect(mockIssueRepository.get.mock.calls[0][1]).toBe(mockProject);
    });

    it('does not write Awaiting Owner when the live status has already moved to Awaiting Workspace', async () => {
      arrangeSnapshotSaysPreparation('Awaiting Workspace', [
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        createPassingPr(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
      expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(
        0,
      );
    });

    it('does not write any status when the live read finds no issue', async () => {
      arrangeSnapshotSaysPreparation(null, []);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
      expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(
        0,
      );
    });

    it('still writes Failed Preparation when the live status is confirmed as Preparation', async () => {
      const snapshotIssue = arrangeSnapshotSaysPreparation('Preparation', [
        {
          author: 'bot',
          content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          author: 'bot',
          content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['bot', 'umino-bot'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toBe(
        snapshotIssue,
      );
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('5');
    });

    it('logs the error, skips the candidate and keeps processing the next candidate when the live read rejects', async () => {
      const failingIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
      });
      const followingIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/11',
        number: 11,
        itemId: 'item-11',
        status: 'Preparation',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [failingIssue, followingIssue],
        cacheUsed: false,
      });
      const liveReadError = new Error(
        'GitHub GraphQL API returned no data for a single project item read',
      );
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) => {
        if (issueUrl === failingIssue.url) {
          throw liveReadError;
        }
        return createMockIssue({ url: issueUrl, status: 'Preparation' });
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        await useCase.run({
          projectUrl: 'https://github.com/user/repo',
          preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
          thresholdForAutoReject: 3,
        });

        expect(
          consoleErrorSpy.mock.calls.filter(
            (call) =>
              typeof call[0] === 'string' &&
              call[0].includes(failingIssue.url) &&
              call[1] === liveReadError,
          ),
        ).toHaveLength(1);
      } finally {
        consoleErrorSpy.mockRestore();
      }

      expect(
        mockIssueRepository.updateStatus.mock.calls.map((call) => [
          call[1].url,
          call[2],
        ]),
      ).toEqual([[followingIssue.url, '1']]);
      expect(
        mockIssueCommentRepository.createComment.mock.calls.map(
          (call) => call[0].url,
        ),
      ).toEqual([followingIssue.url]);
    });
  });

  describe('non-developer agent CI failure reassignment', () => {
    const makeProjectWithDeveloper = (developerName = 'developer') => {
      const project = createMockProject();
      project.agent = {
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
      };
      return project;
    };

    it('should return to Awaiting Workspace and keep the chore agent when chore agent has exactly one linked PR with failing CI', async () => {
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.findProjectIdByUrl.mockResolvedValue('project-1');
      mockProjectRepository.getProject.mockResolvedValue(projectWithDeveloper);
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'chore',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: projectWithDeveloper,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) =>
        createMockIssue({
          url: issueUrl,
          status: 'Preparation',
          agent: 'chore',
        }),
      );
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          url: 'https://github.com/user/repo/pull/99',
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
      expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(
        1,
      );
      expect(
        mockIssueCommentRepository.createComment.mock.calls[0][1],
      ).toContain('ANY_CI_JOB_FAILED_OR_IN_PROGRESS');
      expect(
        mockIssueCommentRepository.createComment.mock.calls[0][1],
      ).toContain('https://github.com/user/repo/pull/99');
    });

    it('should advance to Awaiting Workspace when chore agent has exactly one linked PR where all CI passes and no trusted agent report requests owner confirmation', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'chore',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        createPassingPr(),
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });

    it('should advance to Awaiting Workspace when chore agent has no linked PRs and no trusted agent report requests owner confirmation', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'chore',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });

    it('should not trigger the new path when developer agent has a failing CI PR', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: ['llm-agent:developer'],
        agent: 'developer',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });

    it('should not reassign to developer, and advances to Awaiting Workspace with no trusted owner-confirmation report, when agent is pr-reviewer and PR has failing CI but developerAgentNames is not configured', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'pr-reviewer',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });

    it('pins the CI-failing routing of a chore agent issue with unset, null or empty developerAgentNames: Awaiting Workspace with no Agent field write and no CI-failure comment', async () => {
      const cases: { developerAgentNames: string[] | null | undefined }[] = [
        { developerAgentNames: undefined },
        { developerAgentNames: null },
        { developerAgentNames: [] },
      ];
      for (const { developerAgentNames } of cases) {
        jest.clearAllMocks();
        const projectWithDeveloper = makeProjectWithDeveloper();
        mockProjectRepository.findProjectIdByUrl.mockResolvedValue('project-1');
        mockProjectRepository.getProject.mockResolvedValue(
          projectWithDeveloper,
        );
        mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
        const stuckIssue = createMockIssue({
          url: 'https://github.com/user/repo/issues/10',
          status: 'Preparation',
          labels: [],
          agent: 'chore',
        });
        mockIssueRepository.getAllIssues.mockResolvedValue({
          project: projectWithDeveloper,
          issues: [stuckIssue],
          cacheUsed: false,
        });
        mockIssueRepository.get.mockImplementation(async (issueUrl: string) =>
          createMockIssue({
            url: issueUrl,
            status: 'Preparation',
            agent: 'chore',
          }),
        );
        mockLocalCommandRunner.runCommand.mockImplementation(
          async (program: string) =>
            program === 'ps'
              ? { stdout: '', stderr: '', exitCode: 0 }
              : {
                  stdout: '',
                  stderr: '',
                  exitCode: 1,
                },
        );
        mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
          {
            author: 'bot',
            content: '```json\n{"nextStep": null}\n```',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);
        mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
          {
            ...createPassingPr(),
            url: 'https://github.com/user/repo/pull/99',
            isPassedAllCiJob: false,
            isCiStateSuccess: false,
          },
        ]);

        await useCase.run({
          projectUrl: 'https://github.com/user/repo',
          preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
          thresholdForAutoReject: 3,
          developerAgentNames,
        });

        expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(
          0,
        );
        expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
        expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
        expect(
          mockIssueCommentRepository.createComment.mock.calls.map(
            (call) => call[1],
          ),
        ).toEqual([]);
      }
    });

    it('should keep the pr-reviewer agent and not write the Agent field when it has a single failing CI PR and developerAgentNames is set', async () => {
      const projectWithDeveloper = makeProjectWithDeveloper();
      mockProjectRepository.findProjectIdByUrl.mockResolvedValue('project-1');
      mockProjectRepository.getProject.mockResolvedValue(projectWithDeveloper);
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithDeveloper);
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'pr-reviewer',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: projectWithDeveloper,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) =>
        createMockIssue({
          url: issueUrl,
          status: 'Preparation',
          agent: 'pr-reviewer',
        }),
      );
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          url: 'https://github.com/user/repo/pull/99',
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        developerAgentNames: ['developer'],
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
      expect(
        mockIssueCommentRepository.createComment.mock.calls[0][1],
      ).toContain('ANY_CI_JOB_FAILED_OR_IN_PROGRESS');
    });

    it('should not trigger the new path when agent is null and PR has failing CI', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: null,
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });

    it('should not reassign to developer, and advances to Awaiting Workspace with no trusted owner-confirmation report, when chore agent has two linked PRs both with failing CI', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'chore',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          url: 'https://github.com/user/repo/pull/99',
          isPassedAllCiJob: false,
        },
        {
          ...createPassingPr(),
          url: 'https://github.com/user/repo/pull/100',
          isPassedAllCiJob: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });

    it('should keep the chore agent and not write the Agent field when chore agent has a failing CI PR with developerAgentNames configured', async () => {
      const projectWithCustomDeveloper =
        makeProjectWithDeveloper('custom-developer');
      mockProjectRepository.findProjectIdByUrl.mockResolvedValue('project-1');
      mockProjectRepository.getProject.mockResolvedValue(
        projectWithCustomDeveloper,
      );
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithCustomDeveloper,
      );
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'chore',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: projectWithCustomDeveloper,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) =>
        createMockIssue({
          url: issueUrl,
          status: 'Preparation',
          agent: 'chore',
        }),
      );
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          ...createPassingPr(),
          url: 'https://github.com/user/repo/pull/99',
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
        },
      ]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        developerAgentNames: ['custom-developer'],
      });

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
    });
  });

  it('should revert orphaned issue to Awaiting Workspace and not throw when getCommentsFromIssue returns 404', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new Error('Failed to fetch comments from GitHub REST API: 404 Not Found'),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    expect(mockIssueCommentRepository.createComment.mock.calls).toHaveLength(1);
    expect(mockIssueCommentRepository.createComment.mock.calls[0][1]).toContain(
      'Auto Status Check: REJECTED',
    );
  });

  it('should skip an orphaned issue without posting a comment or changing its status when getCommentsFromIssue fails with a 403 GitHubCommentFetchHttpError', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      buildGitHubCommentFetchHttpError(403),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should skip an orphaned issue without posting a comment or changing its status when getCommentsFromIssue fails with a primary-rate-limit-caused GitHubRateLimitError', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new GitHubRateLimitError(
        'HTTP 403 GitHub API primary rate limit exceeded',
        '2026-10-17T17:00:00Z',
      ),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should skip an orphaned issue without posting a comment or changing its status when getCommentsFromIssue fails with a secondary-rate-limit-caused GitHubRateLimitError', async () => {
    const stuckIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [stuckIssue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
      new GitHubRateLimitError(
        'HTTP 403 GitHub API secondary rate limit exceeded',
        '2026-10-17T17:00:00Z',
      ),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('should not call updateStatus for a closed Awaiting Workspace issue', async () => {
    const closedAwIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Awaiting Workspace',
      isClosed: true,
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [closedAwIssue],
      cacheUsed: false,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
  });

  describe('null routing field dispatch loop detection', () => {
    it('should escalate to Failed Preparation when a task with no routing field has been re-dispatched up to the dispatch loop threshold', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        story: 'Default Story',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
        },
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T01:00:00Z'),
          updatedAt: new Date('2024-01-02T01:00:00Z'),
        },
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T02:00:00Z'),
          updatedAt: new Date('2024-01-02T02:00:00Z'),
        },
      ]);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: 'https://github.com/user/repo/issues/10',
          status: 'Preparation',
        }),
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        allowedIssueAuthors: ['bot'],
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('5');
      expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(
          'This no-next-step-agent task has been dispatched',
        ),
      );
    });

    it('passes issueRepository.getLatestReopenedEventAt through to the dispatch-loop escalation decision, and its value changes whether escalation fires (issue #2814)', async () => {
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        story: 'Default Story',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      const comments = [
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
        },
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T01:00:00Z'),
          updatedAt: new Date('2024-01-02T01:00:00Z'),
        },
        {
          author: 'bot',
          content:
            'From: :robot: agent (model)\n```json\n{"nextStep": null}\n```',
          createdAt: new Date('2024-01-02T02:00:00Z'),
          updatedAt: new Date('2024-01-02T02:00:00Z'),
        },
      ];
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        comments,
      );
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: 'https://github.com/user/repo/issues/10',
          status: 'Preparation',
        }),
      );

      const runParams = {
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 3,
        allowedIssueAuthors: ['bot'],
      };

      mockIssueRepository.getLatestReopenedEventAt.mockResolvedValueOnce(null);
      await useCase.run(runParams);

      expect(mockIssueRepository.getLatestReopenedEventAt).toHaveBeenCalledWith(
        stuckIssue,
      );
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('5');

      mockIssueRepository.getLatestReopenedEventAt.mockClear();
      mockIssueRepository.updateStatus.mockClear();
      mockIssueCommentRepository.createComment.mockClear();

      mockIssueRepository.getLatestReopenedEventAt.mockResolvedValueOnce(
        new Date('2024-01-02T00:30:00Z'),
      );
      await useCase.run(runParams);

      expect(mockIssueRepository.getLatestReopenedEventAt).toHaveBeenCalledWith(
        stuckIssue,
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        '5',
      );
    });
  });

  describe('advanceToQualityCheck fallback when Awaiting Owner status is absent', () => {
    const createProjectWithoutAwaitingOwner = (): Project => ({
      ...createMockProject(),
      status: {
        name: 'Status',
        fieldId: 'status-field-id',
        statuses: [
          {
            id: '1',
            name: 'Awaiting Workspace',
            color: 'GRAY',
            description: '',
          },
          { id: '2', name: 'Preparation', color: 'YELLOW', description: '' },
          { id: '3', name: 'Done', color: 'GREEN', description: '' },
          {
            id: '5',
            name: 'Failed Preparation',
            color: 'RED',
            description: '',
          },
        ],
      },
    });

    it('should advance closed orphaned issue to Done when Awaiting Owner status is absent from the project', async () => {
      const projectWithoutQualityCheck = createProjectWithoutAwaitingOwner();
      mockProjectRepository.getProject.mockResolvedValue(
        projectWithoutQualityCheck,
      );
      const closedIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        isClosed: true,
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: projectWithoutQualityCheck,
        issues: [closedIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: 'https://github.com/user/repo/issues/10',
          status: 'Preparation',
        }),
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('3');
    });

    it('should advance orphaned non-developer agent issue to Awaiting Workspace, bypassing the Done fallback, when Awaiting Owner status is absent and no trusted report requests owner confirmation', async () => {
      const projectWithoutQualityCheck = createProjectWithoutAwaitingOwner();
      mockProjectRepository.getProject.mockResolvedValue(
        projectWithoutQualityCheck,
      );
      const stuckIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        labels: [],
        agent: 'chore',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: projectWithoutQualityCheck,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'bot',
          content:
            'From: :robot: chore (model)\n\n```json\n{"nextStep": null}\n```',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: 'https://github.com/user/repo/issues/10',
          status: 'Preparation',
        }),
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });

      expect(mockIssueRepository.findRelatedOpenPRs.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
    });
  });

  describe('closeIssueAs result JSON routing for orphaned Preparation issues', () => {
    const orphanIssueUrl = 'https://github.com/user/repo/issues/10';
    const revertProjectUrl = 'https://github.com/user/repo';
    const lastOrphanReportCreatedAt = new Date(Date.UTC(2026, 0, 2, 5));

    const orphanAgentReportEndingWith = (
      resultJson: string,
      createdAt: Date,
    ) => ({
      author: 'bot',
      content: `From: :robot: chore (model)\n\nThe deliverable is finished and verified against every acceptance criterion.\n\n\`\`\`json\n${resultJson}\n\`\`\``,
      createdAt,
      updatedAt: createdAt,
    });

    const fiveEarlierOrphanReportsWithoutDeclaredAgent = () =>
      [0, 1, 2, 3, 4].map((hourOffset) =>
        orphanAgentReportEndingWith(
          '{"nextStep": null}',
          new Date(Date.UTC(2026, 0, 2, hourOffset)),
        ),
      );

    type OrphanScenario = {
      comments: ReturnType<typeof orphanAgentReportEndingWith>[];
      openPullRequests: ReturnType<typeof createPassingPr>[];
      issueOverrides?: Partial<Issue>;
      project?: Project;
    };

    const runOrphanScenario = async (
      scenario: OrphanScenario,
    ): Promise<void> => {
      const project = scenario.project ?? mockProject;
      const orphanIssueFields: Partial<Issue> = {
        status: 'Preparation',
        author: 'bot',
        story: 'Default Story',
        ...scenario.issueOverrides,
      };
      mockProjectRepository.getProject.mockResolvedValue(project);
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project,
        issues: [
          createMockIssue({ url: orphanIssueUrl, ...orphanIssueFields }),
        ],
        cacheUsed: false,
      });
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) =>
        createMockIssue({ url: issueUrl, ...orphanIssueFields }),
      );
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        scenario.comments,
      );
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue(
        scenario.openPullRequests,
      );
      await useCase.run({
        projectUrl: revertProjectUrl,
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        allowedIssueAuthors: ['bot'],
      });
    };

    const statusIdsPassedToUpdateStatus = (): string[] =>
      mockIssueRepository.updateStatus.mock.calls.map(
        ([, , statusId]) => statusId,
      );

    const statusIdsForOrphanScenario = async (
      scenario: OrphanScenario,
    ): Promise<string[]> => {
      mockIssueRepository.updateStatus.mockClear();
      await runOrphanScenario(scenario);
      return statusIdsPassedToUpdateStatus();
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('closes the orphaned issue and sets Done instead of the dispatch loop escalation when the last of six reports at thresholdForDispatchLoop 6 requests closeIssueAs completed (closeIssueAs criterion 13)', async () => {
      await runOrphanScenario({
        comments: [
          ...fiveEarlierOrphanReportsWithoutDeclaredAgent(),
          orphanAgentReportEndingWith(
            '{"closeIssueAs": "completed"}',
            lastOrphanReportCreatedAt,
          ),
        ],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        orphanIssueUrl,
        'completed',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ url: orphanIssueUrl }),
        '3',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        '5',
      );
      expect(
        mockIssueRepository.closeIssueByUrl.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mockIssueRepository.updateStatus.mock.invocationCallOrder[0],
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('escalates the criterion 13 input without closeIssueAs to Failed Preparation at thresholdForDispatchLoop 6 (dispatch loop pin for closeIssueAs criterion 13)', async () => {
      await runOrphanScenario({
        comments: [
          ...fiveEarlierOrphanReportsWithoutDeclaredAgent(),
          orphanAgentReportEndingWith('{}', lastOrphanReportCreatedAt),
        ],
        openPullRequests: [],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual(['5']);
    });

    it('does not close the orphaned issue, warns naming the open pull request and routes exactly as without closeIssueAs when an open pull request closes it (closeIssueAs criterion 14)', async () => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const openClosingPullRequest = createPassingPr();

      const statusIdsWithCloseIssueAs = await statusIdsForOrphanScenario({
        comments: [
          ...fiveEarlierOrphanReportsWithoutDeclaredAgent(),
          orphanAgentReportEndingWith(
            '{"closeIssueAs": "completed"}',
            lastOrphanReportCreatedAt,
          ),
        ],
        openPullRequests: [openClosingPullRequest],
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        `closeIssueAs not applied to ${orphanIssueUrl} because an open pull request closes it on merge: ${openClosingPullRequest.url}`,
      );

      const statusIdsWithoutCloseIssueAs = await statusIdsForOrphanScenario({
        comments: [
          ...fiveEarlierOrphanReportsWithoutDeclaredAgent(),
          orphanAgentReportEndingWith('{}', lastOrphanReportCreatedAt),
        ],
        openPullRequests: [openClosingPullRequest],
      });

      expect(statusIdsWithCloseIssueAs).toEqual(statusIdsWithoutCloseIssueAs);
    });

    it('does not call closeIssueByUrl and sets Done for an already closed orphaned issue whose last trusted report requests closeIssueAs completed (closeIssueAs criterion 15)', async () => {
      await runOrphanScenario({
        comments: [
          orphanAgentReportEndingWith(
            '{"closeIssueAs": "completed"}',
            lastOrphanReportCreatedAt,
          ),
        ],
        openPullRequests: [],
        issueOverrides: {
          state: 'CLOSED',
          isClosed: true,
          stateReason: 'COMPLETED',
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ url: orphanIssueUrl }),
        '3',
      );
      expect(statusIdsPassedToUpdateStatus()).toEqual(['3']);
    });

    it('advances an already closed orphaned issue whose last trusted report carries no closeIssueAs to Awaiting Owner (closed orphan pin for closeIssueAs criterion 15)', async () => {
      await runOrphanScenario({
        comments: [
          orphanAgentReportEndingWith('{}', lastOrphanReportCreatedAt),
        ],
        openPullRequests: [],
        issueOverrides: {
          state: 'CLOSED',
          isClosed: true,
          stateReason: 'COMPLETED',
        },
      });

      expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(statusIdsPassedToUpdateStatus()).toEqual(['4']);
    });

    it.each([
      {
        failure: 'a non-403 error',
        commentReadError: new Error(
          'Failed to fetch comments from GitHub REST API: 500 Internal Server Error',
        ),
      },
      {
        failure: 'a 403 GitHubCommentFetchHttpError',
        commentReadError: buildGitHubCommentFetchHttpError(403),
      },
    ])(
      'leaves an already closed orphaned issue unchanged when reading its comments fails with $failure (closed orphan comment read failure pin)',
      async ({ commentReadError }) => {
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const closedOrphanIssueFields: Partial<Issue> = {
          status: 'Preparation',
          author: 'bot',
          story: 'Default Story',
          state: 'CLOSED',
          isClosed: true,
          stateReason: 'COMPLETED',
        };
        mockIssueRepository.getAllIssues.mockResolvedValue({
          project: mockProject,
          issues: [
            createMockIssue({
              url: orphanIssueUrl,
              ...closedOrphanIssueFields,
            }),
          ],
          cacheUsed: false,
        });
        mockIssueRepository.get.mockImplementation(async (issueUrl: string) =>
          createMockIssue({ url: issueUrl, ...closedOrphanIssueFields }),
        );
        mockLocalCommandRunner.runCommand.mockImplementation(
          async (program: string) =>
            program === 'ps'
              ? { stdout: '', stderr: '', exitCode: 0 }
              : {
                  stdout: '',
                  stderr: '',
                  exitCode: 1,
                },
        );
        mockIssueCommentRepository.getCommentsFromIssue.mockRejectedValue(
          commentReadError,
        );

        await useCase.run({
          projectUrl: revertProjectUrl,
          preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
          thresholdForAutoReject: 3,
          thresholdForDispatchLoop: 6,
          allowedIssueAuthors: ['bot'],
        });

        expect(statusIdsPassedToUpdateStatus()).toEqual([]);
        expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
        expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      },
    );

    it('closes the orphaned issue, leaves Status unchanged and reports the missing Done option when the project has no Done status (closeIssueAs requirement 9 applying requirement 7)', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const projectWithoutDoneStatus: Project = {
        ...createMockProject(),
        status: {
          name: 'Status',
          fieldId: 'status-field-id',
          statuses: createMockProject().status.statuses.filter(
            (statusOption) => statusOption.name !== 'Done',
          ),
        },
      };

      await runOrphanScenario({
        comments: [
          orphanAgentReportEndingWith(
            '{"closeIssueAs": "completed"}',
            lastOrphanReportCreatedAt,
          ),
        ],
        openPullRequests: [],
        project: projectWithoutDoneStatus,
      });

      expect(mockIssueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        orphanIssueUrl,
        'completed',
      );
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        `Done status option 'Done' not found in project ${revertProjectUrl}; closed ${orphanIssueUrl} without changing its Status.`,
      );
    });

    it.each([
      {
        overridingField: 'workflowError',
        resultJsonWithCloseIssueAs:
          '{"closeIssueAs": "completed", "workflowError": "missing required configuration"}',
        resultJsonWithoutCloseIssueAs:
          '{"workflowError": "missing required configuration"}',
      },
      {
        overridingField: 'needOwnerConfirmationOrApproval',
        resultJsonWithCloseIssueAs:
          '{"closeIssueAs": "completed", "needOwnerConfirmationOrApproval": true}',
        resultJsonWithoutCloseIssueAs:
          '{"needOwnerConfirmationOrApproval": true}',
      },
    ])(
      'does not close the orphaned issue and routes it exactly as without closeIssueAs when the same block sets $overridingField (closeIssueAs requirement 9 applying requirement 2)',
      async ({ resultJsonWithCloseIssueAs, resultJsonWithoutCloseIssueAs }) => {
        mockProject.agent = {
          name: 'agent',
          fieldId: 'agent-field-id',
          options: [
            {
              id: 'agent-option-developer',
              name: 'developer',
              color: 'GRAY',
              description: '',
            },
          ],
        };

        const statusIdsWithCloseIssueAs = await statusIdsForOrphanScenario({
          comments: [
            orphanAgentReportEndingWith(
              resultJsonWithCloseIssueAs,
              lastOrphanReportCreatedAt,
            ),
          ],
          openPullRequests: [],
        });

        expect(mockIssueRepository.closeIssueByUrl).not.toHaveBeenCalled();

        const statusIdsWithoutCloseIssueAs = await statusIdsForOrphanScenario({
          comments: [
            orphanAgentReportEndingWith(
              resultJsonWithoutCloseIssueAs,
              lastOrphanReportCreatedAt,
            ),
          ],
          openPullRequests: [],
        });

        expect(statusIdsWithCloseIssueAs).toEqual(statusIdsWithoutCloseIssueAs);
      },
    );
  });

  describe('StaleProjectItemError containment', () => {
    const staleIssueUrl = 'https://github.com/user/repo/issues/10';
    const remainingIssueUrl = 'https://github.com/user/repo/issues/11';
    const closeIssueAsCompletedReportCreatedAt = new Date(
      Date.UTC(2026, 0, 2, 5),
    );

    type IssueComments = Awaited<
      ReturnType<IssueCommentRepository['getCommentsFromIssue']>
    >;

    const closeIssueAsCompletedReport: IssueComments[number] = {
      author: 'bot',
      content:
        'From: :robot: chore (model)\n\nThe deliverable is finished and verified against every acceptance criterion.\n\n```json\n{"closeIssueAs": "completed"}\n```',
      createdAt: closeIssueAsCompletedReportCreatedAt,
      updatedAt: closeIssueAsCompletedReportCreatedAt,
    };

    const closedStaleIssue = createMockIssue({
      url: staleIssueUrl,
      number: 10,
      itemId: 'stale-item',
      status: 'Preparation',
      author: 'bot',
      isClosed: true,
      state: 'CLOSED',
    });
    const openStaleIssue = createMockIssue({
      url: staleIssueUrl,
      number: 10,
      itemId: 'stale-item',
      status: 'Preparation',
      author: 'bot',
    });
    const remainingIssue = createMockIssue({
      url: remainingIssueUrl,
      number: 11,
      itemId: 'remaining-item',
      status: 'Preparation',
      author: 'bot',
    });

    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
      warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    const arrangeStaleAndRemainingOrphanedIssues = ({
      staleIssue,
      staleIssueComments,
      updateStatusErrorForStaleIssue,
    }: {
      staleIssue: Issue;
      staleIssueComments: IssueComments;
      updateStatusErrorForStaleIssue: Error;
    }): void => {
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [staleIssue, remainingIssue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockImplementation(
        async (issue) =>
          issue.url === staleIssue.url ? staleIssueComments : [],
      );
      mockIssueRepository.updateStatus.mockImplementation(
        async (_project, issue) => {
          if (issue.url === staleIssue.url) {
            throw updateStatusErrorForStaleIssue;
          }
        },
      );
    };

    const runOrphanedPreparationRevert = (): Promise<void> =>
      useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        thresholdForDispatchLoop: 6,
        allowedIssueAuthors: ['bot'],
      });

    it.each<{
      branch: string;
      staleIssue: Issue;
      staleIssueComments: IssueComments;
      expectedStaleIssueStatusId: string;
      expectedCloseIssueByUrlCalls: [string, string][];
    }>([
      {
        branch: 'the closed issue advance to quality check',
        staleIssue: closedStaleIssue,
        staleIssueComments: [],
        expectedStaleIssueStatusId: '4',
        expectedCloseIssueByUrlCalls: [],
      },
      {
        branch: 'the closeIssueAs request applier setting Done',
        staleIssue: openStaleIssue,
        staleIssueComments: [closeIssueAsCompletedReport],
        expectedStaleIssueStatusId: '3',
        expectedCloseIssueByUrlCalls: [[staleIssueUrl, 'completed']],
      },
    ])(
      'skips the issue with a warning naming its url when updateStatus rejects with StaleProjectItemError in $branch, and still reverts the remaining issue',
      async ({
        staleIssue,
        staleIssueComments,
        expectedStaleIssueStatusId,
        expectedCloseIssueByUrlCalls,
      }) => {
        arrangeStaleAndRemainingOrphanedIssues({
          staleIssue,
          staleIssueComments,
          updateStatusErrorForStaleIssue: new StaleProjectItemError(
            'stale-item',
          ),
        });

        await expect(runOrphanedPreparationRevert()).resolves.toBeUndefined();

        expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
          [mockProject, staleIssue, expectedStaleIssueStatusId],
          [mockProject, remainingIssue, '1'],
        ]);
        expect(mockIssueRepository.closeIssueByUrl.mock.calls).toEqual(
          expectedCloseIssueByUrlCalls,
        );
        expect(
          mockIssueCommentRepository.createComment,
        ).not.toHaveBeenCalledWith(staleIssue, expect.anything());
        expect(mockIssueCommentRepository.createComment).toHaveBeenCalledWith(
          remainingIssue,
          expect.stringContaining('Auto Status Check: REJECTED'),
        );
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining(staleIssue.url),
        );
      },
    );

    it('records an unrelated updateStatus error for the closed issue, still reverts the remaining issue, and throws an AggregateError naming the failed issue once the loop finishes', async () => {
      const unrelatedError = new Error('GraphQL rate limit exceeded');
      arrangeStaleAndRemainingOrphanedIssues({
        staleIssue: closedStaleIssue,
        staleIssueComments: [],
        updateStatusErrorForStaleIssue: unrelatedError,
      });

      const thrown = await runOrphanedPreparationRevert().catch(
        (error: unknown) => error,
      );

      expect(thrown).toBeInstanceOf(AggregateError);
      if (!(thrown instanceof AggregateError)) {
        throw new Error('Expected an AggregateError');
      }
      expect(thrown.errors).toEqual([unrelatedError]);
      expect(thrown.message).toBe(
        `RevertOrphanedPreparationUseCase: failed to revert 1 issue(s): ${closedStaleIssue.url} (${unrelatedError.message})`,
      );
      expect(mockIssueRepository.updateStatus.mock.calls).toEqual([
        [mockProject, closedStaleIssue, '4'],
        [mockProject, remainingIssue, '1'],
      ]);
    });
  });

  describe('per-issue isolation for a non-StaleProjectItemError failure (criterion 4)', () => {
    const targetIssueAUrl = 'https://github.com/user/repo/issues/30';
    const targetIssueBUrl = 'https://github.com/user/repo/issues/31';
    const issueA = createMockIssue({
      url: targetIssueAUrl,
      number: 30,
      itemId: 'item-30',
      status: 'Preparation',
    });
    const issueB = createMockIssue({
      url: targetIssueBUrl,
      number: 31,
      itemId: 'item-31',
      status: 'Preparation',
    });

    const runRevertOverIssues = (targetIssues: Issue[]): Promise<void> => {
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: targetIssues,
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([]);
      return useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
      });
    };

    it.each<{
      name: string;
      targetIssues: Issue[];
      failingIssueUrls: string[];
    }>([
      {
        name: 'case 1: issue A throws, issue B completes normally — B is still processed and one error listing A is thrown',
        targetIssues: [issueA, issueB],
        failingIssueUrls: [targetIssueAUrl],
      },
      {
        name: 'case 2: both issue A and issue B throw — both are processed and one error listing both is thrown',
        targetIssues: [issueA, issueB],
        failingIssueUrls: [targetIssueAUrl, targetIssueBUrl],
      },
      {
        name: 'case 3: a single issue completes normally — resolves without throwing (unchanged)',
        targetIssues: [issueA],
        failingIssueUrls: [],
      },
    ])('$name', async ({ targetIssues, failingIssueUrls }) => {
      const errorsByUrl = new Map(
        failingIssueUrls.map((url) => [
          url,
          new Error(`updateStatus failed for ${url}`),
        ]),
      );
      mockIssueRepository.updateStatus.mockImplementation(
        async (_project, issue) => {
          const error = errorsByUrl.get(issue.url);
          if (error) {
            throw error;
          }
        },
      );

      const result = await runRevertOverIssues(targetIssues).then(
        () => ({ type: 'resolved' as const }),
        (error: unknown) => ({ type: 'rejected' as const, error }),
      );

      if (failingIssueUrls.length === 0) {
        expect(result).toEqual({ type: 'resolved' });
        expect(mockIssueRepository.updateStatus.mock.calls).toEqual(
          targetIssues.map((issue) => [mockProject, issue, '1']),
        );
        return;
      }

      expect(result.type).toBe('rejected');
      if (result.type !== 'rejected') {
        throw new Error('Expected the revert run to reject');
      }
      const thrown = result.error;
      expect(thrown).toBeInstanceOf(AggregateError);
      if (!(thrown instanceof AggregateError)) {
        throw new Error('Expected an AggregateError');
      }
      expect(thrown.errors).toEqual(
        failingIssueUrls.map((url) => errorsByUrl.get(url)),
      );
      const expectedMessage = `RevertOrphanedPreparationUseCase: failed to revert ${failingIssueUrls.length} issue(s): ${failingIssueUrls
        .map((url) => `${url} (${errorsByUrl.get(url)?.message})`)
        .join(', ')}`;
      expect(thrown.message).toBe(expectedMessage);
      expect(mockIssueRepository.updateStatus.mock.calls).toEqual(
        targetIssues.map((issue) => [mockProject, issue, '1']),
      );
    });
  });

  it.each([
    [
      'the Kept owner-decision line',
      OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
    ],
    [
      'the Moved owner-decision line',
      OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
    ],
  ])(
    'returns an orphaned owner-decision hold to Awaiting Workspace for %s',
    async (_lineName, ownerDecisionLine) => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Preparation',
        agent: 'chore',
        nextActionDate: new Date('2020-01-01T00:00:00Z'),
        nextActionHour: null,
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [issue],
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? { stdout: '', stderr: '', exitCode: 0 }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
        {
          author: 'agent-bot',
          content:
            'From: :robot: chore (model)\n\nWaiting for the owner.\n\n```json\n{ "needOwnerConfirmationOrApproval": true }\n```',
          createdAt: new Date('2020-01-01T00:00:00Z'),
          updatedAt: new Date('2020-01-01T00:00:00Z'),
        },
        {
          author: 'agent-bot',
          content: `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n${ownerDecisionLine}`,
          createdAt: new Date('2020-01-01T01:00:00Z'),
          updatedAt: new Date('2020-01-01T01:00:00Z'),
        },
      ]);
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['agent-bot'],
      });

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalledWith(
        mockProject,
        issue,
        '4',
      );
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        issue,
        '1',
      );
    },
  );

  it('keeps an unanswered owner confirmation request without an owner-decision line in Awaiting Owner', async () => {
    const issue = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      status: 'Preparation',
      agent: 'chore',
    });
    mockIssueRepository.getAllIssues.mockResolvedValue({
      project: mockProject,
      issues: [issue],
      cacheUsed: false,
    });
    mockLocalCommandRunner.runCommand.mockImplementation(
      async (program: string) =>
        program === 'ps'
          ? { stdout: '', stderr: '', exitCode: 0 }
          : {
              stdout: '',
              stderr: '',
              exitCode: 1,
            },
    );
    mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      {
        author: 'agent-bot',
        content:
          'From: :robot: chore (model)\n\nWaiting for the owner.\n\n```json\n{ "needOwnerConfirmationOrApproval": true }\n```',
        createdAt: new Date('2020-01-01T00:00:00Z'),
        updatedAt: new Date('2020-01-01T00:00:00Z'),
      },
    ]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      preparationProcessCheckCommand: 'pgrep -fa "claude-agent.*{URL}"',
      thresholdForAutoReject: 3,
      allowedIssueAuthors: ['agent-bot'],
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      mockProject,
      issue,
      '4',
    );
  });

  describe('a Preparation issue with no claude worker process', () => {
    const issueUrl = 'https://github.com/user/repo/issues/10';
    const logDirectory = '/home/user/logs-aw';
    const logFile = (timestamp: string) =>
      `${logDirectory}/user_repo_10_${timestamp}.log`;
    const refusedLine =
      'CPU load average (58.74) above ceiling (nproc=12 x threshold=3); retry after 30 s; exiting without starting a worker';
    const finishedLine = 'Claude command finished with exit code: 1';

    const dispatchingRunner = (params: {
      configuredCheckExitCode: number;
      processTable: string;
      logs: Record<string, string>;
    }) => {
      mockLocalCommandRunner.runCommand.mockImplementation(
        (program: string, args: string[]) => {
          if (program === 'ps') {
            return Promise.resolve({
              stdout: params.processTable,
              stderr: '',
              exitCode: 0,
            });
          }
          if (program === 'grep') {
            const pattern = new RegExp(args[1]);
            const path = args[2];
            const matchingLines = params.logs[path]
              .split('\n')
              .filter((line) => line !== '' && pattern.test(line));
            return Promise.resolve({
              stdout:
                matchingLines.length > 0 ? `${matchingLines.join('\n')}\n` : '',
              stderr: '',
              exitCode: matchingLines.length > 0 ? 0 : 1,
            });
          }
          if (program === 'tail') {
            const path = args[args.length - 1];
            const lines = params.logs[path].split('\n').filter(Boolean);
            return Promise.resolve({
              stdout: `${lines[lines.length - 1]}\n`,
              stderr: '',
              exitCode: 0,
            });
          }
          if (args[1].includes('find')) {
            return Promise.resolve({
              stdout: Object.keys(params.logs).join('\n'),
              stderr: '',
              exitCode: 0,
            });
          }
          return Promise.resolve({
            stdout: '',
            stderr: '',
            exitCode: params.configuredCheckExitCode,
          });
        },
      );
    };

    const runWithStuckIssue = async (
      comments: Comment[],
      thresholdForAutoReject: number,
    ) => {
      const stuckIssue = createMockIssue({
        url: issueUrl,
        status: 'Preparation',
      });
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues: [stuckIssue],
        cacheUsed: false,
      });
      mockIssueCommentRepository.getCommentsFromIssue.mockResolvedValue(
        comments,
      );
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "Take ownership of {URL}"',
        thresholdForAutoReject,
        awLogDirectoryPath: logDirectory,
        awLogStaleThresholdMinutes: 30,
        allowedIssueAuthors: ['bot', 'umino-bot'],
      });
    };

    it('leaves the issue in Preparation and writes no rejection while an aw launcher for the issue is alive waiting for admission', async () => {
      dispatchingRunner({
        configuredCheckExitCode: 1,
        processTable: `/bin/bash /home/user/git/secretary/machine/sk/aw ${issueUrl} general claude-opus-5-6\n`,
        logs: {
          [logFile('20261227_101814')]: `Dispatch started\n${refusedLine}\n`,
        },
      });

      await runWithStuckIssue([], 3);

      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('reverts to Awaiting Workspace without writing any rejection when the newest launch of the issue was refused', async () => {
      dispatchingRunner({
        configuredCheckExitCode: 1,
        processTable: '',
        logs: {
          [logFile('20261227_101814')]: `Dispatch started\n${refusedLine}\n`,
        },
      });

      await runWithStuckIssue([], 3);

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('1');
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('advances a finished-and-reported issue after its newest launch was refused', async () => {
      dispatchingRunner({
        configuredCheckExitCode: 1,
        processTable: '',
        logs: {
          [logFile('20261227_101814')]: `Dispatch started\n${refusedLine}\n`,
        },
      });
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
        createPassingPr(),
      ]);

      await runWithStuckIssue(
        [
          {
            author: 'bot',
            content: '```json\n{"nextStep": null}\n```',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        3,
      );

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ url: issueUrl }),
        '4',
      );
      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    });

    it('still moves a real orphan to Failed Preparation at the threshold when its newest launch ended with a finished worker', async () => {
      dispatchingRunner({
        configuredCheckExitCode: 1,
        processTable: '',
        logs: {
          [logFile('20261227_083111')]: `Dispatch started\n${finishedLine}\n`,
        },
      });
      const priorRejection = (content: string): Comment => ({
        author: 'umino-bot',
        content,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await runWithStuckIssue(
        [
          priorRejection('Auto Status Check: REJECTED\n- ORPHANED_PREPARATION'),
          priorRejection('Auto Status Check: REJECTED\n- ORPHANED_PREPARATION'),
        ],
        3,
      );

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        expect.objectContaining({ url: issueUrl }),
        '5',
      );
    });
  });

  describe('Failed Preparation recovery wiring', () => {
    const transitionComment =
      'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n\nFailed to pass the check automatically for 3 times';
    const runRecoveryCycle = async (issues: Issue[]) => {
      mockIssueRepository.getAllIssues.mockResolvedValue({
        project: mockProject,
        issues,
        cacheUsed: false,
      });
      mockLocalCommandRunner.runCommand.mockImplementation(
        async (program: string) =>
          program === 'ps'
            ? {
                stdout: `claude-agent ${issues.find((issue) => issue.status === 'Preparation')?.url ?? ''}`,
                stderr: '',
                exitCode: 0,
              }
            : {
                stdout: '',
                stderr: '',
                exitCode: 1,
              },
      );
      mockIssueCommentRepository.getCommentsFromIssue.mockImplementation(
        async (issue) =>
          issue.status === 'Failed Preparation'
            ? [
                {
                  author: 'bot',
                  content: transitionComment,
                  createdAt: new Date('2027-01-01T00:00:00Z'),
                  updatedAt: new Date('2027-01-01T00:00:00Z'),
                },
              ]
            : [],
      );
      return useCase.run({
        projectUrl: 'https://github.com/user/repo',
        preparationProcessCheckCommand: 'pgrep -fa "[c]laude-agent.*{URL}"',
        thresholdForAutoReject: 3,
        allowedIssueAuthors: ['bot'],
      });
    };

    it('returns a Failed Preparation issue to Awaiting Workspace during the orphaned revert run', async () => {
      const failedIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/20',
        number: 20,
        itemId: 'item-20',
        status: 'Failed Preparation',
        statusEnteredAt: new Date('2027-01-01T00:00:00Z'),
      });
      const workerIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/21',
        number: 21,
        itemId: 'item-21',
        status: 'Preparation',
        statusEnteredAt: new Date('2027-01-01T01:00:00Z'),
      });
      mockIssueRepository.get.mockResolvedValue({
        ...failedIssue,
        status: 'Failed Preparation',
      });

      await runRecoveryCycle([failedIssue, workerIssue]);

      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        failedIssue,
        '1',
      );
    });

    it('continues the recovery pass and aggregates a failed recovery update', async () => {
      const failedIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/20',
        number: 20,
        itemId: 'item-20',
        status: 'Failed Preparation',
        statusEnteredAt: new Date('2027-01-01T00:00:00Z'),
      });
      const recoveredIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/22',
        number: 22,
        itemId: 'item-22',
        status: 'Failed Preparation',
        statusEnteredAt: new Date('2027-01-01T00:00:00Z'),
      });
      const workerIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/21',
        number: 21,
        itemId: 'item-21',
        status: 'Preparation',
        statusEnteredAt: new Date('2027-01-01T01:00:00Z'),
      });
      const recoveryError = new Error('recovery update failed');
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) =>
        createMockIssue({
          url: issueUrl,
          status: 'Failed Preparation',
        }),
      );
      mockIssueRepository.updateStatus.mockImplementation(
        async (_project, issue) => {
          if (issue.url === failedIssue.url) {
            throw recoveryError;
          }
        },
      );

      await expect(
        runRecoveryCycle([failedIssue, recoveredIssue, workerIssue]),
      ).rejects.toMatchObject({
        errors: [recoveryError],
      });
      expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
        mockProject,
        recoveredIssue,
        '1',
      );
    });
  });
});
