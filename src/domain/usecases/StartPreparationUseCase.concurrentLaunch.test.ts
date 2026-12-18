import { mock, type MockProxy } from 'jest-mock-extended';
import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { IssueLatestSessionBranchRepository } from './adapter-interfaces/IssueLatestSessionBranchRepository';
import type { IssueRepository } from './adapter-interfaces/IssueRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import type { TakeOwnershipSpawnRepository } from './adapter-interfaces/TakeOwnershipSpawnRepository';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import {
  MAX_CONCURRENT_AW_LAUNCHES_PER_RUN,
  StartPreparationUseCase,
} from './StartPreparationUseCase';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;
type SpawnRecord = {
  issueUrls: string[];
  countByToken: Record<string, number>;
};

const waitForRunCommandCalls = async (
  runCommand: jest.Mock,
  expectedCount: number,
): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (runCommand.mock.calls.length >= expectedCount) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

const createIssue = (
  number: number,
  status: Issue['status'] = 'Awaiting Workspace',
): Issue => ({
  nameWithOwner: 'user/repo',
  number,
  title: `Issue ${number}`,
  state: 'OPEN',
  status,
  story: 'Default Story',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: `https://github.com/user/repo/issues/${number}`,
  assignees: ['manager'],
  labels: ['category:impl'],
  org: 'user',
  repo: 'repo',
  body: '',
  itemId: `item-${number}`,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2020-01-01T00:00:00Z'),
  author: 'testuser',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const createProject = (): Project => ({
  id: 'project',
  url: 'https://github.com/users/user/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status',
    statuses: [
      {
        id: 'awaiting',
        name: 'Awaiting Workspace',
        color: 'GRAY',
        description: '',
      },
      {
        id: 'preparation',
        name: 'Preparation',
        color: 'YELLOW',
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
});

const createHarness = (
  issues: Issue[],
  tokenUsages = [
    {
      name: 'token',
      token: 'token',
      fiveHourUtilization: 0.1,
      sevenDayUtilization: 0.1,
      blocked: false,
      rejected: false,
      fiveHourRejected: false,
      blockedUntilEpoch: 0,
      modelWeeklyLimits: {},
    },
  ],
) => {
  const issueRepository: MockProxy<IssueRepository> = mock<IssueRepository>();
  const storyObjectMap: StoryObjectMap = new Map([
    [
      'Default Story',
      {
        story: {
          id: 'story',
          name: 'Default Story',
          color: 'BLUE',
          description: '',
        },
        storyIssue: null,
        issues,
      },
    ],
  ]);
  issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
  issueRepository.getAllOpened.mockResolvedValue(issues);
  issueRepository.get.mockImplementation(
    async (url) => issues.find((issue) => issue.url === url) ?? null,
  );
  issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
  issueRepository.findRelatedOpenPRs.mockResolvedValue([]);
  issueRepository.getOpenPullRequest.mockResolvedValue(null);
  issueRepository.createCommentByUrl.mockResolvedValue({
    id: 1,
    author: '',
    body: '',
    createdAt: new Date(0),
  });
  issueRepository.setIssueAgentField.mockResolvedValue('applied');
  issueRepository.removeIssueFromProjectCache.mockResolvedValue(undefined);
  issueRepository.appendIssueToProjectCache.mockResolvedValue(undefined);
  issueRepository.closePullRequest.mockResolvedValue(undefined);
  issueRepository.deletePullRequestBranch.mockResolvedValue(undefined);
  const localCommandRunner: Mocked<LocalCommandRunner> = {
    runCommand: jest
      .fn()
      .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
    spawnInteractive: jest.fn(),
  };
  const tokenRepository: ClaudeTokenUsageRepository = {
    ensureObservable: jest.fn().mockResolvedValue(undefined),
    getAvailableTokenUsages: jest.fn().mockResolvedValue(tokenUsages),
    getTokenInFlightCounts: jest.fn().mockResolvedValue({ token: 0 }),
    proxyBaseUrl: jest.fn().mockReturnValue('http://proxy'),
    reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
  };
  const projectRepository: Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  > = {
    getByUrl: jest.fn().mockResolvedValue(createProject()),
    createField: jest.fn().mockResolvedValue(undefined),
    updateAgentList: jest.fn().mockResolvedValue([]),
  };
  const spawnRepository: Mocked<TakeOwnershipSpawnRepository> = {
    listSpawns: jest.fn().mockReturnValue([]),
    listRunningIssueUrls: jest.fn().mockReturnValue([]),
  };
  const rateLimitRepository: Mocked<GitHubGraphqlRateLimitRepository> = {
    getRemainingRequestCount: jest.fn().mockResolvedValue(null),
  };
  const branchRepository: IssueLatestSessionBranchRepository = {
    findBranchNameByIssue: jest.fn().mockResolvedValue(null),
  };
  return {
    useCase: new StartPreparationUseCase(
      projectRepository,
      issueRepository,
      localCommandRunner,
      tokenRepository,
      spawnRepository,
      rateLimitRepository,
      branchRepository,
    ),
    issueRepository,
    localCommandRunner,
  };
};

const parameters = (maximumPreparingIssuesCount: number) => ({
  projectUrl: 'https://github.com/users/user/projects/1',
  defaultAgentName: 'agent',
  defaultLlmModelName: 'claude-opus',
  defaultLlmAgentName: null,
  configFilePath: 'config.yml',
  maximumPreparingIssuesCount,
  allowedIssueAuthors: ['testuser'],
  manager: 'manager',
  codexHomeCandidates: null,
  labelsAsLlmAgentName: null,
  normalConcurrentLimit: 6,
  minimumIssueAgeMs: 0,
});

describe('StartPreparationUseCase concurrent launches', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('reaches the bounded pending aw count and starts the next candidate after one resolves', async () => {
    const issues = Array.from(
      { length: MAX_CONCURRENT_AW_LAUNCHES_PER_RUN + 1 },
      (_, index) => createIssue(index + 1),
    );
    const deferred = issues.map(() => {
      let resolve!: (value: {
        stdout: string;
        stderr: string;
        exitCode: number;
      }) => void;
      const promise = new Promise<{
        stdout: string;
        stderr: string;
        exitCode: number;
      }>((nextResolve) => {
        resolve = nextResolve;
      });
      return { promise, resolve };
    });
    const harness = createHarness(issues);
    let invocation = 0;
    harness.localCommandRunner.runCommand.mockImplementation(
      () =>
        deferred[invocation++]?.promise ??
        Promise.resolve({ stdout: '', stderr: '', exitCode: 0 }),
    );
    const run = harness.useCase.run({
      ...parameters(issues.length),
      normalConcurrentLimit: issues.length,
    });
    await waitForRunCommandCalls(
      harness.localCommandRunner.runCommand,
      MAX_CONCURRENT_AW_LAUNCHES_PER_RUN,
    );
    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledTimes(
      MAX_CONCURRENT_AW_LAUNCHES_PER_RUN,
    );
    expect(
      harness.localCommandRunner.runCommand.mock.calls.length,
    ).toBeLessThanOrEqual(MAX_CONCURRENT_AW_LAUNCHES_PER_RUN);
    deferred[0]?.resolve({ stdout: '', stderr: '', exitCode: 0 });
    await waitForRunCommandCalls(
      harness.localCommandRunner.runCommand,
      MAX_CONCURRENT_AW_LAUNCHES_PER_RUN + 1,
    );
    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledTimes(
      MAX_CONCURRENT_AW_LAUNCHES_PER_RUN + 1,
    );
    deferred
      .slice(1)
      .forEach(({ resolve }) =>
        resolve({ stdout: '', stderr: '', exitCode: 0 }),
      );
    await run;
  });

  it('reserves existing preparation slots before starting concurrent launches', async () => {
    const existing = createIssue(1, 'Preparation');
    const issues = [
      existing,
      ...Array.from({ length: 4 }, (_, index) => createIssue(index + 2)),
    ];
    const harness = createHarness(issues);
    const pending = deferredResult();
    harness.localCommandRunner.runCommand.mockImplementation(
      () => pending.promise,
    );
    const run = harness.useCase.run(parameters(3));
    await waitForRunCommandCalls(harness.localCommandRunner.runCommand, 2);
    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledTimes(2);
    pending.resolve({ stdout: '', stderr: '', exitCode: 0 });
    await run;
  });

  it('reverts only the failed concurrent launch and counts the successful launches', async () => {
    const issues = [createIssue(1), createIssue(2), createIssue(3)];
    const deferred = issues.map(() => deferredResult());
    const harness = createHarness(issues);
    let invocation = 0;
    harness.localCommandRunner.runCommand.mockImplementation(
      () =>
        deferred[invocation++]?.promise ??
        Promise.resolve({ stdout: '', stderr: '', exitCode: 0 }),
    );
    const spawnRecord: SpawnRecord = { issueUrls: [], countByToken: {} };
    const run = harness.useCase.run({ ...parameters(3), spawnRecord });
    await waitForRunCommandCalls(harness.localCommandRunner.runCommand, 3);
    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledTimes(3);
    deferred[0]?.resolve({ stdout: '', stderr: 'failed', exitCode: 1 });
    deferred[1]?.resolve({ stdout: '', stderr: '', exitCode: 0 });
    deferred[2]?.resolve({ stdout: '', stderr: '', exitCode: 0 });
    const result = await run;
    expect(
      harness.issueRepository.updateStatus.mock.calls.map((call) => call[2]),
    ).toContain('awaiting');
    expect(result.launchedWorkerCount).toBe(2);
    expect(spawnRecord.issueUrls).toEqual([issues[1]?.url, issues[2]?.url]);
    expect(
      new Set(
        harness.localCommandRunner.runCommand.mock.calls.map(
          (call) => call[1][0],
        ),
      ).size,
    ).toBe(3);
  });

  it('keeps pending aw calls within each token limit', async () => {
    const issues = [
      createIssue(1),
      createIssue(2),
      createIssue(3),
      createIssue(4),
    ];
    const tokenUsages = ['token-a', 'token-b'].map((token) => ({
      name: token,
      token,
      fiveHourUtilization: 0.1,
      sevenDayUtilization: 0.1,
      blocked: false,
      rejected: false,
      fiveHourRejected: false,
      blockedUntilEpoch: 0,
      modelWeeklyLimits: {},
    }));
    const harness = createHarness(issues, tokenUsages);
    const deferred = issues.map(() => deferredResult());
    let invocation = 0;
    harness.localCommandRunner.runCommand.mockImplementation(
      () =>
        deferred[invocation++]?.promise ??
        Promise.resolve({ stdout: '', stderr: '', exitCode: 0 }),
    );
    const run = harness.useCase.run({
      ...parameters(4),
      normalConcurrentLimit: 1,
    });
    await waitForRunCommandCalls(harness.localCommandRunner.runCommand, 4);
    const pendingByToken = new Map<string, number>();
    for (const call of harness.localCommandRunner.runCommand.mock.calls) {
      const token = call[2]?.env?.CLAUDE_CODE_OAUTH_TOKEN as string;
      pendingByToken.set(token, (pendingByToken.get(token) ?? 0) + 1);
    }
    for (const count of pendingByToken.values())
      expect(count).toBeLessThanOrEqual(1);
    deferred.forEach(({ resolve }) =>
      resolve({ stdout: '', stderr: '', exitCode: 0 }),
    );
    await run;
  });

  it('rejects after settling and records only the successful launch', async () => {
    const issues = [createIssue(1), createIssue(2)];
    const harness = createHarness(issues);
    harness.localCommandRunner.runCommand
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 })
      .mockRejectedValueOnce(new Error('aw failed'));
    const spawnRecord: SpawnRecord = { issueUrls: [], countByToken: {} };
    await expect(
      harness.useCase.run({ ...parameters(2), spawnRecord }),
    ).rejects.toBeInstanceOf(AggregateError);
    expect(spawnRecord).toEqual({
      issueUrls: [issues[0]?.url],
      countByToken: { token: 1 },
    });
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      issues[1],
      'awaiting',
    );
  });
});

type DeferredResult = {
  promise: Promise<{ stdout: string; stderr: string; exitCode: number }>;
  resolve: (value: {
    stdout: string;
    stderr: string;
    exitCode: number;
  }) => void;
};

const deferredResult = (): DeferredResult => {
  let resolve!: DeferredResult['resolve'];
  const promise = new Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
  }>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};
