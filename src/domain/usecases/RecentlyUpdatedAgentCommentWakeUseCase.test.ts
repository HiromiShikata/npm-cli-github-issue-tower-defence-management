import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { FieldOption, Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { AGENT_COMMENT_WAKE_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import {
  RecentComment,
  RecentlyUpdatedAgentCommentWakeUseCase,
  WaitingBoard,
} from './RecentlyUpdatedAgentCommentWakeUseCase';
import {
  AgentCommentWakeClaim,
  AgentCommentWakeLogRepository,
} from './adapter-interfaces/AgentCommentWakeLogRepository';

class TestRateLimitError extends Error {
  constructor(readonly resetAtMs: number | null) {
    super('rate limited');
  }
}

const OWNER_LOGIN = 'example-owner';
const REPOSITORY = 'example-org/example-repo';
const OTHER_REPOSITORY = 'example-org/other-repo';
const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const OTHER_ISSUE_URL = 'https://github.com/example-org/other-repo/issues/7';
const AWAITING_WORKSPACE_OPTION_ID = 'awaiting-workspace-option-id';
const NOW_MS = Date.parse('2026-12-29T02:00:00Z');
const STATUS_ENTERED_AT = new Date('2026-12-29T01:00:00Z');

const option = (id: string, name: string): FieldOption => ({
  id,
  name,
  color: 'GRAY',
  description: '',
});

const projectOf = (): Project => ({
  id: 'project-1',
  url: 'https://github.com/users/example-org/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: [
      option(AWAITING_WORKSPACE_OPTION_ID, AWAITING_WORKSPACE_STATUS_NAME),
      option('owner-id', AWAITING_OWNER_STATUS_NAME),
      option('todo-id', TODO_STATUS_NAME),
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});

const issueOf = (url: string, overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: REPOSITORY,
  number: Number(url.split('/').at(-1)),
  title: 'Ordinary task',
  state: 'OPEN',
  status: AWAITING_OWNER_STATUS_NAME,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url,
  assignees: [],
  labels: [],
  org: 'example-org',
  repo: url.split('/')[4],
  body: '',
  itemId: `item-${url.split('/').at(-1)}`,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-28T00:00:00Z'),
  author: OWNER_LOGIN,
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  statusEnteredAt: STATUS_ENTERED_AT,
  ...overrides,
});

const agentComment = (id: number, createdAt: Date): Comment => ({
  id: String(id),
  author: OWNER_LOGIN,
  content: 'From: :robot: developer (example-model)\n\nNew facts.',
  createdAt,
  updatedAt: createdAt,
});

const recentCommentOf = (
  issueUrl: string,
  secondsAgo: number,
): RecentComment => ({
  issueUrl,
  updatedAt: new Date(NOW_MS - secondsAgo * 1000),
});

const harnessOf = (params: {
  issues: Issue[];
  recentByRepository: Record<string, RecentComment[] | null | Error>;
  comments?: Record<string, Comment[]>;
  hasCache?: boolean;
  readBoardResults?: (WaitingBoard | null)[];
  failFirstStatusWrite?: boolean;
  failIssueReadUrls?: string[];
  issueReadErrors?: Record<string, Error>;
  commentReadErrors?: Record<string, Error>;
  wakeLog?: AgentCommentWakeLogRepository;
  nowMs?: () => number;
}) => {
  let readBoardCount = 0;
  let statusAttempts = 0;
  const issues = new Map(params.issues.map((issue) => [issue.url, issue]));
  const comments = new Map(Object.entries(params.comments ?? {}));
  const listedRepositories: string[] = [];
  const createdComments: { issueUrl: string; body: string }[] = [];
  const statusWrites: string[] = [];
  const logErrors: string[] = [];
  const getIssueByUrl = jest.fn(async (url: string) => {
    if (params.failIssueReadUrls?.includes(url))
      throw new Error('issue read failed');
    const error = params.issueReadErrors?.[url];
    if (error) {
      delete params.issueReadErrors?.[url];
      throw error;
    }
    return issues.get(url) ?? null;
  });
  const issueRepository: Pick<
    IssueRepository,
    | 'get'
    | 'getIssueByUrl'
    | 'updateStatus'
    | 'clearProjectField'
    | 'removeIssueFromProjectCache'
  > = {
    get: jest.fn(async (url: string) => issues.get(url) ?? null),
    getIssueByUrl,
    updateStatus: jest.fn(async (_project, issue: Issue) => {
      statusAttempts += 1;
      if (params.failFirstStatusWrite && statusAttempts === 1)
        throw new Error('status write failed');
      statusWrites.push(issue.url);
      issues.set(issue.url, {
        ...issue,
        status: AWAITING_WORKSPACE_STATUS_NAME,
      });
    }),
    clearProjectField: jest.fn(async () => undefined),
    removeIssueFromProjectCache: jest.fn(async () => undefined),
  };
  const issueCommentRepository: Pick<
    IssueCommentRepository,
    'getCommentsFromIssue' | 'createComment'
  > = {
    getCommentsFromIssue: jest.fn(async (issue: Issue) => {
      const error = params.commentReadErrors?.[issue.url];
      if (error) {
        delete params.commentReadErrors?.[issue.url];
        throw error;
      }
      return comments.get(issue.url) ?? [];
    }),
    createComment: jest.fn(async (issue: Issue, body: string) => {
      createdComments.push({ issueUrl: issue.url, body });
      const existing = comments.get(issue.url) ?? [];
      comments.set(issue.url, [
        ...existing,
        agentComment(existing.length + 1000, new Date(NOW_MS)),
      ]);
    }),
  };
  const dependencies = {
    readBoard: async () => {
      const configuredResult = params.readBoardResults?.[readBoardCount++];
      if (configuredResult !== undefined) return configuredResult;
      return params.hasCache === false
        ? null
        : { project: projectOf(), issues: [...issues.values()] };
    },
    listRecentComments: async (repository: string) => {
      listedRepositories.push(repository);
      const recent = params.recentByRepository[repository];
      if (recent instanceof Error) throw recent;
      return recent ?? null;
    },
    allowedIssueAuthors: [OWNER_LOGIN],
    issueRepository,
    issueCommentRepository,
    logError: (message: string) => logErrors.push(message),
    nowMs: params.nowMs ?? (() => NOW_MS),
    classifyReadFailure: (error: unknown) =>
      error instanceof TestRateLimitError
        ? { kind: 'rateLimited' as const, resetAtMs: error.resetAtMs }
        : { kind: 'other' as const },
    wakeLog: params.wakeLog,
  };
  const useCase = new RecentlyUpdatedAgentCommentWakeUseCase(dependencies);
  return {
    useCase,
    listedRepositories,
    createdComments,
    statusWrites,
    logErrors,
    getIssueByUrl,
  };
};

describe('RecentlyUpdatedAgentCommentWakeUseCase', () => {
  test('lists only the repositories that have an open item in a target status', async () => {
    const harness = harnessOf({
      issues: [
        issueOf(ISSUE_URL),
        issueOf(OTHER_ISSUE_URL, {
          nameWithOwner: OTHER_REPOSITORY,
          isClosed: true,
        }),
        issueOf('https://github.com/example-org/third-repo/issues/3', {
          nameWithOwner: 'example-org/third-repo',
          status: 'In Tmux by human',
        }),
      ],
      recentByRepository: {},
    });
    await harness.useCase.run();
    expect(harness.listedRepositories).toEqual([REPOSITORY]);
  });

  test('a 304 response wakes nothing', async () => {
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository: { [REPOSITORY]: null },
    });
    await harness.useCase.run();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);
    await harness.useCase.run();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);
    expect(harness.statusWrites).toEqual([]);
  });

  test('wakes an item in another repository of the board after an agent comment', async () => {
    const harness = harnessOf({
      issues: [
        issueOf(ISSUE_URL),
        issueOf(OTHER_ISSUE_URL, { nameWithOwner: OTHER_REPOSITORY }),
      ],
      recentByRepository: {
        [REPOSITORY]: [],
        [OTHER_REPOSITORY]: [recentCommentOf(OTHER_ISSUE_URL, 30)],
      },
      comments: {
        [OTHER_ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))],
      },
    });
    await harness.useCase.run();
    expect(harness.statusWrites).toEqual([OTHER_ISSUE_URL]);
    expect(harness.createdComments[0].body).toContain(
      AGENT_COMMENT_WAKE_COMMENT_HEAD,
    );
  });

  test('a meeting-titled issue is woken by an agent comment like any other issue', async () => {
    const harness = harnessOf({
      issues: [
        issueOf(ISSUE_URL, {
          title: '相手との面談の準備と記録: 初回',
          status: TODO_STATUS_NAME,
        }),
      ],
      recentByRepository: {
        [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
      },
      comments: { [ISSUE_URL]: [agentComment(9, new Date(NOW_MS - 30_000))] },
    });
    await harness.useCase.run();
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test('the first board-backed cycle wakes on a comment older than the lookback window', async () => {
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository: {
        [REPOSITORY]: [recentCommentOf(ISSUE_URL, 10 * 60)],
      },
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 10 * 60 * 1000))],
      },
    });
    await harness.useCase.run();
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test('only the first board-backed cycle scans comments omitted by the recent listing', async () => {
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository: { [REPOSITORY]: [] },
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 10 * 60 * 1000))],
      },
      readBoardResults: [
        { project: projectOf(), issues: [issueOf(ISSUE_URL)] },
        { project: projectOf(), issues: [issueOf(ISSUE_URL)] },
      ],
    });
    await harness.useCase.run();
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);

    await harness.useCase.run();

    expect(harness.statusWrites).toEqual([ISSUE_URL]);
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);
  });

  test('defers the first full scan until the first cycle that reads a board', async () => {
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository: { [REPOSITORY]: [] },
      comments: {
        [ISSUE_URL]: [agentComment(8, new Date(NOW_MS - 10 * 60 * 1000))],
      },
      readBoardResults: [
        null,
        { project: projectOf(), issues: [issueOf(ISSUE_URL)] },
      ],
    });

    await harness.useCase.run();
    await harness.useCase.run();

    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test('a wake that fails is retried on the next cycle even though the comment is older than the watermark', async () => {
    const recentByRepository: Record<string, RecentComment[] | null | Error> = {
      [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
    };
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository,
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))],
      },
      failFirstStatusWrite: true,
    });
    await expect(harness.useCase.run()).rejects.toThrow();
    expect(harness.statusWrites).toEqual([]);
    recentByRepository[REPOSITORY] = [];
    await harness.useCase.run();
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test('an issue that cannot be read is logged and does not stop the other issues', async () => {
    const harness = harnessOf({
      issues: [
        issueOf(ISSUE_URL),
        issueOf(OTHER_ISSUE_URL, { nameWithOwner: OTHER_REPOSITORY }),
      ],
      recentByRepository: {
        [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
        [OTHER_REPOSITORY]: [recentCommentOf(OTHER_ISSUE_URL, 30)],
      },
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))],
        [OTHER_ISSUE_URL]: [agentComment(8, new Date(NOW_MS - 30_000))],
      },
      failIssueReadUrls: [ISSUE_URL],
    });
    await harness.useCase.run();
    expect(harness.logErrors).toHaveLength(1);
    expect(harness.logErrors[0]).toContain(ISSUE_URL);
    expect(harness.statusWrites).toEqual([OTHER_ISSUE_URL]);
  });

  test('one failing repository is logged and does not stop the others', async () => {
    const harness = harnessOf({
      issues: [
        issueOf(ISSUE_URL),
        issueOf(OTHER_ISSUE_URL, { nameWithOwner: OTHER_REPOSITORY }),
      ],
      recentByRepository: {
        [REPOSITORY]: new Error('HTTP 502'),
        [OTHER_REPOSITORY]: [recentCommentOf(OTHER_ISSUE_URL, 30)],
      },
      comments: {
        [OTHER_ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))],
      },
    });
    await harness.useCase.run();
    expect(harness.logErrors).toHaveLength(1);
    expect(harness.logErrors[0]).toContain(REPOSITORY);
    expect(harness.logErrors[0]).toContain('HTTP 502');
    expect(harness.statusWrites).toEqual([OTHER_ISSUE_URL]);
  });

  test('does not list anything when the board has no cache yet', async () => {
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository: { [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)] },
      hasCache: false,
    });
    await harness.useCase.run();
    expect(harness.listedRepositories).toEqual([]);
    expect(harness.statusWrites).toEqual([]);
  });

  const rateLimitedUntil = (
    retryAtMs: number,
    nowMs: () => number,
  ): AgentCommentWakeLogRepository => ({
    claimWake: async (): Promise<AgentCommentWakeClaim> =>
      nowMs() < retryAtMs
        ? { kind: 'rateLimited', retryAtMs }
        : { kind: 'claimed' },
    releaseWake: async () => undefined,
  });

  test('a rate limited issue is processed again, without a new comment, only once its retry time has passed', async () => {
    const retryAtMs = NOW_MS + 20 * 60 * 1000;
    let currentMs = NOW_MS;
    const recentByRepository: Record<string, RecentComment[] | null | Error> = {
      [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
    };
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository,
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))],
      },
      wakeLog: rateLimitedUntil(retryAtMs, () => currentMs),
      nowMs: () => currentMs,
    });
    await harness.useCase.run();
    expect(harness.statusWrites).toEqual([]);
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);

    recentByRepository[REPOSITORY] = [];
    currentMs = retryAtMs - 1;
    await harness.useCase.run();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);
    expect(harness.statusWrites).toEqual([]);

    currentMs = retryAtMs + 1;
    await harness.useCase.run();
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test.each([
    {
      name: 'a rate limited comment read waits for its reset time',
      error: new TestRateLimitError(NOW_MS + 10 * 60 * 1000),
      retryAtMs: NOW_MS + 10 * 60 * 1000,
    },
    {
      name: 'a rate limited comment read without a reset waits one minute',
      error: new TestRateLimitError(null),
      retryAtMs: NOW_MS + 60 * 1000,
    },
  ])('$name', async ({ error, retryAtMs }) => {
    let currentMs = NOW_MS;
    const recentByRepository: Record<string, RecentComment[] | null | Error> = {
      [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
    };
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository,
      comments: { [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))] },
      commentReadErrors: { [ISSUE_URL]: error },
      nowMs: () => currentMs,
    });

    await expect(harness.useCase.run()).rejects.toThrow();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);
    expect(harness.statusWrites).toEqual([]);

    recentByRepository[REPOSITORY] = [];
    currentMs = retryAtMs - 1;
    await harness.useCase.run().catch(() => undefined);
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);
    expect(harness.statusWrites).toEqual([]);

    currentMs = retryAtMs;
    await harness.useCase.run();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(2);
    expect(harness.createdComments).toHaveLength(1);
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test('processes a successfully read waiting issue in the cycle of a rate limited comment read', async () => {
    const recentByRepository: Record<string, RecentComment[] | null | Error> = {
      [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
      [OTHER_REPOSITORY]: [recentCommentOf(OTHER_ISSUE_URL, 30)],
    };
    const harness = harnessOf({
      issues: [
        issueOf(ISSUE_URL),
        issueOf(OTHER_ISSUE_URL, { nameWithOwner: OTHER_REPOSITORY }),
      ],
      recentByRepository,
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))],
        [OTHER_ISSUE_URL]: [agentComment(8, new Date(NOW_MS - 30_000))],
      },
      commentReadErrors: {
        [ISSUE_URL]: new TestRateLimitError(NOW_MS + 10 * 60 * 1000),
      },
    });

    await expect(harness.useCase.run()).rejects.toThrow();
    expect(harness.createdComments).toHaveLength(1);
    expect(harness.createdComments[0].issueUrl).toBe(OTHER_ISSUE_URL);
    expect(harness.statusWrites).toEqual([OTHER_ISSUE_URL]);
  });

  test('a rate limited issue read waits for its reset time', async () => {
    const resetAtMs = NOW_MS + 10 * 60 * 1000;
    let currentMs = NOW_MS;
    const recentByRepository: Record<string, RecentComment[] | null | Error> = {
      [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
    };
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository,
      comments: { [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))] },
      issueReadErrors: {
        [ISSUE_URL]: new TestRateLimitError(resetAtMs),
      },
      nowMs: () => currentMs,
    });

    await harness.useCase.run();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);

    recentByRepository[REPOSITORY] = [];
    currentMs = resetAtMs - 1;
    await harness.useCase.run();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);

    currentMs = resetAtMs;
    await harness.useCase.run();
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(2);
    expect(harness.createdComments).toHaveLength(1);
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test('a rate limited issue read whose reset time has passed retries in the next cycle', async () => {
    const harness = harnessOf({
      issues: [issueOf(ISSUE_URL)],
      recentByRepository: {
        [REPOSITORY]: [recentCommentOf(ISSUE_URL, 30)],
      },
      comments: { [ISSUE_URL]: [agentComment(7, new Date(NOW_MS - 30_000))] },
      issueReadErrors: {
        [ISSUE_URL]: new TestRateLimitError(NOW_MS - 1),
      },
    });

    await harness.useCase.run();
    await harness.useCase.run();

    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(2);
    expect(harness.createdComments).toHaveLength(1);
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });
});
