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
import { StartPreparationUseCase } from './StartPreparationUseCase';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;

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

const createProject = (
  agentOptions: { id: string; name: string }[] = [],
): Project => ({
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
      { id: 'icebox', name: 'Icebox', color: 'GRAY', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent:
    agentOptions.length > 0
      ? {
          name: 'Agent',
          fieldId: 'agent-field',
          options: agentOptions.map((option) => ({
            id: option.id,
            name: option.name,
            color: 'GRAY' as const,
            description: '',
          })),
        }
      : null,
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
  const runCommand = jest
    .fn()
    .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
  const localCommandRunner: Mocked<LocalCommandRunner> = {
    runCommand,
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
  const useCase = new StartPreparationUseCase(
    projectRepository,
    issueRepository,
    localCommandRunner,
    tokenRepository,
    spawnRepository,
    rateLimitRepository,
    branchRepository,
  );
  return {
    useCase,
    issueRepository,
    localCommandRunner,
    projectRepository,
    runCommand,
  };
};

const parameters = (
  maximumPreparingIssuesCount: number,
  defaultAgentName = 'agent',
) => ({
  projectUrl: 'https://github.com/users/user/projects/1',
  defaultAgentName,
  defaultLlmModelName: 'claude-opus',
  defaultLlmAgentName: null,
  configFilePath: 'config.yml',
  maximumPreparingIssuesCount,
  allowedIssueAuthors: ['testuser'],
  manager: 'manager',
  codexHomeCandidates: null,
  labelsAsLlmAgentName: null,
  agents: null,
  normalConcurrentLimit: 6,
  minimumIssueAgeMs: 0,
});

type EarlyDispatchParameters = Parameters<StartPreparationUseCase['run']>[0];
type SpawnRecord = {
  issueUrls: string[];
  countByToken: Record<string, number>;
};
type EarlyDispatchResult = Awaited<ReturnType<StartPreparationUseCase['run']>>;

const runEarlyDispatch = async (
  useCase: StartPreparationUseCase,
  runParameters: EarlyDispatchParameters & { spawnRecord?: SpawnRecord },
): Promise<EarlyDispatchResult> => useCase.run(runParameters);

describe('StartPreparationUseCase.run early dispatch selection', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it.each([
    { name: 'storied', story: 'Default Story' },
    { name: 'unstoried', story: null },
  ])(
    'does not launch a mismatched status-label issue on the $name path',
    async ({ story }) => {
      const issue = {
        ...createIssue(1),
        story,
        labels: ['status:todo-by-human'],
      };
      const harness = createHarness([issue]);

      const result = await runEarlyDispatch(harness.useCase, {
        ...parameters(1),
      });

      expect(harness.localCommandRunner.runCommand).not.toHaveBeenCalled();
      expect(result.launchedWorkerCount).toBe(0);
    },
  );

  it('restricts spawn candidates to onlyIssueUrls', async () => {
    const outsideIssue = createIssue(1);
    const selectedIssue = createIssue(2);
    const harness = createHarness([outsideIssue, selectedIssue]);
    const result = await runEarlyDispatch(harness.useCase, {
      ...parameters(2),
      onlyIssueUrls: new Set([selectedIssue.url]),
    });
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(harness.localCommandRunner.runCommand.mock.calls[0]?.[1][0]).toBe(
      selectedIssue.url,
    );
    expect(result.spawnedIssueUrls).toEqual([selectedIssue.url]);
  });

  it('spawns a null-agent issue with the configured default agent', async () => {
    const issue = createIssue(1);
    const harness = createHarness([issue]);

    await runEarlyDispatch(harness.useCase, {
      ...parameters(1, 'configured-default'),
      onlyIssueUrls: new Set([issue.url]),
    });

    expect(harness.localCommandRunner.runCommand.mock.calls[0]?.[1][1]).toBe(
      'configured-default',
    );
  });

  it('adopts an agent label and spawns with that agent instead of the default', async () => {
    const issue = createIssue(1);
    issue.labels = ['accounting'];
    const harness = createHarness([issue]);
    harness.projectRepository.getByUrl.mockResolvedValue(
      createProject([{ id: 'accounting-option', name: 'accounting' }]),
    );

    await runEarlyDispatch(harness.useCase, {
      ...parameters(1, 'configured-default'),
      agents: ['accounting'],
      onlyIssueUrls: new Set([issue.url]),
    });

    expect(harness.localCommandRunner.runCommand.mock.calls[0]?.[1][1]).toBe(
      'accounting',
    );
    expect(harness.issueRepository.setIssueAgentField).toHaveBeenCalledTimes(1);
    expect(harness.issueRepository.removeLabel).toHaveBeenCalledWith(
      issue,
      'accounting',
    );
  });

  it('spawns a young human-created issue but excludes a young agent-created issue', async () => {
    const humanIssue = {
      ...createIssue(1),
      body: 'Human-created issue',
      createdAt: new Date(Date.now() - 30 * 1000),
    };
    const agentIssue = {
      ...createIssue(2),
      body: 'From: :robot: developer (m)\n',
      createdAt: new Date(Date.now() - 30 * 1000),
    };
    const harness = createHarness([humanIssue, agentIssue]);

    const result = await runEarlyDispatch(harness.useCase, {
      ...parameters(2),
      minimumIssueAgeMs: 5 * 60 * 1000,
      onlyIssueUrls: new Set([humanIssue.url, agentIssue.url]),
    });

    expect(result.spawnedIssueUrls).toEqual([humanIssue.url]);
  });

  it('skips a candidate when the pre-spawn re-fetch finds a depended issue URL', async () => {
    const issue = createIssue(1);
    const liveIssue = {
      ...issue,
      dependedIssueUrls: ['https://github.com/user/repo/issues/99'],
    };
    const harness = createHarness([issue]);
    harness.issueRepository.get
      .mockResolvedValueOnce(issue)
      .mockResolvedValue(liveIssue);

    const result = await runEarlyDispatch(harness.useCase, {
      ...parameters(1),
      onlyIssueUrls: new Set([issue.url]),
    });

    expect(harness.runCommand).not.toHaveBeenCalled();
    expect(result.spawnedIssueUrls).toEqual([]);
  });

  it('does not spawn an issue already present in preSpawned.issueUrls', async () => {
    const preSpawnedIssue = createIssue(1);
    const eligibleIssue = createIssue(2);
    const harness = createHarness([preSpawnedIssue, eligibleIssue]);
    const result = await runEarlyDispatch(harness.useCase, {
      ...parameters(2),
      onlyIssueUrls: new Set([preSpawnedIssue.url, eligibleIssue.url]),
      preSpawned: {
        issueUrls: new Set([preSpawnedIssue.url]),
        countByToken: {},
      },
    });
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(harness.localCommandRunner.runCommand.mock.calls[0]?.[1][0]).toBe(
      eligibleIssue.url,
    );
    expect(result.spawnedIssueUrls).toEqual([eligibleIssue.url]);
  });

  const preSpawnedCases: Array<{
    description: string;
    preSpawnedStatus: Issue['status'];
    expectedSpawnCount: number;
  }> = [
    {
      description: 'pre-spawned issue is already Preparation',
      preSpawnedStatus: 'Preparation',
      expectedSpawnCount: 1,
    },
    {
      description: 'pre-spawned issue is not yet Preparation',
      preSpawnedStatus: 'Awaiting Workspace',
      expectedSpawnCount: 1,
    },
  ];

  it.each(preSpawnedCases)(
    'counts the pre-spawned issue once toward the preparation limit when $description',
    async ({ preSpawnedStatus, expectedSpawnCount }) => {
      const preSpawnedIssue = createIssue(1, preSpawnedStatus);
      const eligibleIssue = createIssue(2);
      const harness = createHarness([preSpawnedIssue, eligibleIssue]);
      const result = await runEarlyDispatch(harness.useCase, {
        ...parameters(2),
        onlyIssueUrls: new Set([preSpawnedIssue.url, eligibleIssue.url]),
        preSpawned: {
          issueUrls: new Set([preSpawnedIssue.url]),
          countByToken: {},
        },
      });
      expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(
        expectedSpawnCount,
      );
      expect(result.launchedWorkerCount).toBe(expectedSpawnCount);
    },
  );

  it('spawns nothing in the late call when an early spawn has taken the last preparation slot', async () => {
    const preSpawnedIssue = createIssue(1);
    const waitingIssue = createIssue(2);
    const harness = createHarness([preSpawnedIssue, waitingIssue]);
    const result = await runEarlyDispatch(harness.useCase, {
      ...parameters(1),
      preSpawned: {
        issueUrls: new Set([preSpawnedIssue.url]),
        countByToken: {},
      },
    });
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(result.spawnedIssueUrls).toEqual([]);
  });

  it('seeds the per-token in-flight limit from preSpawned.countByToken', async () => {
    const issue = createIssue(1);
    const harness = createHarness([issue]);
    const result = await runEarlyDispatch(harness.useCase, {
      ...parameters(1),
      normalConcurrentLimit: 1,
      preSpawned: { issueUrls: new Set<string>(), countByToken: { token: 1 } },
    });
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(harness.issueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(result.launchedWorkerCount).toBe(0);
  });

  it('returns only this call spawns in spawnedIssueUrls and spawnedCountByToken', async () => {
    const firstIssue = createIssue(1);
    const secondIssue = createIssue(2);
    const harness = createHarness([firstIssue, secondIssue]);
    const preSpawnedIssueUrls = new Set([
      'https://github.com/user/repo/issues/99',
    ]);
    const expectedSpawnedIssueUrls = [firstIssue, secondIssue]
      .filter((issue) => !preSpawnedIssueUrls.has(issue.url))
      .slice(0, 1)
      .map((issue) => issue.url);
    const result = await runEarlyDispatch(harness.useCase, {
      ...parameters(2),
      onlyIssueUrls: new Set([firstIssue.url, secondIssue.url]),
      preSpawned: {
        issueUrls: preSpawnedIssueUrls,
        countByToken: { token: 1 },
      },
    });
    expect(result.spawnedIssueUrls).toEqual(expectedSpawnedIssueUrls);
    expect(result.spawnedCountByToken).toEqual({ token: 1 });
  });

  it('records each spawn before a later spawn failure is propagated', async () => {
    const firstIssue = createIssue(1);
    const secondIssue = createIssue(2);
    const harness = createHarness([firstIssue, secondIssue]);
    const spawnRecord = { issueUrls: [], countByToken: {} };
    const secondSpawnError = new Error('second spawn failure');
    harness.localCommandRunner.runCommand
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 })
      .mockRejectedValueOnce(secondSpawnError);

    await expect(
      runEarlyDispatch(harness.useCase, {
        ...parameters(2),
        onlyIssueUrls: new Set([firstIssue.url, secondIssue.url]),
        spawnRecord,
      }),
    ).rejects.toThrow('second spawn failure');
    expect(spawnRecord).toEqual({
      issueUrls: [firstIssue.url],
      countByToken: { token: 1 },
    });
  });
});
