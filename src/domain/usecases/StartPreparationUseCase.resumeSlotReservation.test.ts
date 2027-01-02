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
import type { PreviousDispatchOauthTokenRepository } from './adapter-interfaces/PreviousDispatchOauthTokenRepository';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { StartPreparationUseCase } from './StartPreparationUseCase';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;
type ReservationArguments = Parameters<
  ClaudeTokenUsageRepository['reserveTokenLaunchSlot']
>[0];

const PROJECT_URL = 'https://github.com/users/user/projects/1';
const ISSUE_URL = 'https://github.com/user/repo/issues/1';
const PROXY_BASE_URL = 'http://127.0.0.1:8787';
const NORMAL_CONCURRENT_LIMIT = 60;
const TOKEN_A = 'token-a';
const TOKEN_B = 'token-b';
const FINGERPRINT_BY_TOKEN: Record<string, string> = {
  [TOKEN_A]: 'aaaaaaaaaaaaaaaa',
  [TOKEN_B]: 'bbbbbbbbbbbbbbbb',
};

const createMockIssue = (overrides: Partial<Issue> = {}): Issue => ({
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
  ...overrides,
});

const createMockProject = (): Project => ({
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

const createMockStoryObjectMap = (issues: Issue[]): StoryObjectMap => {
  const map: StoryObjectMap = new Map();
  map.set('Default Story', {
    story: {
      id: 'story-1',
      name: 'Default Story',
      color: 'BLUE',
      description: '',
    },
    storyIssue: null,
    issues: issues.map((issue) => ({ ...issue, story: 'Default Story' })),
  });
  return map;
};

const createUsage = (
  token: string,
  sevenDayUtilization = 0,
): ClaudeTokenUsage => ({
  name: token,
  token,
  fiveHourUtilization: 0,
  sevenDayUtilization,
  blocked: false,
  rejected: false,
  fiveHourRejected: false,
  blockedUntilEpoch: 0,
  modelWeeklyLimits: {
    seven_day: {
      rejected: false,
      resetsAt: Math.floor(Date.now() / 1000) + 259200,
    },
  },
});

const createHarness = ({
  inFlightCounts = {},
  tokenUsages = [createUsage(TOKEN_A), createUsage(TOKEN_B)],
  reservationResults = [true],
  previousRecord = null,
}: {
  inFlightCounts?: Record<string, number>;
  tokenUsages?: ClaudeTokenUsage[];
  reservationResults?: boolean[];
  previousRecord?: {
    tokenFingerprint: string;
    lastDispatchEndedAtEpochSeconds: number;
    diagnostic: string | null;
  } | null;
} = {}) => {
  const issue = createMockIssue();
  const projectRepository: Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  > = {
    getByUrl: jest.fn().mockResolvedValue(createMockProject()),
    createField: jest.fn().mockResolvedValue(undefined),
    updateAgentList: jest.fn().mockResolvedValue([]),
  };
  const issueRepository: MockProxy<IssueRepository> = mock<IssueRepository>();
  issueRepository.getStoryObjectMap.mockResolvedValue(
    createMockStoryObjectMap([issue]),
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
  const reserveTokenLaunchSlot = jest
    .fn<Promise<boolean>, [ReservationArguments]>()
    .mockImplementation(async () => reservationResults.shift() ?? false);
  const claudeTokenUsageRepository: ClaudeTokenUsageRepository = {
    ensureObservable: jest.fn().mockResolvedValue(undefined),
    getAvailableTokenUsages: jest.fn().mockResolvedValue(tokenUsages),
    getTokenInFlightCounts: jest.fn().mockResolvedValue(inFlightCounts),
    proxyBaseUrl: jest.fn().mockReturnValue(PROXY_BASE_URL),
    reserveTokenLaunchSlot,
  };
  const previousDispatchOauthTokenRepository: jest.Mocked<PreviousDispatchOauthTokenRepository> =
    {
      fingerprintOfToken: jest.fn(
        (token: string) => FINGERPRINT_BY_TOKEN[token],
      ),
      readPreviousDispatchRecord: jest.fn().mockReturnValue(previousRecord),
      writeSelectedTokenFingerprint: jest.fn().mockReturnValue(null),
    };
  const graphqlRateLimitRepository = mock<GitHubGraphqlRateLimitRepository>();
  graphqlRateLimitRepository.getRemainingRequestCount.mockResolvedValue(null);
  const issueLatestSessionBranchRepository =
    mock<IssueLatestSessionBranchRepository>();
  issueLatestSessionBranchRepository.findBranchNameByIssue.mockResolvedValue(
    null,
  );
  const useCase = new StartPreparationUseCase(
    projectRepository,
    issueRepository,
    localCommandRunner,
    claudeTokenUsageRepository,
    {
      listSpawns: jest.fn().mockReturnValue([]),
      listRunningIssueUrls: jest.fn().mockReturnValue([]),
    },
    graphqlRateLimitRepository,
    issueLatestSessionBranchRepository,
    undefined,
    undefined,
    previousDispatchOauthTokenRepository,
  );
  return { useCase, runCommand, reserveTokenLaunchSlot };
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
    normalConcurrentLimit: NORMAL_CONCURRENT_LIMIT,
  });

const previousRecord = (token: string, ageSeconds = 1800) => ({
  tokenFingerprint: FINGERPRINT_BY_TOKEN[token],
  lastDispatchEndedAtEpochSeconds: Math.floor(Date.now() / 1000) - ageSeconds,
  diagnostic: null,
});

const selectedToken = (
  harness: ReturnType<typeof createHarness>,
): string | undefined =>
  harness.runCommand.mock.calls[0]?.[2]?.env?.CLAUDE_CODE_OAUTH_TOKEN;

describe('StartPreparationUseCase resume slot reservation', () => {
  it.each([
    {
      title: 'moves a new task to the second token at the fill limit',
      inFlightCounts: { [TOKEN_A]: 50, [TOKEN_B]: 0 },
      expectedToken: TOKEN_B,
    },
    {
      title: 'keeps a new task on the first token below the fill limit',
      inFlightCounts: { [TOKEN_A]: 49, [TOKEN_B]: 0 },
      expectedToken: TOKEN_A,
    },
    {
      title:
        'uses the first token remaining slot when every token reaches the fill limit',
      inFlightCounts: { [TOKEN_A]: 50, [TOKEN_B]: 50 },
      expectedToken: TOKEN_A,
    },
  ])('$title', async ({ inFlightCounts, expectedToken }) => {
    const harness = createHarness({ inFlightCounts });
    await runPreparation(harness.useCase);
    expect(selectedToken(harness)).toBe(expectedToken);
  });

  it.each([
    { inFlightCount: 50, expectedLimit: NORMAL_CONCURRENT_LIMIT },
    { inFlightCount: 59, expectedLimit: NORMAL_CONCURRENT_LIMIT },
  ])(
    'keeps a resume on its previous token at $inFlightCount in flight',
    async ({ inFlightCount, expectedLimit }) => {
      const harness = createHarness({
        inFlightCounts: { [TOKEN_A]: inFlightCount },
        previousRecord: previousRecord(TOKEN_A),
      });
      await runPreparation(harness.useCase);
      expect(selectedToken(harness)).toBe(TOKEN_A);
      expect(harness.reserveTokenLaunchSlot).toHaveBeenCalledWith(
        expect.objectContaining({
          token: TOKEN_A,
          concurrentLimit:
            expectedLimit + (inFlightCount === expectedLimit ? 1 : 0),
        }),
      );
    },
  );

  it.each([
    {
      inFlightCount: NORMAL_CONCURRENT_LIMIT,
      expectedToken: TOKEN_A,
    },
    {
      inFlightCount: NORMAL_CONCURRENT_LIMIT + 1,
      expectedToken: TOKEN_B,
    },
  ])(
    'starts a resume at $inFlightCount in flight on the expected token',
    async ({ inFlightCount, expectedToken }) => {
      const harness = createHarness({
        inFlightCounts: { [TOKEN_A]: inFlightCount, [TOKEN_B]: 0 },
        previousRecord: previousRecord(TOKEN_A),
      });
      await runPreparation(harness.useCase);
      expect(selectedToken(harness)).toBe(expectedToken);
    },
  );

  it.each([
    { inFlightCount: 29, expectedToken: TOKEN_A },
    { inFlightCount: 30, expectedToken: undefined },
  ])(
    'keeps a 90% weekly-utilization token at its tapered limit of 30 rather than the fill limit of 50 ($inFlightCount in flight)',
    async ({ inFlightCount, expectedToken }) => {
      const harness = createHarness({
        inFlightCounts: { [TOKEN_A]: inFlightCount, [TOKEN_B]: 60 },
        tokenUsages: [createUsage(TOKEN_A, 0.9), createUsage(TOKEN_B)],
      });
      await runPreparation(harness.useCase);
      expect(selectedToken(harness)).toBe(expectedToken);
    },
  );

  it.each([
    { token: TOKEN_A, inFlightCount: 0, currentLimit: NORMAL_CONCURRENT_LIMIT },
    {
      token: TOKEN_A,
      inFlightCount: 59,
      currentLimit: NORMAL_CONCURRENT_LIMIT,
    },
    {
      token: TOKEN_A,
      inFlightCount: 60,
      currentLimit: NORMAL_CONCURRENT_LIMIT,
    },
    { token: TOKEN_B, inFlightCount: 0, currentLimit: NORMAL_CONCURRENT_LIMIT },
  ])(
    'never reserves a new task beyond the current limit for $token at $inFlightCount in flight',
    async ({ token, inFlightCount, currentLimit }) => {
      const otherToken = token === TOKEN_A ? TOKEN_B : TOKEN_A;
      const harness = createHarness({
        inFlightCounts: { [token]: inFlightCount, [otherToken]: 60 },
      });
      await runPreparation(harness.useCase);
      const reservation = harness.reserveTokenLaunchSlot.mock.calls[0]?.[0];
      if (reservation !== undefined) {
        expect(inFlightCount + 1).toBeLessThanOrEqual(
          Math.min(currentLimit, reservation.concurrentLimit),
        );
      } else {
        expect(harness.runCommand).not.toHaveBeenCalled();
      }
    },
  );

  it('can select a token denied during the fill-limit phase during the full-limit fallback phase', async () => {
    const reserveTokenLaunchSlot = jest
      .fn<Promise<boolean>, [ReservationArguments]>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const harness = createHarness({
      inFlightCounts: { [TOKEN_A]: 0, [TOKEN_B]: 50 },
      reservationResults: [],
    });
    harness.reserveTokenLaunchSlot.mockImplementation(reserveTokenLaunchSlot);
    await runPreparation(harness.useCase);
    expect(
      harness.reserveTokenLaunchSlot.mock.calls.map(([call]) => call.token),
    ).toEqual([TOKEN_A, TOKEN_A]);
    expect(selectedToken(harness)).toBe(TOKEN_A);
  });
});
