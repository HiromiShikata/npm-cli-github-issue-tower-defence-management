import { mock, MockProxy } from 'jest-mock-extended';
import type { ClaudeTokenUsage } from '../entities/ClaudeTokenUsage';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { IssueLatestSessionBranchRepository } from './adapter-interfaces/IssueLatestSessionBranchRepository';
import type { IssueRepository } from './adapter-interfaces/IssueRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import type { TakeOwnershipSpawnRepository } from './adapter-interfaces/TakeOwnershipSpawnRepository';
import type { WorkerLaunchRecordRepository } from './adapter-interfaces/WorkerLaunchRecordRepository';
import {
  StartPreparationUseCase,
  WorkerLaunchHostPorts,
} from './StartPreparationUseCase';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;

const issue = (number: number): Issue => ({
  nameWithOwner: 'user/repo',
  number,
  title: `Issue ${number}`,
  state: 'OPEN',
  status: 'Awaiting Workspace',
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

const project = (): Project => ({
  id: 'project',
  url: 'https://github.com/users/user/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status',
    statuses: [
      { id: '1', name: 'Awaiting Workspace', color: 'GRAY', description: '' },
      { id: '2', name: 'Preparation', color: 'YELLOW', description: '' },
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

const token: ClaudeTokenUsage = {
  name: 'spawn-token',
  token: 'spawn-token',
  fiveHourUtilization: 0.1,
  sevenDayUtilization: 0.1,
  blocked: false,
  rejected: false,
  fiveHourRejected: false,
  blockedUntilEpoch: 0,
  modelWeeklyLimits: {},
};

export const parameters = {
  projectUrl: 'https://github.com/users/user/projects/1',
  defaultAgentName: 'agent1',
  defaultLlmModelName: 'claude-opus',
  defaultLlmAgentName: null,
  configFilePath: 'config.yml',
  maximumPreparingIssuesCount: 2,
  allowedIssueAuthors: ['testuser'],
  manager: 'manager',
  codexHomeCandidates: null,
  labelsAsLlmAgentName: null,
  normalConcurrentLimit: 6,
};

export const createHarness = (
  exitCodes: number[],
  _workerHostName = 'unknown host',
  workerLaunchHostAdmission: WorkerLaunchHostPorts | null = null,
) => {
  const issues = [issue(1), issue(2)];
  const issueRepository: MockProxy<IssueRepository> = mock<IssueRepository>();
  const map: StoryObjectMap = new Map([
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
  issueRepository.getStoryObjectMap.mockResolvedValue(map);
  issueRepository.getAllOpened.mockResolvedValue([]);
  issueRepository.findRelatedOpenPRs.mockResolvedValue([]);
  issueRepository.getOpenPullRequest.mockResolvedValue(null);
  issueRepository.closePullRequest.mockResolvedValue(undefined);
  issueRepository.deletePullRequestBranch.mockResolvedValue(undefined);
  issueRepository.createCommentByUrl.mockResolvedValue({
    id: 1,
    author: '',
    body: '',
    createdAt: new Date(0),
  });
  issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
  issueRepository.setIssueAgentField.mockResolvedValue('applied');
  issueRepository.removeLabel.mockResolvedValue(undefined);
  issueRepository.getIssueByUrl.mockResolvedValue(issues[0]);
  issueRepository.get.mockImplementation(
    async (url) => issues.find((candidate) => candidate.url === url) ?? null,
  );
  issueRepository.removeIssueFromProjectCache.mockResolvedValue(undefined);
  issueRepository.appendIssueToProjectCache.mockResolvedValue(undefined);
  const localCommandRunner: Mocked<LocalCommandRunner> = {
    runCommand: jest.fn().mockImplementation(async () => ({
      stdout: '',
      stderr: '',
      exitCode: exitCodes.shift() ?? 0,
    })),
    spawnInteractive: jest.fn(),
  };
  const projectRepository: Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  > = {
    getByUrl: jest.fn().mockResolvedValue(project()),
    createField: jest.fn().mockResolvedValue(undefined),
    updateAgentList: jest.fn().mockResolvedValue([]),
  };
  const claudeTokenUsageRepository: ClaudeTokenUsageRepository = {
    ensureObservable: jest.fn().mockResolvedValue(undefined),
    getAvailableTokenUsages: jest.fn().mockResolvedValue([token]),
    getTokenInFlightCounts: jest.fn().mockResolvedValue({ 'spawn-token': 0 }),
    proxyBaseUrl: jest.fn().mockReturnValue('http://proxy'),
    reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
  };
  const takeOwnershipSpawnRepository: Mocked<TakeOwnershipSpawnRepository> = {
    listSpawns: jest.fn().mockReturnValue([]),
    listRunningIssueUrls: jest.fn().mockReturnValue([]),
  };
  const gitHubGraphqlRateLimitRepository: Mocked<GitHubGraphqlRateLimitRepository> =
    { getRemainingRequestCount: jest.fn().mockResolvedValue(null) };
  const issueLatestSessionBranchRepository: IssueLatestSessionBranchRepository =
    { findBranchNameByIssue: jest.fn().mockResolvedValue(null) };
  const workerLaunchRecordRepository: Mocked<WorkerLaunchRecordRepository> = {
    listRecords: jest.fn().mockResolvedValue([]),
    createRecord: jest.fn().mockResolvedValue(undefined),
    settleRecord: jest.fn().mockResolvedValue(undefined),
    recordLaunchHost: jest.fn().mockResolvedValue(undefined),
  };
  return {
    workerLaunchRecordRepository,
    issueRepository,
    localCommandRunner,
    projectRepository,
    claudeTokenUsageRepository,
    takeOwnershipSpawnRepository,
    gitHubGraphqlRateLimitRepository,
    issueLatestSessionBranchRepository,
    useCase: new StartPreparationUseCase(
      projectRepository,
      issueRepository,
      localCommandRunner,
      claudeTokenUsageRepository,
      takeOwnershipSpawnRepository,
      gitHubGraphqlRateLimitRepository,
      issueLatestSessionBranchRepository,
      undefined,
      undefined,
      undefined,
      'test-host',
      workerLaunchHostAdmission,
      workerLaunchRecordRepository,
    ),
  };
};

describe('StartPreparationUseCase aw launch records', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('writes a launch record before spawning aw, passes its id as AW_LAUNCH_ID, and settles it as not started when aw exits 75', async () => {
    const harness = createHarness([75, 0]);
    await harness.useCase.run(parameters);

    const created =
      harness.workerLaunchRecordRepository.createRecord.mock.calls.map(
        (call) => call[0],
      );
    expect(created).toHaveLength(2);
    expect(created[0]).toEqual(
      expect.objectContaining({
        issueUrl: 'https://github.com/user/repo/issues/1',
        hostName: null,
        hostBootId: null,
        settlement: null,
      }),
    );
    const spawnEnvs = harness.localCommandRunner.runCommand.mock.calls
      .filter((call) => call[0] === 'aw')
      .map((call) => call[2]?.env?.AW_LAUNCH_ID);
    expect(spawnEnvs).toEqual([created[0].launchId, created[1].launchId]);
    expect(
      harness.workerLaunchRecordRepository.settleRecord.mock.calls,
    ).toEqual([[created[0].launchId, 'notStarted']]);
  });

  it('leaves a launch record unsettled when aw starts (exit 0)', async () => {
    const harness = createHarness([0, 0]);
    await harness.useCase.run(parameters);

    expect(
      harness.workerLaunchRecordRepository.createRecord.mock.calls,
    ).toHaveLength(2);
    expect(
      harness.workerLaunchRecordRepository.settleRecord.mock.calls,
    ).toEqual([]);
  });

  it('records the selected launch host and boot ID before spawning aw', async () => {
    const hostAdmission: WorkerLaunchHostPorts = {
      selector: {
        select: async () => ({
          launchHost: 'remote-a',
          launchHostBootId: 'boot-remote-a',
          refusals: [],
        }),
      },
      lock: { acquire: async () => () => undefined },
      pauseStore: { pausedHostNames: () => [], pause: () => undefined },
    };
    const harness = createHarness([0], 'unknown host', hostAdmission);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set(['https://github.com/user/repo/issues/1']),
    });

    expect(
      harness.workerLaunchRecordRepository.createRecord,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        hostName: 'remote-a',
        hostBootId: 'boot-remote-a',
      }),
    );
  });
});
