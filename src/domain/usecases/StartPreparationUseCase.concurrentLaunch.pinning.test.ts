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
type SpawnRecord = {
  issueUrls: string[];
  countByToken: Record<string, number>;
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

const createHarness = (issues: Issue[]) => {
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
    .fn<
      ReturnType<LocalCommandRunner['runCommand']>,
      Parameters<LocalCommandRunner['runCommand']>
    >()
    .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
  const localCommandRunner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: jest.fn(),
  };
  const tokenRepository: ClaudeTokenUsageRepository = {
    ensureObservable: jest.fn().mockResolvedValue(undefined),
    getAvailableTokenUsages: jest.fn().mockResolvedValue([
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
    ]),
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
    runCommand,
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

describe('StartPreparationUseCase concurrent launch pinning', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('never exceeds the preparation cap and does not spawn an issue twice', async () => {
    const issues = [
      createIssue(1, 'Preparation'),
      createIssue(2),
      createIssue(3),
      createIssue(4),
    ];
    const harness = createHarness(issues);
    const result = await harness.useCase.run(parameters(3));
    expect(harness.runCommand).toHaveBeenCalledTimes(2);
    expect(
      new Set(harness.runCommand.mock.calls.map((call) => call[1][0])).size,
    ).toBe(2);
    expect(result.launchedWorkerCount).toBe(2);
  });

  it('reverts only a failed aw launch while other candidates still launch', async () => {
    const issues = [createIssue(1), createIssue(2), createIssue(3)];
    const harness = createHarness(issues);
    harness.runCommand
      .mockResolvedValueOnce({ stdout: '', stderr: 'failed', exitCode: 1 })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });
    const result = await harness.useCase.run(parameters(2));
    expect(
      harness.issueRepository.updateStatus.mock.calls.map((call) => call[2]),
    ).toEqual(['preparation', 'awaiting', 'preparation', 'preparation']);
    expect(result.launchedWorkerCount).toBe(2);
  });

  it('records successful issue URLs and token counts in spawnRecord', async () => {
    const issues = [createIssue(1), createIssue(2)];
    const harness = createHarness(issues);
    const spawnRecord: SpawnRecord = { issueUrls: [], countByToken: {} };
    const result = await harness.useCase.run({ ...parameters(2), spawnRecord });
    expect(spawnRecord).toEqual({
      issueUrls: issues.map((issue) => issue.url),
      countByToken: { token: 2 },
    });
    expect(result.spawnedIssueUrls).toEqual(issues.map((issue) => issue.url));
    expect(result.spawnedCountByToken).toEqual({ token: 2 });
    expect(result.launchedWorkerCount).toBe(2);
  });
});
