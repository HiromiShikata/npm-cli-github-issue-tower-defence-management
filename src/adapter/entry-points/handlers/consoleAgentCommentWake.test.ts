import { Comment } from '../../../domain/entities/Comment';
import { Issue } from '../../../domain/entities/Issue';
import { FieldOption, Project } from '../../../domain/entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../../../domain/entities/WorkflowStatus';
import {
  AgentCommentWakeClaim,
  AgentCommentWakeLogRepository,
} from '../../../domain/usecases/adapter-interfaces/AgentCommentWakeLogRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  ConsoleAgentCommentWakeProject,
  startConsoleAgentCommentWake,
} from './consoleAgentCommentWake';

const OWNER_LOGIN = 'example-owner';
const REPOSITORY = 'example-org/example-repo';
const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const AWAITING_WORKSPACE_OPTION_ID = 'awaiting-workspace-option-id';
const NOW_MS = Date.parse('2026-12-29T02:00:00Z');
const STATUS_ENTERED_AT = new Date('2026-12-29T01:00:00Z');
const RESULT_JSON_REPORT =
  'From: :robot: general (example-model)\n\nRecorded new facts.\n\n```json\n{"status":"done"}\n```';

const option = (id: string, name: string): FieldOption => ({
  id,
  name,
  color: 'GRAY',
  description: '',
});

const PROJECT: Project = {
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
};

const issueOf = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: REPOSITORY,
  number: 1,
  title: '面談の準備と記録: 例の相手',
  state: 'OPEN',
  status: AWAITING_OWNER_STATUS_NAME,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: ISSUE_URL,
  assignees: [],
  labels: [],
  org: 'example-org',
  repo: 'example-repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-28T00:00:00Z'),
  author: OWNER_LOGIN,
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'general',
  stateReason: null,
  statusEnteredAt: STATUS_ENTERED_AT,
  ...overrides,
});

const commentOf = (createdAt: Date): Comment => ({
  id: '7',
  author: OWNER_LOGIN,
  content: RESULT_JSON_REPORT,
  createdAt,
  updatedAt: createdAt,
});

const inMemoryWakeLog = (): AgentCommentWakeLogRepository => {
  const claimed = new Set<string>();
  return {
    claimWake: async ({
      issueUrl,
      commentKey,
    }): Promise<AgentCommentWakeClaim> => {
      const key = `${issueUrl} ${commentKey}`;
      if (claimed.has(key)) return { kind: 'alreadyClaimed' };
      claimed.add(key);
      return { kind: 'claimed' };
    },
    releaseWake: async ({ issueUrl, commentKey }) => {
      claimed.delete(`${issueUrl} ${commentKey}`);
    },
  };
};

const projectHarnessOf = (params: {
  issue: Issue;
  commentCreatedAt?: Date;
}) => {
  const comment = commentOf(params.commentCreatedAt ?? new Date(NOW_MS));
  const statusWrites: string[] = [];
  const readBoard = jest.fn(async () => ({
    project: PROJECT,
    issues: [params.issue],
  }));
  const project: ConsoleAgentCommentWakeProject = {
    projectName: 'example',
    readBoard,
    listRecentComments: async () => [
      { issueUrl: params.issue.url, updatedAt: comment.updatedAt },
    ],
    allowedIssueAuthors: [OWNER_LOGIN],
    issueRepository: {
      get: async () => params.issue,
      getIssueByUrl: async () => params.issue,
      updateStatus: async (_project, issue, statusId) => {
        statusWrites.push(`${issue.url} ${statusId}`);
      },
      clearProjectField: async () => undefined,
      removeIssueFromProjectCache: async () => undefined,
    },
    issueCommentRepository: {
      getCommentsFromIssue: async () => [comment],
      createComment: async () => undefined,
    },
  };
  return { project, readBoard, statusWrites };
};

describe('startConsoleAgentCommentWake', () => {
  let stop: (() => Promise<void>) | null = null;
  const logErrors: string[] = [];

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW_MS });
    logErrors.length = 0;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    await stop?.();
    stop = null;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const start = (projects: ConsoleAgentCommentWakeProject[]) => {
    stop = startConsoleAgentCommentWake({
      projects,
      wakeLog: inMemoryWakeLog(),
      logError: (message) => logErrors.push(message),
      nowMs: () => Date.now(),
    });
  };

  it('moves an issue to Awaiting Workspace within 60 seconds and does not wake twice on the same comment', async () => {
    const harness = projectHarnessOf({ issue: issueOf() });
    start([harness.project]);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(harness.statusWrites).toEqual([
      `${ISSUE_URL} ${AWAITING_WORKSPACE_OPTION_ID}`,
    ]);

    await jest.advanceTimersByTimeAsync(3 * 60_000);
    expect(harness.statusWrites).toHaveLength(1);
    expect(logErrors).toEqual([]);
  });

  it.each([
    { name: 'in In Tmux by human', issue: { status: IN_TMUX_STATUS_NAME } },
    {
      name: 'with a Depended Issue URL',
      issue: {
        dependedIssueUrls: [
          'https://github.com/example-org/example-repo/issues/2',
        ],
      },
    },
    {
      name: 'whose only report was posted before the Status was entered',
      issue: { statusEnteredAt: new Date(NOW_MS + 1000) },
    },
  ])('does not wake an issue $name', async ({ issue }) => {
    const harness = projectHarnessOf({ issue: issueOf(issue) });
    start([harness.project]);

    await jest.advanceTimersByTimeAsync(2 * 60_000);

    expect(harness.statusWrites).toEqual([]);
  });

  it('does not read an issue again before the reset time of its rate limited comment read', async () => {
    const harness = projectHarnessOf({ issue: issueOf() });
    const getCommentsFromIssue = jest
      .fn()
      .mockRejectedValueOnce(
        new GitHubRateLimitError(
          'rate limited',
          new Date(NOW_MS + 10 * 60_000).toISOString(),
        ),
      )
      .mockResolvedValue([commentOf(new Date(NOW_MS))]);
    harness.project.issueCommentRepository.getCommentsFromIssue =
      getCommentsFromIssue;
    start([harness.project]);

    await jest.advanceTimersByTimeAsync(5 * 60_000);

    expect(getCommentsFromIssue).toHaveBeenCalledTimes(1);
  });

  it('checks immediately and every 30 seconds by default until stopped', async () => {
    const harness = projectHarnessOf({ issue: issueOf() });
    start([harness.project]);

    expect(harness.readBoard).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(29_999);
    expect(harness.readBoard).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(harness.readBoard).toHaveBeenCalledTimes(2);

    await stop?.();
    stop = null;
    await jest.advanceTimersByTimeAsync(2 * 60_000);
    expect(harness.readBoard).toHaveBeenCalledTimes(2);
  });

  it('logs the failure of one project and still wakes the others', async () => {
    const failing = projectHarnessOf({ issue: issueOf() });
    const working = projectHarnessOf({ issue: issueOf() });
    failing.readBoard.mockRejectedValue(new Error('board read failed'));
    start([
      { ...failing.project, projectName: 'broken' },
      { ...working.project, projectName: 'healthy' },
    ]);

    await jest.advanceTimersByTimeAsync(30_000);

    expect(working.statusWrites).toHaveLength(1);
    expect(failing.statusWrites).toEqual([]);
    expect(logErrors.join('\n')).toContain('board read failed');
  });
});
