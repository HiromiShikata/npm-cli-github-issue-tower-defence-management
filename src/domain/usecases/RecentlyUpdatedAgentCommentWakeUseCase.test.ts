import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { FieldOption, Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { AGENT_COMMENT_WAKE_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import { RecentlyUpdatedAgentCommentWakeUseCase } from './RecentlyUpdatedAgentCommentWakeUseCase';

const OWNER_LOGIN = 'example-owner';
const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const OTHER_ISSUE_URL = 'https://github.com/example-org/example-repo/issues/2';
const AWAITING_WORKSPACE_OPTION_ID = 'awaiting-workspace-option-id';
const STATUS_ENTERED_AT = new Date('2026-12-29T01:00:00Z');

const option = (id: string, name: string): FieldOption => ({
  id,
  name,
  color: 'GRAY',
  description: '',
});

const projectOf = (): Project =>
  ({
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
  }) as unknown as Project;

const issueOf = (url: string, overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'example-org/example-repo',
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
  repo: 'example-repo',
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

type Harness = {
  urlsBySince: string[];
  issues: Map<string, Issue>;
  comments: Map<string, Comment[]>;
  createdComments: { issueUrl: string; body: string }[];
  statusWrites: string[];
  getIssueByUrl: jest.Mock;
  searchError: Error | null;
  useCase: RecentlyUpdatedAgentCommentWakeUseCase;
};

const harnessOf = (params: {
  searchedUrls: string[];
  issues: Issue[];
  comments: Record<string, Comment[]>;
}): Harness => {
  const issues = new Map(params.issues.map((issue) => [issue.url, issue]));
  const comments = new Map(Object.entries(params.comments));
  const harness: Harness = {
    urlsBySince: [],
    issues,
    comments,
    createdComments: [],
    statusWrites: [],
    getIssueByUrl: jest.fn(async (url: string) => issues.get(url) ?? null),
    searchError: null,
    useCase: undefined as unknown as RecentlyUpdatedAgentCommentWakeUseCase,
  };
  harness.useCase = new RecentlyUpdatedAgentCommentWakeUseCase({
    listRecentlyCommentedIssueUrls: async (sinceIso: string) => {
      harness.urlsBySince.push(sinceIso);
      if (harness.searchError !== null) throw harness.searchError;
      return params.searchedUrls;
    },
    projectOf: async () => projectOf(),
    allowedIssueAuthors: [OWNER_LOGIN],
    issueRepository: {
      getIssueByUrl: harness.getIssueByUrl,
      get: jest.fn(async (url: string) => issues.get(url) ?? null),
      updateStatus: jest.fn(async (_project, issue: Issue) => {
        harness.statusWrites.push(issue.url);
        issues.set(issue.url, {
          ...issue,
          status: AWAITING_WORKSPACE_STATUS_NAME,
        });
      }),
      clearProjectField: jest.fn(async () => undefined),
      removeIssueFromProjectCache: jest.fn(async () => undefined),
    } as never,
    issueCommentRepository: {
      getCommentsFromIssue: jest.fn(
        async (issue: Issue) => comments.get(issue.url) ?? [],
      ),
      createComment: jest.fn(async (issue: Issue, body: string) => {
        harness.createdComments.push({ issueUrl: issue.url, body });
        const existing = comments.get(issue.url) ?? [];
        comments.set(issue.url, [
          ...existing,
          agentComment(existing.length + 1000, new Date()),
        ]);
      }),
    } as never,
  });
  return harness;
};

describe('RecentlyUpdatedAgentCommentWakeUseCase', () => {
  test('reads only the issues the search returned, not the whole board', async () => {
    const harness = harnessOf({
      searchedUrls: [ISSUE_URL],
      issues: [issueOf(ISSUE_URL), issueOf(OTHER_ISSUE_URL)],
      comments: {
        [ISSUE_URL]: [agentComment(1, new Date('2026-12-29T01:30:00Z'))],
      },
    });
    await harness.useCase.run('2026-12-29T01:59:00.000Z');
    expect(harness.urlsBySince).toEqual(['2026-12-29T01:59:00.000Z']);
    expect(harness.getIssueByUrl).toHaveBeenCalledTimes(1);
    expect(harness.getIssueByUrl).toHaveBeenCalledWith(ISSUE_URL, {
      bypassCache: true,
    });
  });

  test('moves an item in Awaiting Owner after an agent comment, with a reason comment', async () => {
    const triggerTime = new Date('2026-12-29T01:30:00Z');
    const harness = harnessOf({
      searchedUrls: [ISSUE_URL],
      issues: [issueOf(ISSUE_URL)],
      comments: { [ISSUE_URL]: [agentComment(7, triggerTime)] },
    });
    await harness.useCase.run('2026-12-29T01:59:00.000Z');
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
    expect(harness.createdComments).toHaveLength(1);
    expect(
      harness.createdComments[0].body.startsWith(
        AGENT_COMMENT_WAKE_COMMENT_HEAD,
      ),
    ).toBe(true);
    expect(harness.createdComments[0].body).toContain(
      `${ISSUE_URL}#issuecomment-7`,
    );
  });

  test('does not write a second reason comment when run again for the same trigger', async () => {
    const harness = harnessOf({
      searchedUrls: [ISSUE_URL],
      issues: [issueOf(ISSUE_URL)],
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date('2026-12-29T01:30:00Z'))],
      },
    });
    await harness.useCase.run('2026-12-29T01:59:00.000Z');
    await harness.useCase.run('2026-12-29T01:59:00.000Z');
    expect(harness.createdComments).toHaveLength(1);
    expect(harness.statusWrites).toHaveLength(1);
  });

  test('does nothing when the search returns no issue', async () => {
    const harness = harnessOf({ searchedUrls: [], issues: [], comments: {} });
    await harness.useCase.run('2026-12-29T01:59:00.000Z');
    expect(harness.getIssueByUrl).not.toHaveBeenCalled();
    expect(harness.statusWrites).toEqual([]);
  });

  test('an item in In Tmux by human is not woken', async () => {
    const harness = harnessOf({
      searchedUrls: [ISSUE_URL],
      issues: [issueOf(ISSUE_URL, { status: 'In Tmux by human' })],
      comments: {
        [ISSUE_URL]: [agentComment(7, new Date('2026-12-29T01:30:00Z'))],
      },
    });
    await harness.useCase.run('2026-12-29T01:59:00.000Z');
    expect(harness.statusWrites).toEqual([]);
    expect(harness.createdComments).toEqual([]);
  });

  test('a meeting-titled issue is not woken by an agent comment', async () => {
    const harness = harnessOf({
      searchedUrls: [ISSUE_URL],
      issues: [
        issueOf(ISSUE_URL, {
          title: '相手との面談の準備と記録: 初回',
          status: TODO_STATUS_NAME,
        }),
      ],
      comments: {
        [ISSUE_URL]: [agentComment(9, new Date('2026-12-29T01:30:00Z'))],
      },
    });
    await harness.useCase.run('2026-12-29T01:59:00.000Z');
    expect(harness.statusWrites).toEqual([]);
  });

  test('a failing search surfaces as a rejection', async () => {
    const harness = harnessOf({ searchedUrls: [], issues: [], comments: {} });
    harness.searchError = new Error('search rate limited');
    await expect(
      harness.useCase.run('2026-12-29T01:59:00.000Z'),
    ).rejects.toThrow('search rate limited');
  });
});
