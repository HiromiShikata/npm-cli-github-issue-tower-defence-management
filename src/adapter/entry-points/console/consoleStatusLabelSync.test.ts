import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  type ConsoleStatusLabelSyncContext,
  type ConsoleStatusLabelSyncIssueRepository,
  startConsoleStatusLabelSync,
  startConsoleStatusLabelSyncForProjects,
  statusLabelSyncContextOf,
  syncStatusLabelsOfProject,
} from './consoleStatusLabelSync';

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

const createDeferred = (): Deferred => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const flushMicrotasks = () => jest.advanceTimersByTimeAsync(0);

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('startConsoleStatusLabelSync', () => {
  it('runs the first tick on start and then one tick per interval, listing targets once per tick', async () => {
    const rows: Array<{
      intervalMs: number;
      advanceMs: number[];
      expectedListCalls: number[];
      expectedRunCallsPerTarget: number[];
    }> = [
      {
        intervalMs: 1000,
        advanceMs: [0, 999, 1],
        expectedListCalls: [1, 1, 2],
        expectedRunCallsPerTarget: [1, 1, 2],
      },
      {
        intervalMs: 500,
        advanceMs: [0, 500, 500],
        expectedListCalls: [1, 2, 3],
        expectedRunCallsPerTarget: [1, 2, 3],
      },
    ];

    for (const row of rows) {
      const listTargets = jest.fn(async () => ['alpha']);
      const runForTarget = jest.fn(async (_target: string) => undefined);
      const onError = jest.fn((_target: string, _error: unknown) => undefined);
      const stop = startConsoleStatusLabelSync({
        intervalMs: row.intervalMs,
        listTargets,
        runForTarget,
        onError,
      });

      for (let step = 0; step < row.advanceMs.length; step += 1) {
        await jest.advanceTimersByTimeAsync(row.advanceMs[step]);
        expect(listTargets).toHaveBeenCalledTimes(row.expectedListCalls[step]);
        expect(runForTarget).toHaveBeenCalledTimes(
          row.expectedRunCallsPerTarget[step],
        );
      }
      expect(onError).not.toHaveBeenCalled();
      stop();
    }
  });

  it('does not start a target again while its previous run has not settled, and keeps running the other targets', async () => {
    const slowRun = createDeferred();
    const runForTarget = jest.fn((target: string) =>
      target === 'slow' ? slowRun.promise : Promise.resolve(),
    );
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets: async () => ['slow', 'fast'],
      runForTarget,
      onError: () => undefined,
    });

    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    await jest.advanceTimersByTimeAsync(1000);

    const callsFor = (target: string) =>
      runForTarget.mock.calls.filter(([called]) => called === target).length;
    expect(callsFor('slow')).toBe(1);
    expect(callsFor('fast')).toBe(3);

    slowRun.resolve();
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    expect(callsFor('slow')).toBe(2);
    expect(callsFor('fast')).toBe(4);
    stop();
  });

  it('reports a rejected target run to onError and keeps running the other targets on this and later ticks', async () => {
    const failure = new Error('label write failed');
    const runForTarget = jest.fn((target: string) =>
      target === 'bad' ? Promise.reject(failure) : Promise.resolve(),
    );
    const onError = jest.fn((_target: string, _error: unknown) => undefined);
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets: async () => ['bad', 'good'],
      runForTarget,
      onError,
    });

    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    await jest.advanceTimersByTimeAsync(1000);

    const callsFor = (target: string) =>
      runForTarget.mock.calls.filter(([called]) => called === target).length;
    expect(callsFor('good')).toBe(3);
    expect(callsFor('bad')).toBe(3);
    expect(onError).toHaveBeenCalledTimes(3);
    expect(onError).toHaveBeenCalledWith('bad', failure);
    stop();
  });

  it('reports a failed target listing to onError with an empty target, skips that tick without throwing, and runs on the next tick', async () => {
    const failure = new Error('list failed');
    const listTargets = jest
      .fn<Promise<readonly string[]>, []>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(['alpha']);
    const runForTarget = jest.fn((_target: string) => Promise.resolve());
    const onError = jest.fn((_target: string, _error: unknown) => undefined);
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets,
      runForTarget,
      onError,
    });

    await flushMicrotasks();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('', failure);
    expect(runForTarget).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1000);
    expect(listTargets).toHaveBeenCalledTimes(2);
    expect(runForTarget).toHaveBeenCalledTimes(1);
    expect(runForTarget).toHaveBeenCalledWith('alpha');
    expect(onError).toHaveBeenCalledTimes(1);
    stop();
  });

  it('prevents any further tick after the returned stop function is called', async () => {
    const listTargets = jest.fn(async () => ['alpha']);
    const runForTarget = jest.fn((_target: string) => Promise.resolve());
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets,
      runForTarget,
      onError: () => undefined,
    });

    await flushMicrotasks();
    expect(listTargets).toHaveBeenCalledTimes(1);

    stop();
    await jest.advanceTimersByTimeAsync(5000);
    expect(listTargets).toHaveBeenCalledTimes(1);
    expect(runForTarget).toHaveBeenCalledTimes(1);
  });

  it('does not run a target after it disappears from the listing, and runs a newly listed target on the next tick', async () => {
    const listTargets = jest
      .fn<Promise<readonly string[]>, []>()
      .mockResolvedValueOnce(['alpha', 'beta'])
      .mockResolvedValueOnce(['beta'])
      .mockResolvedValueOnce(['beta', 'gamma']);
    const runForTarget = jest.fn((_target: string) => Promise.resolve());
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets,
      runForTarget,
      onError: () => undefined,
    });

    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    await jest.advanceTimersByTimeAsync(1000);

    const calledTargets = runForTarget.mock.calls.map(([target]) => target);
    expect(calledTargets).toEqual(['alpha', 'beta', 'beta', 'beta', 'gamma']);
    stop();
  });
});

describe('syncStatusLabelsOfProject', () => {
  const projectUrl = 'https://github.com/users/example-owner/projects/3';
  const issueRepositoryUrl =
    'https://github.com/example-owner/example-owner/issues/0';
  const awaitingWorkspaceOption: FieldOption = {
    id: 'awaiting-workspace-option',
    name: 'Awaiting Workspace',
    color: 'GRAY',
    description: '',
  };
  const todoByHumanOption: FieldOption = {
    id: 'todo-by-human-option',
    name: 'Todo by human',
    color: 'GRAY',
    description: '',
  };
  const preparationOption: FieldOption = {
    id: 'preparation-option',
    name: 'Preparation',
    color: 'GRAY',
    description: '',
  };
  const project = mock<Project>({
    id: 'project-1',
    url: projectUrl,
    status: {
      name: 'Status',
      fieldId: 'status-field',
      statuses: [awaitingWorkspaceOption, todoByHumanOption, preparationOption],
    },
  });
  const issueOf = (input: {
    url: string;
    status: string;
    labels: string[];
  }): Issue =>
    mock<Issue>({
      url: input.url,
      status: input.status,
      labels: input.labels,
    });

  type SyncCase = {
    name: string;
    isProjectResolved: boolean;
    issues: Issue[];
    expected: {
      thrown: string | null;
      resolvedIssueUrls: string[];
      updateStatus: { projectId: string; issueUrl: string; statusId: string }[];
      removeLabel: { issueUrl: string; label: string }[];
    };
  };

  const cases: SyncCase[] = [
    {
      name: 'Awaiting Workspace issue with status:todo-by-human gets Todo by human and its label removed',
      isProjectResolved: true,
      issues: [
        issueOf({
          url: 'https://github.com/example-owner/repo-a/issues/1',
          status: 'Awaiting Workspace',
          labels: ['status:todo-by-human'],
        }),
      ],
      expected: {
        thrown: null,
        resolvedIssueUrls: [issueRepositoryUrl],
        updateStatus: [
          {
            projectId: 'project-1',
            issueUrl: 'https://github.com/example-owner/repo-a/issues/1',
            statusId: 'todo-by-human-option',
          },
        ],
        removeLabel: [
          {
            issueUrl: 'https://github.com/example-owner/repo-a/issues/1',
            label: 'status:todo-by-human',
          },
        ],
      },
    },
    {
      name: 'Preparation issue with a status label gets no status write',
      isProjectResolved: true,
      issues: [
        issueOf({
          url: 'https://github.com/example-owner/repo-a/issues/2',
          status: 'Preparation',
          labels: ['status:todo-by-human'],
        }),
      ],
      expected: {
        thrown: null,
        resolvedIssueUrls: [issueRepositoryUrl],
        updateStatus: [],
        removeLabel: [],
      },
    },
    {
      name: 'issue without a status label gets no write',
      isProjectResolved: true,
      issues: [
        issueOf({
          url: 'https://github.com/example-owner/repo-a/issues/3',
          status: 'Awaiting Workspace',
          labels: ['bug'],
        }),
      ],
      expected: {
        thrown: null,
        resolvedIssueUrls: [issueRepositoryUrl],
        updateStatus: [],
        removeLabel: [],
      },
    },
    {
      name: 'unresolved project calls nothing and does not throw',
      isProjectResolved: false,
      issues: [],
      expected: {
        thrown: null,
        resolvedIssueUrls: [],
        updateStatus: [],
        removeLabel: [],
      },
    },
  ];

  it('writes the status option and removes the label only for issues outside Preparation, and does nothing for an unresolved project', async () => {
    for (const testCase of cases) {
      const resolvedIssueUrls: string[] = [];
      const updateStatus: SyncCase['expected']['updateStatus'] = [];
      const removeLabel: SyncCase['expected']['removeLabel'] = [];
      const issueRepository: ConsoleStatusLabelSyncIssueRepository = {
        getAllIssues: async () => ({
          issues: testCase.issues,
          project,
          cacheUsed: false,
        }),
        getIssueByUrl: async (url) =>
          testCase.issues.find((issue) => issue.url === url) ?? null,
        updateStatus: async (writtenProject, issue, statusId) => {
          updateStatus.push({
            projectId: writtenProject.id,
            issueUrl: issue.url,
            statusId,
          });
        },
        removeLabel: async (issue, label) => {
          removeLabel.push({ issueUrl: issue.url, label });
        },
      };
      const context: ConsoleStatusLabelSyncContext = {
        resolveProject: async () =>
          testCase.isProjectResolved ? { pjcode: 'pj', project } : null,
        resolveIssueRepository: (url) => {
          resolvedIssueUrls.push(url);
          return issueRepository;
        },
      };

      let thrown: string | null = null;
      try {
        await syncStatusLabelsOfProject(context, 'pj');
      } catch (error) {
        thrown = error instanceof Error ? error.message : String(error);
      }

      expect({
        name: testCase.name,
        thrown,
        resolvedIssueUrls,
        updateStatus,
        removeLabel,
      }).toEqual({ name: testCase.name, ...testCase.expected });
    }
  });

  it('writes the status only when the fresh read of the issue is not Preparation, and writes nothing when the fresh read finds no issue', async () => {
    const issueUrl = 'https://github.com/example-owner/repo-a/issues/10';
    const cases: Array<{
      name: string;
      freshIssue: { status: string } | null;
      expectedWrites: string[];
    }> = [
      {
        name: 'fresh status Awaiting Workspace gets the write',
        freshIssue: { status: 'Awaiting Workspace' },
        expectedWrites: [`${issueUrl}:todo-by-human-option`],
      },
      {
        name: 'fresh status Preparation gets no write',
        freshIssue: { status: 'Preparation' },
        expectedWrites: [],
      },
      {
        name: 'fresh read returns null (issue gone) gets no write and no throw',
        freshIssue: null,
        expectedWrites: [],
      },
    ];

    for (const testCase of cases) {
      const writes: string[] = [];
      const readOptions: Array<{ bypassCache?: boolean } | undefined> = [];
      const snapshotIssue = issueOf({
        url: issueUrl,
        status: 'Awaiting Workspace',
        labels: ['status:todo-by-human'],
      });
      const issueRepository: ConsoleStatusLabelSyncIssueRepository = {
        getAllIssues: async () => ({
          issues: [snapshotIssue],
          project,
          cacheUsed: false,
        }),
        getIssueByUrl: async (url, options) => {
          readOptions.push(options);
          return testCase.freshIssue === null
            ? null
            : issueOf({
                url,
                status: testCase.freshIssue.status,
                labels: ['status:todo-by-human'],
              });
        },
        updateStatus: async (_writtenProject, issue, statusId) => {
          writes.push(`${issue.url}:${statusId}`);
        },
        removeLabel: async () => undefined,
      };
      const context: ConsoleStatusLabelSyncContext = {
        resolveProject: async () => ({ pjcode: 'pj', project }),
        resolveIssueRepository: () => issueRepository,
      };

      let thrown: string | null = null;
      try {
        await syncStatusLabelsOfProject(context, 'pj');
      } catch (error) {
        thrown = error instanceof Error ? error.message : String(error);
      }

      expect({ name: testCase.name, thrown, writes }).toEqual({
        name: testCase.name,
        thrown: null,
        writes: testCase.expectedWrites,
      });
      expect(readOptions).toEqual([{ bypassCache: true }]);
    }
  });
});

describe('startConsoleStatusLabelSyncForProjects', () => {
  const projectUrl = 'https://github.com/users/example-owner/projects/3';
  const issueUrlOf = (number: number) =>
    `https://github.com/example-owner/repo-a/issues/${number}`;
  const project = mock<Project>({
    id: 'project-1',
    url: projectUrl,
    status: {
      name: 'Status',
      fieldId: 'status-field',
      statuses: [
        {
          id: 'awaiting-workspace-option',
          name: 'Awaiting Workspace',
          color: 'GRAY',
          description: '',
        },
        {
          id: 'todo-by-human-option',
          name: 'Todo by human',
          color: 'GRAY',
          description: '',
        },
        {
          id: 'preparation-option',
          name: 'Preparation',
          color: 'GRAY',
          description: '',
        },
      ],
    },
  });
  const snapshotIssues = (): Issue[] => [
    mock<Issue>({
      url: issueUrlOf(1),
      status: 'Preparation',
      labels: ['status:todo-by-human'],
    }),
    mock<Issue>({
      url: issueUrlOf(2),
      status: 'Awaiting Workspace',
      labels: ['status:todo-by-human'],
    }),
  ];

  it('runs one tick on start and one per interval, resolves every listed pjcode, writes no status for Preparation, and stops after the returned stop function is called', async () => {
    let listCalls = 0;
    const resolvedPjcodes: string[] = [];
    const writes: string[] = [];
    const onError = jest.fn((_target: string, _error: unknown) => undefined);
    const issueRepository: ConsoleStatusLabelSyncIssueRepository = {
      getAllIssues: async () => ({
        issues: snapshotIssues(),
        project,
        cacheUsed: false,
      }),
      getIssueByUrl: async (url) =>
        snapshotIssues().find((issue) => issue.url === url) ?? null,
      updateStatus: async (_writtenProject, issue, statusId) => {
        writes.push(`${issue.url}:${statusId}`);
      },
      removeLabel: async () => undefined,
    };
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async (pjcode: string) => {
        resolvedPjcodes.push(pjcode);
        return { pjcode, project };
      },
      resolveIssueRepository: () => issueRepository,
    };

    const stop = startConsoleStatusLabelSyncForProjects({
      intervalMs: 60_000,
      listPjcodes: () => {
        listCalls += 1;
        return ['pj-a', 'pj-b'];
      },
      context,
      onError,
    });

    await flushMicrotasks();
    expect({
      listCalls,
      resolvedPjcodes: [...resolvedPjcodes],
      writes: [...writes],
    }).toEqual({
      listCalls: 1,
      resolvedPjcodes: ['pj-a', 'pj-b'],
      writes: [
        `${issueUrlOf(2)}:todo-by-human-option`,
        `${issueUrlOf(2)}:todo-by-human-option`,
      ],
    });

    await jest.advanceTimersByTimeAsync(60_000);
    expect({
      listCalls,
      resolvedPjcodes: [...resolvedPjcodes],
      writeCount: writes.length,
    }).toEqual({
      listCalls: 2,
      resolvedPjcodes: ['pj-a', 'pj-b', 'pj-a', 'pj-b'],
      writeCount: 4,
    });

    stop();
    await jest.advanceTimersByTimeAsync(120_000);
    expect({
      listCalls,
      resolvedPjcodes: resolvedPjcodes.length,
      writeCount: writes.length,
      onErrorCalls: onError.mock.calls.length,
    }).toEqual({
      listCalls: 2,
      resolvedPjcodes: 4,
      writeCount: 4,
      onErrorCalls: 0,
    });
  });
});

describe('the status label sync is never queued', () => {
  const project = mock<Project>({
    id: 'project-1',
    url: 'https://github.com/users/example-owner/projects/3',
    status: {
      name: 'Status',
      fieldId: 'status-field',
      statuses: [
        { id: 'todo-option', name: 'Todo', color: 'GRAY', description: '' },
      ],
    },
  });
  const issue = mock<Issue>({
    url: 'https://github.com/example-owner/repo-a/issues/1',
    status: 'Backlog',
    labels: ['status:todo'],
  });

  it('uses the unqueued resolver for its writes when one is given', () => {
    const queued = jest.fn();
    const unqueued = jest.fn();
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async () => null,
      resolveIssueRepository: queued,
    };
    const resolved = statusLabelSyncContextOf(context, unqueued);
    resolved.resolveIssueRepository(
      'https://github.com/example-owner/repo-a/issues/1',
    );
    expect(unqueued).toHaveBeenCalledTimes(1);
    expect(queued).not.toHaveBeenCalled();
  });

  it('keeps the given context when no unqueued resolver is wired', () => {
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async () => null,
      resolveIssueRepository: jest.fn(),
    };
    expect(statusLabelSyncContextOf(context, undefined)).toBe(context);
  });

  it('surfaces a rate-limited status write to the caller for the next tick, without queueing it', async () => {
    const rateLimited = new GitHubRateLimitError(
      'exhausted',
      '2026-12-29T02:00:00.000Z',
    );
    const issueRepository: ConsoleStatusLabelSyncIssueRepository = {
      getAllIssues: async () => ({
        issues: [issue],
        project,
        cacheUsed: false,
      }),
      getIssueByUrl: async () => issue,
      updateStatus: jest.fn().mockRejectedValue(rateLimited),
      removeLabel: jest.fn().mockResolvedValue(undefined),
    };
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async () => ({ pjcode: 'pj', project }),
      resolveIssueRepository: () => issueRepository,
    };

    await expect(syncStatusLabelsOfProject(context, 'pj')).rejects.toThrow(
      'Failed to update issue status by label',
    );
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(issueRepository.removeLabel).not.toHaveBeenCalled();
  });
});
