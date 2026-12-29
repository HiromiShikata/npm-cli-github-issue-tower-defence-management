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
import { StartPreparationUseCase } from './StartPreparationUseCase';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;

const ISSUE_URL = 'https://github.com/user/repo/issues/1';
const PROJECT_URL = 'https://github.com/users/user/projects/1';
const PROXY_BASE_URL = 'http://127.0.0.1:8787';
const awLaunchIdPattern: unknown =
  expect.stringMatching(/^[0-9A-Za-z-]{8,64}$/);

const createIssue = (): Issue => ({
  nameWithOwner: 'user/repo',
  number: 1,
  title: 'Test Issue',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: ISSUE_URL,
  assignees: ['manager-user'],
  labels: ['category:impl'],
  org: 'user',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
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
  id: 'project-1',
  url: PROJECT_URL,
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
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

const createUsage = (token: string, resetsAt: number): ClaudeTokenUsage => ({
  name: token,
  token,
  fiveHourUtilization: 0,
  sevenDayUtilization: 0,
  blocked: false,
  rejected: false,
  fiveHourRejected: false,
  blockedUntilEpoch: 0,
  modelWeeklyLimits: { seven_day: { rejected: false, resetsAt } },
});

const createStoryObjectMap = (issue: Issue): StoryObjectMap => {
  const map: StoryObjectMap = new Map();
  map.set('Default Story', {
    story: {
      id: 'story-1',
      name: 'Default Story',
      color: 'BLUE',
      description: '',
    },
    storyIssue: null,
    issues: [{ ...issue, story: 'Default Story' }],
  });
  return map;
};

const createHarness = (
  tokenUsages: ClaudeTokenUsage[],
  reserveTokenLaunchSlot = jest.fn().mockResolvedValue(true),
  inFlightCounts: Record<string, number> = {},
) => {
  const issue = createIssue();
  const projectRepository: Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  > = {
    getByUrl: jest.fn().mockResolvedValue(createProject()),
    createField: jest.fn().mockResolvedValue(undefined),
    updateAgentList: jest.fn().mockResolvedValue([]),
  };
  const issueRepository: MockProxy<IssueRepository> = mock<IssueRepository>();
  issueRepository.getStoryObjectMap.mockResolvedValue(
    createStoryObjectMap(issue),
  );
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
  issueRepository.getIssueByUrl.mockResolvedValue(issue);
  issueRepository.get.mockResolvedValue(issue);
  issueRepository.removeIssueFromProjectCache.mockResolvedValue(undefined);
  issueRepository.appendIssueToProjectCache.mockResolvedValue(undefined);
  const runCommand: Mocked<LocalCommandRunner>['runCommand'] = jest
    .fn()
    .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
  const localCommandRunner: Mocked<LocalCommandRunner> = {
    runCommand,
    spawnInteractive: jest.fn(),
  };
  const claudeTokenUsageRepository: ClaudeTokenUsageRepository = {
    ensureObservable: jest.fn().mockResolvedValue(undefined),
    getAvailableTokenUsages: jest.fn().mockResolvedValue(tokenUsages),
    getTokenInFlightCounts: jest.fn().mockResolvedValue(inFlightCounts),
    proxyBaseUrl: jest.fn().mockReturnValue(PROXY_BASE_URL),
    reserveTokenLaunchSlot,
  };
  const takeOwnershipSpawnRepository: Mocked<TakeOwnershipSpawnRepository> = {
    listSpawns: jest.fn().mockReturnValue([]),
    listRunningIssueUrls: jest.fn().mockReturnValue([]),
  };
  const gitHubGraphqlRateLimitRepository: Mocked<GitHubGraphqlRateLimitRepository> =
    {
      getRemainingRequestCount: jest.fn().mockResolvedValue(null),
    };
  return {
    useCase: new StartPreparationUseCase(
      projectRepository,
      issueRepository,
      localCommandRunner,
      claudeTokenUsageRepository,
      takeOwnershipSpawnRepository,
      gitHubGraphqlRateLimitRepository,
      {
        findBranchNameByIssue: async (): Promise<string | null> => null,
      } satisfies IssueLatestSessionBranchRepository,
    ),
    issueRepository,
    localCommandRunner,
    runCommand,
    claudeTokenUsageRepository,
    reserveTokenLaunchSlot,
  };
};

const runPreparation = (useCase: StartPreparationUseCase) =>
  useCase.run({
    projectUrl: PROJECT_URL,
    defaultAgentName: 'agent1',
    defaultLlmModelName: 'claude-opus',
    defaultLlmAgentName: null,
    configFilePath: '/path/to/config.yml',
    maximumPreparingIssuesCount: null,
    allowedIssueAuthors: ['testuser'],
    manager: 'manager-user',
    codexHomeCandidates: null,
    labelsAsLlmAgentName: null,
    normalConcurrentLimit: 6,
  });

describe('StartPreparationUseCase current OAuth token choice', () => {
  const nowEpochSeconds = 1_800_000_000;

  it.each([
    {
      title: 'chooses the candidate with the earliest seven-day reset',
      reservationResults: [true],
      expectedToken: 'token-a',
    },
    {
      title: 'uses the next candidate when the first reservation is denied',
      reservationResults: [false, true],
      expectedToken: 'token-b',
    },
  ])('$title', async ({ reservationResults, expectedToken }) => {
    const reserveTokenLaunchSlot = jest
      .fn()
      .mockImplementation(async () => reservationResults.shift() ?? false);
    const harness = createHarness(
      [
        createUsage('token-a', nowEpochSeconds + 100),
        createUsage('token-b', nowEpochSeconds + 200),
      ],
      reserveTokenLaunchSlot,
    );

    await runPreparation(harness.useCase);

    expect(reserveTokenLaunchSlot).toHaveBeenCalledWith(
      expect.objectContaining({ token: expectedToken, issueUrl: ISSUE_URL }),
    );
    expect(harness.runCommand).toHaveBeenCalledTimes(1);
    expect(harness.runCommand.mock.calls[0][2]).toEqual({
      env: {
        AW_LAUNCH_ID: awLaunchIdPattern,
        CLAUDE_CODE_OAUTH_TOKEN: expectedToken,
        ANTHROPIC_BASE_URL: PROXY_BASE_URL,
      },
    });
  });

  it('passes the reserved token to the aw launch environment', async () => {
    const harness = createHarness([
      createUsage('token-a', nowEpochSeconds + 100),
      createUsage('token-b', nowEpochSeconds + 200),
    ]);

    await runPreparation(harness.useCase);

    expect(harness.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-a' },
    });
  });

  it('reverts to Awaiting Workspace and does not launch aw when no candidate has a slot', async () => {
    const harness = createHarness(
      [
        createUsage('token-a', nowEpochSeconds + 100),
        createUsage('token-b', nowEpochSeconds + 200),
      ],
      jest.fn().mockResolvedValue(true),
      { 'token-a': 6, 'token-b': 6 },
    );

    await runPreparation(harness.useCase);

    expect(harness.runCommand).not.toHaveBeenCalled();
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      '1',
    );
  });
});
