import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  BulkOkApprovalIssueRepository,
  BulkOkApprovalPropagationUseCase,
} from './BulkOkApprovalPropagationUseCase';
import { BULK_DECISION_LIST_COMMENT_BODY } from './bulkDecisionListFixture';
import { formatConsoleElapsedTimeLine } from './consoleElapsedTimeComment';
import { isTdpmNotificationCommentBody } from './isTdpmNotificationCommentBody';

const WORK_URL = 'https://github.com/example-org/work-repo/issues/500';
const TARGET_A = 'https://github.com/example-org/example-repo/issues/10';
const TARGET_B = 'https://github.com/example-org/other-repo/issues/20';
const OK_COMMENT_URL = `${WORK_URL}#issuecomment-3`;
const LIST_COMMENT_URL = `${WORK_URL}#issuecomment-2`;

type FakeComment = {
  id: number;
  author: string;
  body: string;
  createdAt: Date;
};

const OK_BODY = `ok\n\n${formatConsoleElapsedTimeLine({ openedToActionMs: 1000, action: 'ok_and_close' })}`;

const project: Project = {
  id: 'project-1',
  url: 'https://github.com/orgs/example-org/projects/1',
  databaseId: 1,
  name: 'Example',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'owner', name: 'Awaiting Owner', color: 'GRAY', description: '' },
      {
        id: 'workspace',
        name: 'Awaiting Workspace',
        color: 'GRAY',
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
};

const issueOf = (url: string, status: string | null): Issue => ({
  nameWithOwner: 'example-org/example-repo',
  number: 1,
  title: 't',
  state: 'OPEN',
  status,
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
  itemId: `item-${url}`,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  author: 'a',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

type FakeIssue = {
  title: string;
  state: 'open' | 'closed';
  comments: FakeComment[];
  status: string | null | undefined;
  failCommentPost?: boolean;
};

class FakeRepository implements BulkOkApprovalIssueRepository {
  constructor(public issues: Map<string, FakeIssue>) {}
  postedComments: { url: string; body: string }[] = [];
  statusWrites: { url: string; statusId: string }[] = [];
  statusWritesByProject: {
    projectId: string;
    url: string;
    statusId: string;
  }[] = [];

  getIssueOrPullRequestState: BulkOkApprovalIssueRepository['getIssueOrPullRequestState'] =
    async (url) => {
      const issue = this.require(url);
      return {
        state: issue.state,
        merged: false,
        isPullRequest: false,
        title: issue.title,
        stateReason: '',
      };
    };
  getIssueOrPullRequestComments: BulkOkApprovalIssueRepository['getIssueOrPullRequestComments'] =
    async (url) => this.require(url).comments;
  createCommentByUrl: BulkOkApprovalIssueRepository['createCommentByUrl'] =
    async (url, body) => {
      const issue = this.require(url);
      if (issue.failCommentPost === true) {
        throw new Error('comment post rejected');
      }
      this.postedComments.push({ url, body });
      const comment = {
        id: 1000 + this.postedComments.length,
        author: 'HiromiShikata',
        body,
        createdAt: new Date('2026-12-10T00:30:00Z'),
      };
      issue.comments.push(comment);
      return comment;
    };
  get: BulkOkApprovalIssueRepository['get'] = async (url) => {
    const issue = this.require(url);
    return issue.status === undefined ? null : issueOf(url, issue.status);
  };
  updateStatus: BulkOkApprovalIssueRepository['updateStatus'] = async (
    project,
    issue,
    statusId,
  ) => {
    this.statusWrites.push({ url: issue.url, statusId });
    this.statusWritesByProject.push({
      projectId: project.id,
      url: issue.url,
      statusId,
    });
    this.require(issue.url).status =
      statusId === 'workspace' ? 'Awaiting Workspace' : 'Awaiting Owner';
  };

  private require = (url: string): FakeIssue => {
    const issue = this.issues.get(url);
    if (issue === undefined) throw new Error(`unknown issue ${url}`);
    return issue;
  };
}

const workIssue = (overrides: Partial<FakeIssue> = {}): FakeIssue => ({
  title: '20261209作業',
  state: 'closed',
  status: undefined,
  comments: [
    {
      id: 1,
      author: 'HiromiShikata',
      body: 'From: :robot: general (m)\n\nunrelated earlier report',
      createdAt: new Date('2026-12-09T05:00:00Z'),
    },
    {
      id: 2,
      author: 'HiromiShikata',
      body: BULK_DECISION_LIST_COMMENT_BODY,
      createdAt: new Date('2026-12-09T06:20:00Z'),
    },
    {
      id: 3,
      author: 'HiromiShikata',
      body: OK_BODY,
      createdAt: new Date('2026-12-09T09:21:55Z'),
    },
  ],
  ...overrides,
});

const target = (overrides: Partial<FakeIssue> = {}): FakeIssue => ({
  title: 'target',
  state: 'open',
  status: 'Awaiting Owner',
  comments: [
    {
      id: 50,
      author: 'HiromiShikata',
      body: 'From: :robot: dev (m)\n\nreport',
      createdAt: new Date('2026-12-09T05:30:00Z'),
    },
  ],
  ...overrides,
});

const run = async (issues: Map<string, FakeIssue>) => {
  const repository = new FakeRepository(issues);
  const errors: string[] = [];
  const outcomes = await new BulkOkApprovalPropagationUseCase((message) =>
    errors.push(message),
  ).run({
    workIssueUrl: WORK_URL,
    workIssueRepository: repository,
    projects: [project],
    resolveIssueRepository: () => repository,
  });
  return { repository, outcomes, errors };
};

describe('BulkOkApprovalPropagationUseCase', () => {
  it('comments on each listed issue and moves Awaiting Owner ones to Awaiting Workspace', async () => {
    const { repository, outcomes } = await run(
      new Map([
        [WORK_URL, workIssue()],
        [TARGET_A, target()],
        [TARGET_B, target()],
      ]),
    );

    expect(outcomes).toEqual([
      {
        issueUrl: TARGET_A,
        kind: 'approved',
        commentPosted: true,
        statusChange: 'moved-to-awaiting-workspace',
      },
      {
        issueUrl: TARGET_B,
        kind: 'approved',
        commentPosted: true,
        statusChange: 'moved-to-awaiting-workspace',
      },
    ]);
    expect(repository.statusWrites).toEqual([
      { url: TARGET_A, statusId: 'workspace' },
      { url: TARGET_B, statusId: 'workspace' },
    ]);
    const commentA = repository.postedComments[0].body;
    expect(commentA).toContain(OK_COMMENT_URL);
    expect(commentA).toContain(LIST_COMMENT_URL);
    expect(commentA).toContain('2026-12-09T09:21:55.000Z');
    expect(commentA).toContain(
      '- 判断 1: 日本のサイトを見るための VPN の契約先\n  - 承認された選択肢: `A社の 2 年プランを契約する`',
    );
    expect(commentA).toContain(
      '- 判断 2: 3 着の組み合わせ\n  - 承認された選択肢: `11月の 3 着を借りる`',
    );
    expect(isTdpmNotificationCommentBody(commentA)).toBe(true);
  });

  it('does not treat a confirmed and close comment as bulk approval', async () => {
    const confirmedBody = `confirmed\n\n${formatConsoleElapsedTimeLine({
      openedToActionMs: 1000,
      action: 'confirmed_and_close',
    })}`;
    const { repository, outcomes } = await run(
      new Map([
        [
          WORK_URL,
          workIssue({
            comments: [
              ...workIssue().comments.slice(0, 2),
              {
                id: 3,
                author: 'HiromiShikata',
                body: confirmedBody,
                createdAt: new Date('2026-12-09T09:21:55Z'),
              },
            ],
          }),
        ],
        [TARGET_A, target()],
        [TARGET_B, target()],
      ]),
    );

    expect(outcomes).toEqual([]);
    expect(repository.postedComments).toEqual([]);
    expect(repository.statusWrites).toEqual([]);
  });

  it('checks every project before deciding that an approved issue is not awaiting owner', async () => {
    const firstProject = project;
    const secondProject: Project = {
      ...project,
      id: 'project-2',
      url: 'https://github.com/orgs/example-org/projects/2',
    };
    const issues = new Map([
      [WORK_URL, workIssue()],
      [TARGET_A, target()],
    ]);
    const repository = new FakeRepository(issues);
    const statusByProjectId = new Map([
      [firstProject.id, 'Awaiting Workspace'],
      [secondProject.id, 'Awaiting Owner'],
    ]);
    jest
      .spyOn(repository, 'get')
      .mockImplementation(async (url, selectedProject) => {
        if (url === TARGET_A && selectedProject?.id !== undefined)
          return issueOf(
            url,
            statusByProjectId.get(selectedProject.id) ?? null,
          );
        const current = issues.get(url);
        return current === undefined || current.status === undefined
          ? null
          : issueOf(url, current.status);
      });
    const updateStatus = repository.updateStatus.bind(repository);
    jest
      .spyOn(repository, 'updateStatus')
      .mockImplementation(async (selectedProject, issue, statusId) => {
        await updateStatus(selectedProject, issue, statusId);
        statusByProjectId.set(selectedProject.id, 'Awaiting Workspace');
      });

    const outcomes = await new BulkOkApprovalPropagationUseCase(
      () => undefined,
    ).run({
      workIssueUrl: WORK_URL,
      workIssueRepository: repository,
      projects: [firstProject, secondProject],
      resolveIssueRepository: () => repository,
    });

    expect(outcomes.find((outcome) => outcome.issueUrl === TARGET_A)).toEqual(
      expect.objectContaining({ statusChange: 'moved-to-awaiting-workspace' }),
    );
    expect(repository.statusWrites).toContainEqual({
      url: TARGET_A,
      statusId: 'workspace',
    });
    await expect(repository.get(TARGET_A, secondProject)).resolves.toEqual(
      expect.objectContaining({ status: 'Awaiting Workspace' }),
    );
  });

  it('updates every project where the approved issue is awaiting owner', async () => {
    const firstProject = project;
    const secondProject: Project = {
      ...project,
      id: 'project-2',
      url: 'https://github.com/orgs/example-org/projects/2',
    };
    const issues = new Map([
      [WORK_URL, workIssue()],
      [TARGET_A, target()],
    ]);
    const repository = new FakeRepository(issues);
    const statusByProjectId = new Map([
      [firstProject.id, 'Awaiting Owner'],
      [secondProject.id, 'Awaiting Owner'],
    ]);
    jest
      .spyOn(repository, 'get')
      .mockImplementation(async (url, selectedProject) => {
        if (url === TARGET_A && selectedProject?.id !== undefined)
          return issueOf(
            url,
            statusByProjectId.get(selectedProject.id) ?? null,
          );
        const current = issues.get(url);
        return current === undefined || current.status === undefined
          ? null
          : issueOf(url, current.status);
      });
    const updateStatus = repository.updateStatus.bind(repository);
    jest
      .spyOn(repository, 'updateStatus')
      .mockImplementation(async (selectedProject, issue, statusId) => {
        await updateStatus(selectedProject, issue, statusId);
        statusByProjectId.set(selectedProject.id, 'Awaiting Workspace');
      });

    await new BulkOkApprovalPropagationUseCase(() => undefined).run({
      workIssueUrl: WORK_URL,
      workIssueRepository: repository,
      projects: [firstProject, secondProject],
      resolveIssueRepository: () => repository,
    });

    expect(repository.statusWritesByProject).toEqual([
      { projectId: 'project-1', url: TARGET_A, statusId: 'workspace' },
      { projectId: 'project-2', url: TARGET_A, statusId: 'workspace' },
    ]);
    expect(statusByProjectId).toEqual(
      new Map([
        [firstProject.id, 'Awaiting Workspace'],
        [secondProject.id, 'Awaiting Workspace'],
      ]),
    );
  });

  it('is idempotent: a second run posts and writes nothing', async () => {
    const issues = new Map([
      [WORK_URL, workIssue()],
      [TARGET_A, target()],
      [TARGET_B, target()],
    ]);
    const first = await run(issues);
    const second = await run(issues);

    expect(first.repository.postedComments).toHaveLength(2);
    expect(second.repository.postedComments).toEqual([]);
    expect(second.repository.statusWrites).toEqual([]);
    expect(
      second.outcomes.map((o) => o.kind === 'skipped' && o.reason),
    ).toEqual(['already-approved', 'already-approved']);
  });

  it.each([
    ['closed', target({ state: 'closed' }), 'closed'],
    [
      'already approved by a comment carrying the ok URL',
      target({
        comments: [
          {
            id: 60,
            author: 'HiromiShikata',
            body: `承認します ${OK_COMMENT_URL}`,
            createdAt: new Date('2026-12-09T09:56:00Z'),
          },
        ],
      }),
      'already-approved',
    ],
    [
      'commented by the owner after the list comment',
      target({
        comments: [
          {
            id: 61,
            author: 'HiromiShikata',
            body: '別の方針にします',
            createdAt: new Date('2026-12-09T07:00:00Z'),
          },
        ],
      }),
      'owner-commented',
    ],
  ])('skips a target that is %s', async (_label, targetIssue, reason) => {
    const { repository, outcomes } = await run(
      new Map([
        [WORK_URL, workIssue()],
        [TARGET_A, targetIssue],
        [TARGET_B, target({ state: 'closed' })],
      ]),
    );

    expect(outcomes[0]).toEqual({
      issueUrl: TARGET_A,
      kind: 'skipped',
      reason,
    });
    expect(repository.postedComments).toEqual([]);
    expect(repository.statusWrites).toEqual([]);
  });

  it('ignores owner comments written before the list comment and agent or TDPM comments written after it', async () => {
    const { outcomes } = await run(
      new Map([
        [WORK_URL, workIssue()],
        [
          TARGET_A,
          target({
            comments: [
              {
                id: 70,
                author: 'HiromiShikata',
                body: '古い返信',
                createdAt: new Date('2026-12-09T05:00:00Z'),
              },
              {
                id: 71,
                author: 'HiromiShikata',
                body: 'From: :robot: dev (m)\n\nnew report',
                createdAt: new Date('2026-12-09T08:00:00Z'),
              },
              {
                id: 72,
                author: 'HiromiShikata',
                body: 'Reactivation trigger fields have been set:\n- Depended Issue URL: not set',
                createdAt: new Date('2026-12-09T08:10:00Z'),
              },
            ],
          }),
        ],
        [TARGET_B, target({ state: 'closed' })],
      ]),
    );

    expect(outcomes[0].kind).toBe('approved');
  });

  it.each([
    ['In Progress', 'not-awaiting-owner'],
    [undefined, 'not-on-any-board'],
  ])(
    'comments but leaves the status alone when the target status is %s',
    async (status, statusChange) => {
      const { repository, outcomes } = await run(
        new Map([
          [WORK_URL, workIssue()],
          [TARGET_A, target({ status })],
          [TARGET_B, target({ state: 'closed' })],
        ]),
      );

      expect(outcomes[0]).toEqual({
        issueUrl: TARGET_A,
        kind: 'approved',
        commentPosted: true,
        statusChange,
      });
      expect(repository.postedComments).toHaveLength(1);
      expect(repository.statusWrites).toEqual([]);
    },
  );

  it('retries the status move without a second comment when it failed after the comment was posted', async () => {
    const issues = new Map([
      [WORK_URL, workIssue()],
      [TARGET_A, target()],
      [TARGET_B, target({ state: 'closed' })],
    ]);
    const failing = new FakeRepository(issues);
    failing.updateStatus = async () => {
      throw new Error('status write rejected');
    };
    const errors: string[] = [];
    const first = await new BulkOkApprovalPropagationUseCase((m) =>
      errors.push(m),
    ).run({
      workIssueUrl: WORK_URL,
      workIssueRepository: failing,
      projects: [project],
      resolveIssueRepository: () => failing,
    });
    const second = await run(issues);

    expect(first[0]).toMatchObject({ kind: 'failed' });
    expect(failing.postedComments).toHaveLength(1);
    expect(second.outcomes[0]).toEqual({
      issueUrl: TARGET_A,
      kind: 'approved',
      commentPosted: false,
      statusChange: 'moved-to-awaiting-workspace',
    });
    expect(second.repository.postedComments).toEqual([]);
    expect(second.repository.statusWrites).toEqual([
      { url: TARGET_A, statusId: 'workspace' },
    ]);
  });

  it('does not move the status again when the agent reported after the approval comment', async () => {
    const issues = new Map([
      [WORK_URL, workIssue()],
      [TARGET_A, target()],
      [TARGET_B, target({ state: 'closed' })],
    ]);
    const failing = new FakeRepository(issues);
    failing.updateStatus = async () => {
      throw new Error('status write rejected');
    };
    await new BulkOkApprovalPropagationUseCase(() => undefined).run({
      workIssueUrl: WORK_URL,
      workIssueRepository: failing,
      projects: [project],
      resolveIssueRepository: () => failing,
    });
    issues.get(TARGET_A)?.comments.push({
      id: 2000,
      author: 'HiromiShikata',
      body: 'From: :robot: dev (m)\n\nnew question',
      createdAt: new Date('2026-12-10T01:00:00Z'),
    });

    const second = await run(issues);

    expect(second.outcomes[0]).toEqual({
      issueUrl: TARGET_A,
      kind: 'skipped',
      reason: 'already-approved',
    });
    expect(second.repository.statusWrites).toEqual([]);
  });

  it('retries a failed status write within the same run and moves the status', async () => {
    const repository = new FakeRepository(
      new Map([
        [WORK_URL, workIssue()],
        [TARGET_A, target()],
        [TARGET_B, target({ state: 'closed' })],
      ]),
    );
    const realUpdateStatus = repository.updateStatus;
    let remainingFailures = 2;
    repository.updateStatus = async (...args) => {
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error('transient status write failure');
      }
      return realUpdateStatus(...args);
    };

    const outcomes = await new BulkOkApprovalPropagationUseCase(
      () => undefined,
    ).run({
      workIssueUrl: WORK_URL,
      workIssueRepository: repository,
      projects: [project],
      resolveIssueRepository: () => repository,
    });

    expect(outcomes[0]).toEqual({
      issueUrl: TARGET_A,
      kind: 'approved',
      commentPosted: true,
      statusChange: 'moved-to-awaiting-workspace',
    });
    expect(repository.postedComments).toHaveLength(1);
    expect(repository.statusWrites).toEqual([
      { url: TARGET_A, statusId: 'workspace' },
    ]);
  });

  it('continues with the remaining targets when one fails, and logs the failure', async () => {
    const { repository, outcomes, errors } = await run(
      new Map([
        [WORK_URL, workIssue()],
        [TARGET_A, target({ failCommentPost: true })],
        [TARGET_B, target()],
      ]),
    );

    expect(outcomes[0]).toEqual({
      issueUrl: TARGET_A,
      kind: 'failed',
      error: 'comment post rejected',
    });
    expect(outcomes[1].kind).toBe('approved');
    expect(repository.statusWrites).toEqual([
      { url: TARGET_B, statusId: 'workspace' },
    ]);
    expect(errors).toHaveLength(1);
  });

  it.each([
    [
      'the title is not a daily work issue title',
      workIssue({ title: 'weekly journal' }),
    ],
    [
      'the last comment is an ok_and_awaiting_workspace comment',
      workIssue({
        comments: [
          ...workIssue().comments.slice(0, 2),
          {
            id: 3,
            author: 'HiromiShikata',
            body: `ok\n\n${formatConsoleElapsedTimeLine({ openedToActionMs: 1, action: 'ok_and_awaiting_workspace' })}`,
            createdAt: new Date('2026-12-09T09:21:55Z'),
          },
        ],
      }),
    ],
    [
      'the last comment is a plain ok typed without the console marker',
      workIssue({
        comments: [
          ...workIssue().comments.slice(0, 2),
          {
            id: 3,
            author: 'HiromiShikata',
            body: 'ok',
            createdAt: new Date('2026-12-09T09:21:55Z'),
          },
        ],
      }),
    ],
    [
      'no earlier agent comment is a decision list',
      workIssue({
        comments: [
          {
            id: 1,
            author: 'HiromiShikata',
            body: 'From: :robot: general (m)\n\nno list here',
            createdAt: new Date('2026-12-09T05:00:00Z'),
          },
          workIssue().comments[2],
        ],
      }),
    ],
  ])('writes nothing when %s', async (_label, work) => {
    const { repository, outcomes } = await run(
      new Map([
        [WORK_URL, work],
        [TARGET_A, target()],
        [TARGET_B, target()],
      ]),
    );

    expect(outcomes).toEqual([]);
    expect(repository.postedComments).toEqual([]);
    expect(repository.statusWrites).toEqual([]);
  });

  it('skips a marker-only elapsed comment posted after the ok comment when locating the ok comment', async () => {
    const base = workIssue();
    const { outcomes } = await run(
      new Map([
        [
          WORK_URL,
          workIssue({
            comments: [
              ...base.comments,
              {
                id: 4,
                author: 'HiromiShikata',
                body: formatConsoleElapsedTimeLine({
                  openedToActionMs: 5,
                  action: 'close',
                }),
                createdAt: new Date('2026-12-09T09:21:57Z'),
              },
            ],
          }),
        ],
        [TARGET_A, target()],
        [TARGET_B, target()],
      ]),
    );

    expect(outcomes.map((o) => o.kind)).toEqual(['approved', 'approved']);
  });
});
