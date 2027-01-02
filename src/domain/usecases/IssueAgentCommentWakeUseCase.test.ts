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
import { AgentCommentWakeClaim } from './adapter-interfaces/AgentCommentWakeLogRepository';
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

  it('logs the issue URL and does not wake an issue whose Status entry time is unknown', async () => {
    const issue = createIssue({ statusEnteredAt: undefined });
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('503')];
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await useCase.run({
        project: createProject(),
        issues: [issue],
        allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
      });

      expect(mockIssueCommentRepository.createComment).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(ISSUE_URL));
    } finally {
      warn.mockRestore();
    }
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

  it('does not wake an Awaiting Owner issue whose author is outside allowedIssueAuthors, even after a fresh agent comment, and wakes the same issue when its author is allowed', async () => {
    commentsByIssueUrl[ISSUE_URL] = [agentCommentAfterStatusEntry('509')];

    await useCase.run({
      project: createProject(),
      issues: [
        createIssue({
          status: AWAITING_OWNER_STATUS_NAME,
          author: 'not-allowed-user',
        }),
      ],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });
    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();

    mockIssueRepository.get.mockResolvedValue(
      createIssue({ status: AWAITING_OWNER_STATUS_NAME, author: OWNER_LOGIN }),
    );
    await useCase.run({
      project: createProject(),
      issues: [
        createIssue({
          status: AWAITING_OWNER_STATUS_NAME,
          author: OWNER_LOGIN,
        }),
      ],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });
    expect(mockIssueRepository.updateStatus).toHaveBeenCalledTimes(1);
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
      createComment: jest
        .fn<Promise<void>, [Issue, string]>()
        .mockResolvedValue(undefined),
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

  it('does not wake on the worker own report posted before the Status was entered', async () => {
    const { issueRepository, issueCommentRepository, useCase } = build();
    issueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createComment({
        id: '601',
        content:
          'From: :robot: general (example-model)\n\n```json\n{"status":"done"}\n```',
        createdAt: at(-1),
      }),
    ]);

    await useCase.run({
      project: createProject(),
      issues: [createIssue({ agent: 'general' })],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(issueCommentRepository.createComment).not.toHaveBeenCalled();
  });

  it('wakes on a same-named agent result JSON comment posted after the Status was entered', async () => {
    const { issueRepository, issueCommentRepository, useCase } = build();
    issueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createComment({
        id: '603',
        content:
          'From: :robot: general (example-model)\n\n```json\n{"status":"done"}\n```',
        createdAt: at(5),
      }),
    ]);

    await useCase.run({
      project: createProject(),
      issues: [createIssue({ agent: 'general' })],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });

    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
  });

  it('does not wake again on the wake notice the use case itself posted', async () => {
    const { issueRepository, issueCommentRepository, useCase } = build();
    issueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createComment({ id: '604', content: AGENT_REPORT, createdAt: at(5) }),
    ]);
    await useCase.run({
      project: createProject(),
      issues: [createIssue()],
      allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
    });
    const postedNotice: unknown =
      issueCommentRepository.createComment.mock.calls[0][1];
    if (typeof postedNotice !== 'string') throw new Error('no wake notice');
    expect(postedNotice).toContain(
      'Woken to re-evaluate the Status because an agent commented',
    );
    issueRepository.updateStatus.mockClear();
    issueCommentRepository.createComment.mockClear();
    issueCommentRepository.getCommentsFromIssue.mockResolvedValue([
      createComment({ id: '605', content: postedNotice, createdAt: at(5) }),
    ]);

    await useCase.run({
      project: createProject(),
      issues: [createIssue()],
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

describe('IssueAgentCommentWakeUseCase wake claim', () => {
  const NOW_MS = Date.parse('2026-12-29T12:00:00Z');
  const RETRY_AT_MS = NOW_MS + 30 * 60_000;

  const build = (claim: AgentCommentWakeClaim) => {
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
      claimWake: jest
        .fn<
          Promise<AgentCommentWakeClaim>,
          [{ issueUrl: string; commentKey: string; atMs: number }]
        >()
        .mockResolvedValue(claim),
      releaseWake: jest
        .fn<Promise<void>, [{ issueUrl: string; commentKey: string }]>()
        .mockResolvedValue(undefined),
    };
    const onRateLimited = jest.fn<
      void,
      [{ issueUrl: string; retryAtMs: number }]
    >();
    const dependencies = {
      issueRepository,
      issueCommentRepository,
      wakeLog,
      nowMs: () => NOW_MS,
      onRateLimited,
    };
    const useCase = new IssueAgentCommentWakeUseCase(dependencies);
    const run = () =>
      useCase.run({
        project: createProject(),
        issues: [createIssue()],
        allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
      });
    return {
      issueRepository,
      issueCommentRepository,
      wakeLog,
      onRateLimited,
      run,
    };
  };

  it('claims the wake before changing the Status and keeps the claim', async () => {
    const { issueRepository, wakeLog, onRateLimited, run } = build({
      kind: 'claimed',
    });

    await expect(run()).resolves.toBeUndefined();

    expect(onRateLimited).not.toHaveBeenCalled();

    const anyCommentKey: unknown = expect.any(String);
    expect(wakeLog.claimWake).toHaveBeenCalledWith({
      issueUrl: ISSUE_URL,
      commentKey: anyCommentKey,
      atMs: NOW_MS,
    });
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(wakeLog.claimWake.mock.invocationCallOrder[0]).toBeLessThan(
      issueRepository.updateStatus.mock.invocationCallOrder[0],
    );
    expect(wakeLog.releaseWake).not.toHaveBeenCalled();
  });

  it('does not wake on a comment already claimed', async () => {
    const { issueRepository, issueCommentRepository, onRateLimited, run } =
      build({
        kind: 'alreadyClaimed',
      });

    await expect(run()).resolves.toBeUndefined();

    expect(onRateLimited).not.toHaveBeenCalled();

    expect(issueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('does not wake a rate limited issue and reports when to retry it', async () => {
    const { issueRepository, issueCommentRepository, onRateLimited, run } =
      build({
        kind: 'rateLimited',
        retryAtMs: RETRY_AT_MS,
      });

    await expect(run()).resolves.toBeUndefined();

    expect(onRateLimited).toHaveBeenCalledTimes(1);
    expect(onRateLimited).toHaveBeenCalledWith({
      issueUrl: ISSUE_URL,
      retryAtMs: RETRY_AT_MS,
    });

    expect(issueCommentRepository.createComment).not.toHaveBeenCalled();
    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('releases the claim when the Status update fails', async () => {
    const { issueRepository, wakeLog, run } = build({ kind: 'claimed' });
    issueRepository.updateStatus.mockRejectedValue(
      new Error('status write failed'),
    );

    await expect(run()).rejects.toThrow(/status write failed/);

    expect(wakeLog.releaseWake).toHaveBeenCalledWith({
      issueUrl: ISSUE_URL,
      commentKey: wakeLog.claimWake.mock.calls[0][0].commentKey,
    });
  });
});

describe('IssueAgentCommentWakeUseCase candidate failure report', () => {
  it('reports the failed candidate with its error before the aggregate error is thrown', async () => {
    const readFailure = new Error('comment read refused');
    const onCandidateFailed = jest.fn<
      void,
      [{ issueUrl: string; error: unknown }]
    >();
    const useCase = new IssueAgentCommentWakeUseCase({
      issueRepository: {
        get: jest
          .fn()
          .mockImplementation((url: string) =>
            Promise.resolve(createIssue({ url })),
          ),
        removeIssueFromProjectCache: jest.fn().mockResolvedValue(undefined),
        updateStatus: jest.fn().mockResolvedValue(undefined),
        clearProjectField: jest.fn().mockResolvedValue(undefined),
      },
      issueCommentRepository: {
        getCommentsFromIssue: jest.fn().mockRejectedValue(readFailure),
        createComment: jest.fn().mockResolvedValue(undefined),
      },
      nowMs: () => Date.parse('2026-12-29T12:00:00Z'),
      onCandidateFailed,
    });

    await expect(
      useCase.run({
        project: createProject(),
        issues: [createIssue()],
        allowedIssueAuthors: ALLOWED_ISSUE_AUTHORS,
      }),
    ).rejects.toThrow(/failed to wake 1 issue/);
    expect(onCandidateFailed).toHaveBeenCalledTimes(1);
    expect(onCandidateFailed).toHaveBeenCalledWith({
      issueUrl: ISSUE_URL,
      error: readFailure,
    });
  });
});
