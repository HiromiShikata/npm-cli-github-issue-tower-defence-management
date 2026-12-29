import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { FieldOption, Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';
import { IssueAgentCommentWakeUseCase } from './IssueAgentCommentWakeUseCase';
import {
  AGENT_COMMENT_WAKE_COMMENT_HEAD,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';

const OWNER_LOGIN = 'HiromiShikata';
const ALLOWED_ISSUE_AUTHORS = [OWNER_LOGIN];
const AWAITING_WORKSPACE_OPTION_ID = 'awaiting-workspace-option-id';
const AWAITING_QUALITY_CHECK_NAME = 'Awaiting Quality Check';
const STATUS_ENTERED_AT = new Date('2026-12-05T18:00:00Z');
const at = (minutes: number): Date =>
  new Date(STATUS_ENTERED_AT.getTime() + minutes * 60_000);
const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const AGENT_REPORT = 'From: :robot: reviewer (example-model)\n\nNew facts.';

const option = (id: string, name: string): FieldOption => ({
  id,
  name,
  color: 'GRAY',
  description: '',
});

const createProject = (
  statusNames: string[] = [
    AWAITING_WORKSPACE_STATUS_NAME,
    AWAITING_OWNER_STATUS_NAME,
    TODO_STATUS_NAME,
  ],
  overrides: Partial<Project> = {},
): Project => ({
  id: 'project-1',
  url: 'https://github.com/users/example-org/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: statusNames.map((name) =>
      name === AWAITING_WORKSPACE_STATUS_NAME
        ? option(AWAITING_WORKSPACE_OPTION_ID, name)
        : option(`${name}-id`, name),
    ),
  },
  nextActionDate: { name: 'Next Action Date', fieldId: 'date-field-id' },
  nextActionHour: {
    name: 'Next Action Hour',
    fieldId: 'hour-field-id',
    options: [],
  },
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  ...overrides,
});

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'example-org/example-repo',
  number: 1,
  title: 'Ordinary task',
  state: 'OPEN',
  status: TODO_STATUS_NAME,
  story: null,
  nextActionDate: at(-60),
  nextActionHour: 9,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: ISSUE_URL,
  assignees: [OWNER_LOGIN],
  labels: [],
  org: 'example-org',
  repo: 'example-repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  author: OWNER_LOGIN,
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'developer',
  stateReason: null,
  statusEnteredAt: STATUS_ENTERED_AT,
  ...overrides,
});

const createComment = (params: {
  id: string;
  author?: string;
  content: string;
  createdAt: Date;
}): Comment => ({
  id: params.id,
  author: params.author ?? OWNER_LOGIN,
  content: params.content,
  createdAt: params.createdAt,
  updatedAt: params.createdAt,
});

describe('IssueAgentCommentWakeUseCase', () => {
  let commentsByIssueUrl: Record<string, Comment[]>;
  let mockIssueRepository: {
    get: jest.Mock;
    removeIssueFromProjectCache: jest.Mock;
    updateStatus: jest.Mock<Promise<void>, [Project, Issue, string]>;
    clearProjectField: jest.Mock;
  };
  let mockIssueCommentRepository: {
    getCommentsFromIssue: jest.Mock;
    createComment: jest.Mock<Promise<void>, [Issue, string]>;
  };
  let useCase: IssueAgentCommentWakeUseCase;

  beforeEach(() => {
    jest.resetAllMocks();
    commentsByIssueUrl = {};
    mockIssueRepository = {
      get: jest
        .fn()
        .mockImplementation((issueUrl: string) =>
          Promise.resolve(createIssue({ url: issueUrl })),
        ),
      removeIssueFromProjectCache: jest.fn().mockResolvedValue(undefined),
      updateStatus: jest
        .fn<Promise<void>, [Project, Issue, string]>()
        .mockResolvedValue(undefined),
      clearProjectField: jest.fn().mockResolvedValue(undefined),
    };
    mockIssueCommentRepository = {
      getCommentsFromIssue: jest
        .fn()
        .mockImplementation((issue: Issue) =>
          Promise.resolve(commentsByIssueUrl[issue.url] ?? []),
        ),
      createComment: jest
        .fn<Promise<void>, [Issue, string]>()
        .mockResolvedValue(undefined),
    };
    useCase = new IssueAgentCommentWakeUseCase({
      issueRepository: mockIssueRepository,
      issueCommentRepository: mockIssueCommentRepository,
    });
  });

  const agentCommentAfterStatusEntry = (id: string): Comment =>
    createComment({ id, content: AGENT_REPORT, createdAt: at(5) });

  it('posts one reason comment naming the triggering comment, clears Next Action fields, then sets Awaiting Workspace', async () => {
    const issue = createIssue();
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('501')];

    await useCase.run({
      project: createProject(),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(mockIssueCommentRepository.createComment).toHaveBeenCalledTimes(1);
    const [commentedIssue, commentBody] =
      mockIssueCommentRepository.createComment.mock.calls[0];
    expect(commentedIssue.url).toBe(ISSUE_URL);
    expect(commentBody).toContain(AGENT_COMMENT_WAKE_COMMENT_HEAD);
    expect(commentBody).toContain(`${ISSUE_URL}#issuecomment-501`);
    expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
      [expect.anything(), 'date-field-id', expect.anything()],
      [expect.anything(), 'hour-field-id', expect.anything()],
    ]);
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      AWAITING_WORKSPACE_OPTION_ID,
    );
    const commentOrder =
      mockIssueCommentRepository.createComment.mock.invocationCallOrder[0];
    const statusOrder =
      mockIssueRepository.updateStatus.mock.invocationCallOrder[0];
    expect(commentOrder).toBeLessThan(statusOrder);
  });

  it('clears only the Next Action fields that the live issue holds', async () => {
    const issue = createIssue({ nextActionHour: null });
    mockIssueRepository.get.mockResolvedValue(issue);
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('502')];

    await useCase.run({
      project: createProject(),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
      [expect.anything(), 'date-field-id', expect.anything()],
    ]);
  });

  it.each([
    { status: AWAITING_QUALITY_CHECK_NAME },
    { status: IN_TMUX_STATUS_NAME },
    { status: AWAITING_WORKSPACE_STATUS_NAME },
  ])('does nothing for an issue in $status', async ({ status }) => {
    const issue = createIssue({ status });
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('503')];

    await useCase.run({
      project: createProject(),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(
      mockIssueCommentRepository.getCommentsFromIssue,
    ).not.toHaveBeenCalled();
    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('wakes an Awaiting Quality Check issue only when the board has that option', async () => {
    const issue = createIssue({ status: AWAITING_QUALITY_CHECK_NAME });
    mockIssueRepository.get.mockResolvedValue(issue);
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('504')];

    await useCase.run({
      project: createProject([
        AWAITING_WORKSPACE_STATUS_NAME,
        AWAITING_QUALITY_CHECK_NAME,
      ]),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);

    mockIssueRepository.updateStatus.mockClear();
    mockIssueCommentRepository.createComment.mockClear();

    await useCase.run({
      project: createProject([
        AWAITING_WORKSPACE_STATUS_NAME,
        TODO_STATUS_NAME,
      ]),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('does not post a second reason comment for a trigger already named, but still sets Awaiting Workspace', async () => {
    const issue = createIssue();
    commentsByIssueUrl[ISSUE_URL] = [
      agentCommentAfterStatusEntry('505'),
      createComment({
        id: '900',
        author: 'tdpm-bot',
        content: `${AGENT_COMMENT_WAKE_COMMENT_HEAD}\n\n- ${ISSUE_URL}#issuecomment-505`,
        createdAt: at(6),
      }),
    ];

    await useCase.run({
      project: createProject(),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
  });

  it('does not wake an issue whose live Status changed since the snapshot', async () => {
    const issue = createIssue();
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('506')];
    mockIssueRepository.get.mockResolvedValue(
      createIssue({ status: AWAITING_OWNER_STATUS_NAME }),
    );

    await useCase.run({
      project: createProject(),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(mockIssueRepository.clearProjectField).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('skips without an error when the project item no longer exists', async () => {
    const issue = createIssue();
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('507')];
    mockIssueRepository.updateStatus.mockRejectedValue(
      new StaleProjectItemError('item-1'),
    );

    await expect(
      useCase.run({
        project: createProject(),
        issues: [issue],
        allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
      }),
    ).resolves.toBeUndefined();
  });

  it('keeps processing other issues and then throws every collected failure', async () => {
    const failingIssue = createIssue({
      url: 'https://github.com/example-org/example-repo/issues/2',
      number: 2,
      itemId: 'item-2',
    });
    const wakingIssue = createIssue();
    commentsByIssueUrl[failingIssue.url] = [
      createComment({
        id: '601',
        content: AGENT_REPORT,
        createdAt: at(5),
      }),
    ];
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('602')];
    mockIssueCommentRepository.createComment.mockImplementation(
      (issue: Issue) =>
        issue.url === failingIssue.url
          ? Promise.reject(new Error('comment write rejected'))
          : Promise.resolve(undefined),
    );

    await expect(
      useCase.run({
        project: createProject(),
        issues: [failingIssue, wakingIssue],
        allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
      }),
    ).rejects.toThrow(/comment write rejected/);

    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1].url).toBe(
      ISSUE_URL,
    );
  });

  it('does nothing when the Awaiting Workspace option is missing or no author is allowed', async () => {
    const issue = createIssue();
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('508')];

    await useCase.run({
      project: createProject([AWAITING_OWNER_STATUS_NAME, TODO_STATUS_NAME]),
      issues: [issue],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });
    await useCase.run({
      project: createProject(),
      issues: [issue],
      allowedIssueAuthors: null,
    });

    expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
  });
});

describe('IssueAgentCommentWakeUseCase trigger exclusions', () => {
  const build = () => {
    const issueRepository = {
      get: jest
        .fn()
        .mockImplementation((url: string) =>
          Promise.resolve(createIssue({ url })),
        ),
      removeIssueFromProjectCache: jest.fn().mockResolvedValue(undefined),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      clearProjectField: jest.fn().mockResolvedValue(undefined),
    };
    const issueCommentRepository = {
      getCommentsFromIssue: jest.fn(),
      createComment: jest.fn().mockResolvedValue(undefined),
    };
    return {
      issueRepository,
      issueCommentRepository,
      useCase: new IssueAgentCommentWakeUseCase({
        issueRepository,
        issueCommentRepository,
      }),
    };
  };

  it('does not wake on a report written by the issue’s assigned worker', async () => {
    const { issueRepository, issueCommentRepository, useCase } = build();
    issueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createComment({
        id: '601',
        content:
          'From: :robot: developer (example-model)\n\nRecorded the owner ok.',
        createdAt: at(5),
      }),
    ]);

    await useCase.run({
      project: createProject(),
      issues: [createIssue({ agent: 'developer' })],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(issueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('does not wake on an automated TDPM notice', async () => {
    const { issueRepository, issueCommentRepository, useCase } = build();
    issueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createComment({
        id: '602',
        content: `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n\n\`\`\`json\n{"status":"done"}\n\`\`\``,
        createdAt: at(5),
      }),
    ]);

    await useCase.run({
      project: createProject(),
      issues: [createIssue({ agent: 'developer' })],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
  });
});

describe('IssueAgentCommentWakeUseCase wake rate limit', () => {
  const NOW_MS = Date.parse('2026-12-29T12:00:00Z');
  const MINUTE_MS = 60_000;

  const build = (recentWakeTimesMs: number[]) => {
    const issueRepository = {
      get: jest
        .fn()
        .mockImplementation((url: string) =>
          Promise.resolve(createIssue({ url })),
        ),
      removeIssueFromProjectCache: jest.fn().mockResolvedValue(undefined),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      clearProjectField: jest.fn().mockResolvedValue(undefined),
    };
    const issueCommentRepository = {
      getCommentsFromIssue: jest.fn().mockResolvedValue([
        createComment({
          id: '701',
          content: AGENT_REPORT,
          createdAt: at(5),
        }),
      ]),
      createComment: jest.fn().mockResolvedValue(undefined),
    };
    const wakeLog = {
      recentWakeTimesMs: jest.fn().mockResolvedValue(recentWakeTimesMs),
      recordWake: jest.fn().mockResolvedValue(undefined),
    };
    const useCase = new IssueAgentCommentWakeUseCase({
      issueRepository,
      issueCommentRepository,
      wakeLog,
      nowMs: () => NOW_MS,
    });
    return { issueRepository, issueCommentRepository, wakeLog, useCase };
  };

  it('wakes and records the wake while fewer than two wakes are in the last 60 minutes', async () => {
    const { issueRepository, wakeLog, useCase } = build([
      NOW_MS - 10 * MINUTE_MS,
    ]);

    await useCase.run({
      project: createProject(),
      issues: [createIssue()],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(wakeLog.recentWakeTimesMs).toHaveBeenCalledWith(
      ISSUE_URL,
      NOW_MS - 60 * MINUTE_MS,
    );
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(wakeLog.recordWake).toHaveBeenCalledWith(ISSUE_URL, NOW_MS);
  });

  it('does not wake a third time within 60 minutes', async () => {
    const { issueRepository, issueCommentRepository, wakeLog, useCase } = build(
      [NOW_MS - 30 * MINUTE_MS, NOW_MS - 10 * MINUTE_MS],
    );

    await useCase.run({
      project: createProject(),
      issues: [createIssue()],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(issueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(wakeLog.recordWake).not.toHaveBeenCalled();
  });
});
