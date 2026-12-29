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
import { RecentlyUpdatedAgentCommentWakeUseCase } from './RecentlyUpdatedAgentCommentWakeUseCase';

const OWNER_LOGIN = 'example-owner';
const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const OTHER_ISSUE_URL = 'https://github.com/example-org/example-repo/issues/2';
const AWAITING_WORKSPACE_OPTION_ID = 'awaiting-workspace-option-id';
const STATUS_ENTERED_AT = new Date('2026-12-29T01:00:00Z');
const SINCE_ISO = '2026-12-29T01:59:00.000Z';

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
  useCase: RecentlyUpdatedAgentCommentWakeUseCase;
  urlsBySince: string[];
  createdComments: { issueUrl: string; body: string }[];
  statusWrites: string[];
  getIssueByUrl: jest.Mock;
  search: { error: Error | null };
};

const harnessOf = (params: {
  searchedUrls: string[];
  issues: Issue[];
  comments: Record<string, Comment[]>;
}): Harness => {
  const issues = new Map(params.issues.map((issue) => [issue.url, issue]));
  const comments = new Map(Object.entries(params.comments));
  const urlsBySince: string[] = [];
  const createdComments: { issueUrl: string; body: string }[] = [];
  const statusWrites: string[] = [];
  const search: { error: Error | null } = { error: null };
  const getIssueByUrl = jest.fn(async (url: string) => issues.get(url) ?? null);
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
    getCommentsFromIssue: jest.fn(
      async (issue: Issue) => comments.get(issue.url) ?? [],
    ),
    createComment: jest.fn(async (issue: Issue, body: string) => {
      createdComments.push({ issueUrl: issue.url, body });
      const existing = comments.get(issue.url) ?? [];
      comments.set(issue.url, [
        ...existing,
        agentComment(existing.length + 1000, new Date()),
      ]);
    }),
  };
  const useCase = new RecentlyUpdatedAgentCommentWakeUseCase({
    listRecentlyCommentedIssueUrls: async (sinceIso: string) => {
      urlsBySince.push(sinceIso);
      if (search.error !== null) throw search.error;
      return params.searchedUrls;
    },
    projectOf: async () => projectOf(),
    allowedIssueAuthors: [OWNER_LOGIN],
    issueRepository,
    issueCommentRepository,
  });
  return {
    useCase,
    urlsBySince,
    createdComments,
    statusWrites,
    getIssueByUrl,
    search,
  };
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
    await harness.useCase.run(SINCE_ISO);
    expect(harness.urlsBySince).toEqual([SINCE_ISO]);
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
    await harness.useCase.run(SINCE_ISO);
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
    expect(harness.createdComments).toHaveLength(1);
    expect(harness.createdComments[0].body).toContain(
      AGENT_COMMENT_WAKE_COMMENT_HEAD,
    );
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
    await harness.useCase.run(SINCE_ISO);
    await harness.useCase.run(SINCE_ISO);
    expect(harness.createdComments).toHaveLength(1);
    expect(harness.statusWrites).toHaveLength(1);
  });

  test('does nothing when the search returns no issue', async () => {
    const harness = harnessOf({ searchedUrls: [], issues: [], comments: {} });
    await harness.useCase.run(SINCE_ISO);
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
    await harness.useCase.run(SINCE_ISO);
    expect(harness.statusWrites).toEqual([]);
    expect(harness.createdComments).toEqual([]);
  });

  test('a meeting-titled issue is woken by an agent comment like any other issue', async () => {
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
    await harness.useCase.run(SINCE_ISO);
    expect(harness.statusWrites).toEqual([ISSUE_URL]);
  });

  test('a failing search surfaces as a rejection', async () => {
    const harness = harnessOf({ searchedUrls: [], issues: [], comments: {} });
    harness.search.error = new Error('search rate limited');
    await expect(harness.useCase.run(SINCE_ISO)).rejects.toThrow(
      'search rate limited',
    );
  });
});
