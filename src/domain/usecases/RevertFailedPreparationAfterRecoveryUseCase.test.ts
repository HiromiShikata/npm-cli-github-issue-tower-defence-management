import { RevertFailedPreparationAfterRecoveryUseCase } from './RevertFailedPreparationAfterRecoveryUseCase';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { Comment } from '../entities/Comment';
import { WorkerProcessSnapshot } from './workerProcessSnapshot';
import { FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX } from './failedPreparationRecovery';

const TRUSTED = 'tdpm-bot';
const ALLOWED_AUTHORS = [TRUSTED];
const AWAITING_WORKSPACE_OPTION_ID = '1';
const T1 = new Date('2027-01-01T00:00:00.000Z');
const at = (milliseconds: number): Date =>
  new Date(T1.getTime() + milliseconds);
const ONE_HOUR = 3_600_000;

const ORPHANED_COMMENT =
  'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n\nFailed to pass the check automatically for 3 times';
const INTERRUPTED_COMMENT =
  "Auto Status Check: SESSION_INTERRUPTED_BEFORE_COMPLETION (no next-step agent)\nThe prior dispatch's worker session ended before completing its turn, so this report is excluded from the consecutive-dispatch loop count.\n\nSession ended before completing its turn for 3 consecutive dispatches. Moved to Failed Preparation.";
const API_ERROR_COMMENT =
  'Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\nSession stop reason: Task failed 3 consecutive times with terminal_reason=api_error; moving to Failed Preparation status. URL=https://github.com/user/repo/issues/1';
const NO_REPORT_COMMENT =
  'Session ended without a completion comment for 3 consecutive dispatches. Moved to Failed Preparation.';
const RECOVERY_COMMENT = `${FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX}\n\nReturned from Failed Preparation to Awaiting Workspace.`;

const comment = (
  author: string,
  content: string,
  createdAt: Date,
): Comment => ({
  author,
  content,
  createdAt,
  updatedAt: createdAt,
});

const baseIssue: Omit<Issue, 'number' | 'url' | 'itemId'> = {
  nameWithOwner: 'user/repo',
  title: 'task',
  state: 'OPEN',
  status: 'Failed Preparation',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  org: 'user',
  repo: 'repo',
  body: '',
  assignees: [],
  labels: [],
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: T1,
  author: TRUSTED,
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  statusEnteredAt: at(-60_000),
};

const failedIssue = (
  number: number,
  overrides: Partial<Issue> = {},
): Issue => ({
  ...baseIssue,
  number,
  url: `https://github.com/user/repo/issues/${number}`,
  itemId: `item-${number}`,
  ...overrides,
});

const workerIssue = (number: number, startedAt: Date = at(ONE_HOUR)): Issue =>
  failedIssue(number, {
    status: 'Preparation',
    statusEnteredAt: startedAt,
  });

const project: Project = {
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
      { id: '4', name: 'Awaiting Owner', color: 'GREEN', description: '' },
      { id: '5', name: 'Failed Preparation', color: 'RED', description: '' },
      { id: '6', name: 'Todo by human', color: 'GREEN', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story-field-id',
    databaseId: 1,
    stories: [
      { id: 'story-1', name: 'Default Story', color: 'GRAY', description: '' },
    ],
    workflowManagementStory: { id: 'wf-1', name: 'Workflow Management' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

type Listing = Awaited<ReturnType<WorkerProcessSnapshot['findWorker']>>;

const runUseCase = async (scenario: {
  issues: Issue[];
  commentsByUrl: Record<string, Comment[]>;
  listingsByUrl: Record<string, Listing>;
  updateStatusImplementation?: (issue: Issue) => Promise<void>;
  liveStatusByUrl?: Record<string, string>;
  throwingWorkerUrls?: string[];
}) => {
  const updateStatus = jest.fn(async (_project: Project, issue: Issue) => {
    if (scenario.updateStatusImplementation) {
      await scenario.updateStatusImplementation(issue);
    }
  });
  const getCommentsFromIssue = jest.fn(
    async (issue: Issue) => scenario.commentsByUrl[issue.url] ?? [],
  );
  const createComment = jest.fn(async () => undefined);
  const get = jest.fn(
    async (url: string, _project: Project): Promise<Issue | null> => {
      const issue = scenario.issues.find((candidate) => candidate.url === url);
      if (!issue) {
        return null;
      }
      const status = scenario.liveStatusByUrl?.[url] ?? issue.status;
      return { ...issue, status };
    },
  );
  const workerProcessSnapshot: WorkerProcessSnapshot = {
    findWorker: jest.fn(async (url: string): Promise<Listing> => {
      if (scenario.throwingWorkerUrls?.includes(url)) {
        throw new Error('ps failed');
      }
      return scenario.listingsByUrl[url] ?? 'notListed';
    }),
  };
  const useCase = new RevertFailedPreparationAfterRecoveryUseCase(
    { get, updateStatus },
    { getCommentsFromIssue, createComment },
  );
  const failures = await useCase.run({
    project,
    issues: scenario.issues,
    workerProcessSnapshot,
    allowedIssueAuthors: ALLOWED_AUTHORS,
    awaitingWorkspaceStatusOptionId: AWAITING_WORKSPACE_OPTION_ID,
  });
  return { failures, updateStatus, getCommentsFromIssue, createComment };
};

const WORKER_URL = 'https://github.com/user/repo/issues/900';

describe('RevertFailedPreparationAfterRecoveryUseCase', () => {
  test('reverts a failed-preparation task only when every requirement holds', async () => {
    const candidateUrl = failedIssue(1).url;
    const cases: Array<{
      name: string;
      candidate?: Partial<Issue>;
      comments: Comment[];
      workerListing?: Listing;
      workerStartedAt?: Date;
      expectRevert: boolean;
    }> = [
      {
        name: 'orphaned preparation with a worker started after the move',
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        expectRevert: true,
      },
      {
        name: 'session interrupted with a worker started after the move',
        comments: [comment(TRUSTED, INTERRUPTED_COMMENT, at(0))],
        expectRevert: true,
      },
      {
        name: 'api_error streak with a worker started after the move',
        comments: [comment(TRUSTED, API_ERROR_COMMENT, at(0))],
        expectRevert: true,
      },
      {
        name: 'awLauncherListed worker counts as recovery evidence',
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        workerListing: 'awLauncherListed',
        expectRevert: true,
      },
      {
        name: 'two prior automatic returns since the last anchor still allow a third',
        comments: [
          comment(TRUSTED, ORPHANED_COMMENT, at(0)),
          comment(TRUSTED, RECOVERY_COMMENT, at(1)),
          comment(TRUSTED, RECOVERY_COMMENT, at(2)),
          comment(TRUSTED, ORPHANED_COMMENT, at(3)),
        ],
        expectRevert: true,
      },
      {
        name: 'no-report session end is never reverted',
        comments: [comment(TRUSTED, NO_REPORT_COMMENT, at(0))],
        expectRevert: false,
      },
      {
        name: 'transition comment from an untrusted author is not a basis',
        comments: [comment('someone-else', ORPHANED_COMMENT, at(0))],
        expectRevert: false,
      },
      {
        name: 'human comment after the transition blocks the revert',
        comments: [
          comment(TRUSTED, ORPHANED_COMMENT, at(0)),
          comment('human-user', 'Please keep this as is.', at(10)),
        ],
        expectRevert: false,
      },
      {
        name: 'three prior automatic returns stop the loop',
        comments: [
          comment(TRUSTED, ORPHANED_COMMENT, at(0)),
          comment(TRUSTED, RECOVERY_COMMENT, at(1)),
          comment(TRUSTED, RECOVERY_COMMENT, at(2)),
          comment(TRUSTED, RECOVERY_COMMENT, at(3)),
          comment(TRUSTED, ORPHANED_COMMENT, at(4)),
        ],
        expectRevert: false,
      },
      {
        name: 'a dependency blocks the revert',
        candidate: {
          dependedIssueUrls: ['https://github.com/user/repo/issues/2'],
        },
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        expectRevert: false,
      },
      {
        name: 'a Next Action Date blocks the revert',
        candidate: { nextActionDate: T1 },
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        expectRevert: false,
      },
      {
        name: 'a Next Action Hour blocks the revert',
        candidate: { nextActionHour: 9 },
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        expectRevert: false,
      },
      {
        name: 'a closed issue is not reverted',
        candidate: { isClosed: true },
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        expectRevert: false,
      },
      {
        name: 'no running worker means no recovery evidence',
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        workerListing: 'notListed',
        expectRevert: false,
      },
      {
        name: 'a worker that is not confirmable does not count',
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        workerListing: 'notEmulated',
        expectRevert: false,
      },
      {
        name: 'a worker started before the move is not recovery evidence',
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        workerStartedAt: at(-ONE_HOUR),
        expectRevert: false,
      },
      {
        name: 'a status change after the transition comment is a human action',
        candidate: { statusEnteredAt: at(1_000) },
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        expectRevert: false,
      },
      {
        name: 'unknown failed-preparation entry time is not confirmable',
        candidate: { statusEnteredAt: null },
        comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        expectRevert: false,
      },
    ];

    for (const testCase of cases) {
      const issues = [
        failedIssue(1, testCase.candidate),
        workerIssue(900, testCase.workerStartedAt ?? at(ONE_HOUR)),
      ];
      const { updateStatus, createComment } = await runUseCase({
        issues,
        commentsByUrl: { [candidateUrl]: testCase.comments },
        listingsByUrl: {
          [WORKER_URL]: testCase.workerListing ?? 'checkCommandMatched',
        },
      });
      const actual = updateStatus.mock.calls.length > 0;
      expect({ case: testCase.name, reverted: actual }).toEqual({
        case: testCase.name,
        reverted: testCase.expectRevert,
      });
      expect(createComment.mock.calls.length > 0).toBe(testCase.expectRevert);
    }
  });

  test('the incident scenario reverts nothing while no worker runs and reads no comments', async () => {
    const issues = Array.from({ length: 61 }, (_, index) =>
      failedIssue(index + 1),
    );
    const { failures, updateStatus, getCommentsFromIssue } = await runUseCase({
      issues,
      commentsByUrl: {},
      listingsByUrl: {},
    });
    expect(failures).toEqual([]);
    expect(updateStatus).toHaveBeenCalledTimes(0);
    expect(getCommentsFromIssue).toHaveBeenCalledTimes(0);
  });

  test('the incident scenario returns the 60 recoverable tasks after recovery and keeps the human-moved one', async () => {
    const orphaned = Array.from({ length: 58 }, (_, index) =>
      failedIssue(index + 1),
    );
    const apiError = [failedIssue(59), failedIssue(60)];
    const humanMoved = failedIssue(61, { statusEnteredAt: at(1_000) });
    const issues = [...orphaned, ...apiError, humanMoved, workerIssue(900)];
    const commentsByUrl: Record<string, Comment[]> = {};
    for (const issue of orphaned) {
      commentsByUrl[issue.url] = [comment(TRUSTED, ORPHANED_COMMENT, at(0))];
    }
    for (const issue of apiError) {
      commentsByUrl[issue.url] = [comment(TRUSTED, API_ERROR_COMMENT, at(0))];
    }
    commentsByUrl[humanMoved.url] = [
      comment(TRUSTED, INTERRUPTED_COMMENT, at(0)),
    ];
    const { failures, updateStatus } = await runUseCase({
      issues,
      commentsByUrl,
      listingsByUrl: { [WORKER_URL]: 'checkCommandMatched' },
    });
    expect(failures).toEqual([]);
    expect(updateStatus).toHaveBeenCalledTimes(60);
    const revertedUrls = updateStatus.mock.calls.map(([, issue]) => issue.url);
    expect(revertedUrls).not.toContain(humanMoved.url);
  });

  test('a failing task is isolated and reported while the others are still returned', async () => {
    const issues = [failedIssue(1), failedIssue(2), workerIssue(900)];
    const commentsByUrl = {
      [issues[0].url]: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
      [issues[1].url]: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
    };
    const boom = new Error('updateStatus failed');
    const { failures, updateStatus } = await runUseCase({
      issues,
      commentsByUrl,
      listingsByUrl: { [WORKER_URL]: 'checkCommandMatched' },
      updateStatusImplementation: async (issue) => {
        if (issue.number === 1) {
          throw boom;
        }
      },
    });
    expect(updateStatus).toHaveBeenCalledTimes(2);
    expect(failures).toEqual([{ issueUrl: issues[0].url, error: boom }]);
  });

  test('a task whose live status changed before the update is not reverted', async () => {
    const issues = [failedIssue(1), workerIssue(900)];
    const { failures, updateStatus } = await runUseCase({
      issues,
      commentsByUrl: {
        [issues[0].url]: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
      },
      listingsByUrl: { [WORKER_URL]: 'checkCommandMatched' },
      liveStatusByUrl: { [issues[0].url]: 'Done' },
    });
    expect(failures).toEqual([]);
    expect(updateStatus).toHaveBeenCalledTimes(0);
  });

  test('a worker check that throws is logged and the other workers still return the task', async () => {
    const failingWorkerUrl = 'https://github.com/user/repo/issues/901';
    const issues = [failedIssue(1), workerIssue(901), workerIssue(900)];
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const { failures, updateStatus } = await runUseCase({
        issues,
        commentsByUrl: {
          [issues[0].url]: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        },
        listingsByUrl: { [WORKER_URL]: 'checkCommandMatched' },
        throwingWorkerUrls: [failingWorkerUrl],
      });
      expect(failures).toEqual([]);
      expect(updateStatus).toHaveBeenCalledTimes(1);
      expect(updateStatus).toHaveBeenCalledWith(
        project,
        issues[0],
        AWAITING_WORKSPACE_OPTION_ID,
      );
      expect(consoleError).toHaveBeenCalledWith(
        `Failed to check the worker process for recovery evidence. issueUrl: ${failingWorkerUrl}`,
        expect.any(Error),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  test('when the only worker check throws, no task is returned', async () => {
    const failingWorkerUrl = 'https://github.com/user/repo/issues/901';
    const issues = [failedIssue(1), workerIssue(901)];
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const { failures, updateStatus } = await runUseCase({
        issues,
        commentsByUrl: {
          [issues[0].url]: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
        },
        listingsByUrl: {},
        throwingWorkerUrls: [failingWorkerUrl],
      });
      expect(failures).toEqual([]);
      expect(updateStatus).toHaveBeenCalledTimes(0);
    } finally {
      consoleError.mockRestore();
    }
  });
});
