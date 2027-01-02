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
import type { TakeOwnershipSpawnRepository } from './adapter-interfaces/TakeOwnershipSpawnRepository';
import { StartPreparationUseCase } from './StartPreparationUseCase';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;
type ReserveTokenLaunchSlotArguments = Parameters<
  ClaudeTokenUsageRepository['reserveTokenLaunchSlot']
>[0];

const ISSUE_URL = 'https://github.com/user/repo/issues/1';
const PROJECT_URL = 'https://github.com/users/user/projects/1';
const PROXY_BASE_URL = 'http://127.0.0.1:8787';
const AGENT_NAME = 'agent1';
const TOKEN_A = 'token-a';
const TOKEN_B = 'token-b';
const FINGERPRINT_BY_TOKEN: Record<string, string> = {
  [TOKEN_A]: 'aaaaaaaaaaaaaaaa',
  [TOKEN_B]: 'bbbbbbbbbbbbbbbb',
};
const NOW = new Date('2026-12-05T00:00:00.000Z');
const NOW_EPOCH_SECONDS = Math.floor(NOW.getTime() / 1000);
const SESSION_NAME = `${ISSUE_URL}/${AGENT_NAME}`;

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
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

const rejectedUsage = (token: string, resetsAt: number): ClaudeTokenUsage => ({
  ...createUsage(token, resetsAt),
  fiveHourRejected: true,
});

const createStoryObjectMap = (issues: Issue[]): StoryObjectMap => {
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

const createHarness = ({
  previousRecord,
  issues = [createIssue()],
  previousRecordsBySessionName = {},
  inFlightCounts = {},
  reservationResults = [true],
  rejectedPreviousToken = false,
  usageOverrides = {},
  registeredTokens = [TOKEN_A, TOKEN_B],
  issueComments = [],
}: {
  previousRecord: {
    tokenFingerprint: string | null;
    lastDispatchEndedAtEpochSeconds: number | null;
    apiErrorEndedAtEpochSeconds?: number | null;
    diagnostic: string | null;
  };
  previousRecordsBySessionName?: Record<
    string,
    {
      tokenFingerprint: string | null;
      lastDispatchEndedAtEpochSeconds: number | null;
      apiErrorEndedAtEpochSeconds?: number | null;
      diagnostic: string | null;
    }
  >;
  issues?: Issue[];
  inFlightCounts?: Record<string, number>;
  reservationResults?: boolean[];
  rejectedPreviousToken?: boolean;
  usageOverrides?: Record<string, Partial<ClaudeTokenUsage>>;
  registeredTokens?: string[];
  issueComments?: Array<{
    id: number;
    author: string;
    body: string;
    createdAt: Date;
  }>;
}) => {
  const issue = issues[0] ?? createIssue();
  const projectRepository: Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  > = {
    getByUrl: jest.fn().mockResolvedValue(createProject()),
    createField: jest.fn().mockResolvedValue(undefined),
    updateAgentList: jest.fn().mockResolvedValue([]),
  };
  const issueRepository: MockProxy<IssueRepository> = mock<IssueRepository>();
  issueRepository.getStoryObjectMap.mockResolvedValue(
    createStoryObjectMap(issues),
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
  issueRepository.getIssueOrPullRequestComments.mockResolvedValue(
    issueComments,
  );
  issueRepository.setIssueAgentField.mockResolvedValue('applied');
  issueRepository.removeLabel.mockResolvedValue(undefined);
  issueRepository.getIssueByUrl.mockResolvedValue(issue);
  issueRepository.get.mockResolvedValue(issue);
  issueRepository.removeIssueFromProjectCache.mockResolvedValue(undefined);
  issueRepository.appendIssueToProjectCache.mockResolvedValue(undefined);
  const localCommandRunner: Mocked<LocalCommandRunner> = {
    runCommand: jest
      .fn()
      .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
    spawnInteractive: jest.fn(),
  };
  const reserveTokenLaunchSlot = jest
    .fn<Promise<boolean>, [ReserveTokenLaunchSlotArguments]>()
    .mockImplementation(async () => reservationResults.shift() ?? false);
  const claudeTokenUsageRepository: ClaudeTokenUsageRepository = {
    ensureObservable: jest.fn().mockResolvedValue(undefined),
    getAvailableTokenUsages: jest.fn().mockResolvedValue(
      registeredTokens.map((token, index) => ({
        ...(rejectedPreviousToken && token === TOKEN_B
          ? rejectedUsage(token, NOW_EPOCH_SECONDS + 100 + index)
          : createUsage(token, NOW_EPOCH_SECONDS + 100 + index)),
        ...usageOverrides[token],
      })),
    ),
    getTokenInFlightCounts: jest.fn().mockResolvedValue(inFlightCounts),
    proxyBaseUrl: jest.fn().mockReturnValue(PROXY_BASE_URL),
    reserveTokenLaunchSlot,
  };
  const writeSelectedTokenFingerprint = jest.fn().mockReturnValue(null);
  const writeApiErrorTokenFingerprint = jest.fn().mockReturnValue(null);
  const previousDispatchOauthTokenRepository: jest.Mocked<PreviousDispatchOauthTokenRepository> =
    {
      fingerprintOfToken: jest.fn(
        (token: string) => FINGERPRINT_BY_TOKEN[token],
      ),
      readPreviousDispatchRecord: jest.fn(
        (sessionName: string) =>
          previousRecordsBySessionName[sessionName] ?? previousRecord,
      ),
      writeSelectedTokenFingerprint,
      writeApiErrorTokenFingerprint,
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
      undefined,
      undefined,
      previousDispatchOauthTokenRepository,
    ),
    localCommandRunner,
    issueRepository,
    previousDispatchOauthTokenRepository,
    writeSelectedTokenFingerprint,
    writeApiErrorTokenFingerprint,
    reserveTokenLaunchSlot,
  };
};

const runPreparation = (useCase: StartPreparationUseCase) =>
  useCase.run({
    projectUrl: PROJECT_URL,
    defaultAgentName: AGENT_NAME,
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

describe('StartPreparationUseCase previous dispatch OAuth token preference', () => {
  let consoleLog: jest.SpyInstance<void, unknown[]>;
  let consoleError: jest.SpyInstance<void, unknown[]>;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    consoleLog = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleLog.mockRestore();
    consoleError.mockRestore();
    jest.useRealTimers();
  });

  it.each([
    {
      title: 'keeps the token at exactly 3600 seconds',
      lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
      expectedToken: TOKEN_B,
    },
    {
      title: 'falls back after 3601 seconds',
      lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3601,
      expectedToken: TOKEN_A,
    },
    {
      title: 'falls back when the previous dispatch has not ended',
      lastDispatchEndedAtEpochSeconds: null,
      expectedToken: TOKEN_A,
    },
  ])('$title', async ({ lastDispatchEndedAtEpochSeconds, expectedToken }) => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds,
        diagnostic: null,
      },
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: expectedToken }),
    );
    expect(
      harness.localCommandRunner.runCommand.mock.calls[0][2],
    ).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: expectedToken },
    });
  });

  it('reserves only the kept token when its reservation succeeds', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
      reservationResults: [true, true],
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot).toHaveBeenCalledTimes(1);
    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: TOKEN_B }),
    );
    expect(
      harness.localCommandRunner.runCommand.mock.calls[0][2],
    ).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN_B },
    });
  });

  it('does not keep a previous token whose five-hour window was rejected', async () => {
    const harness = createHarness({
      rejectedPreviousToken: true,
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: TOKEN_A }),
    );
  });

  it('keeps the previous token at its concurrent limit with one extra reservation slot', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
      inFlightCounts: { [TOKEN_B]: 6 },
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: TOKEN_B, concurrentLimit: 7 }),
    );
    expect(harness.reserveTokenLaunchSlot).toHaveBeenCalledTimes(1);
  });

  it('falls back when reservation of the previous token is denied', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
      reservationResults: [false, true],
    });

    await runPreparation(harness.useCase);

    expect(
      harness.reserveTokenLaunchSlot.mock.calls.map(([call]) => call.token),
    ).toEqual([TOKEN_B, TOKEN_A]);
    expect(
      harness.localCommandRunner.runCommand.mock.calls[0][2],
    ).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN_A },
    });
  });

  it('falls back when the previous token is not a current candidate', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: 'fp-token-not-current',
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: TOKEN_A }),
    );
  });

  it.each<{
    title: string;
    inFlightCounts: Record<string, number>;
    usageOverrides: Record<string, Partial<ClaudeTokenUsage>>;
    reason: string;
    previousTokenFingerprint?: string;
  }>([
    {
      title: 'running count exceeds the concurrent limit',
      inFlightCounts: { [TOKEN_B]: 7 },
      usageOverrides: {},
      reason: 'concurrent limit exceeded',
    },
    {
      title: 'the previous token is at its weekly limit',
      inFlightCounts: {},
      usageOverrides: {
        [TOKEN_B]: {
          modelWeeklyLimits: {
            seven_day: { rejected: true, resetsAt: NOW_EPOCH_SECONDS + 200 },
          },
        },
      },
      reason: 'weekly limit reached',
    },
    {
      title: 'the previous token is at its five-hour limit',
      inFlightCounts: {},
      usageOverrides: { [TOKEN_B]: { fiveHourRejected: true } },
      reason: '5-hour limit reached',
    },
    {
      title: 'the previous token is blocked',
      inFlightCounts: {},
      usageOverrides: { [TOKEN_B]: { blocked: true } },
      reason: 'token blocked',
    },
    {
      title: 'the previous token is in cooldown',
      inFlightCounts: {},
      usageOverrides: {
        [TOKEN_B]: { blockedUntilEpoch: NOW_EPOCH_SECONDS + 1 },
      },
      reason: 'token in cooldown',
    },
    {
      title: 'the previous token reservation is denied',
      inFlightCounts: {},
      usageOverrides: {},
      reason: 'reservation denied',
    },
    {
      title: 'the previous token is no longer registered',
      inFlightCounts: {},
      usageOverrides: {},
      previousTokenFingerprint: 'fp-token-not-current',
      reason: 'token no longer registered',
    },
    {
      title: 'multiple conditions hold and the first precedence reason applies',
      inFlightCounts: { [TOKEN_B]: 7 },
      usageOverrides: {
        [TOKEN_B]: {
          blocked: true,
          blockedUntilEpoch: NOW_EPOCH_SECONDS + 1,
          fiveHourRejected: true,
          modelWeeklyLimits: {
            seven_day: { rejected: true, resetsAt: NOW_EPOCH_SECONDS + 200 },
          },
        },
      },
      reason: 'token blocked',
    },
  ])(
    'logs the exact not-kept reason when $title',
    async ({
      inFlightCounts,
      usageOverrides,
      reason,
      previousTokenFingerprint = FINGERPRINT_BY_TOKEN[TOKEN_B],
      title,
    }) => {
      const harness = createHarness({
        previousRecord: {
          tokenFingerprint: previousTokenFingerprint,
          lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
          diagnostic: null,
        },
        inFlightCounts,
        usageOverrides,
        reservationResults:
          title === 'the previous token reservation is denied'
            ? [false, true]
            : [true],
      });

      await runPreparation(harness.useCase);

      expect(
        harness.reserveTokenLaunchSlot.mock.calls.map(([call]) => ({
          token: call.token,
          concurrentLimit: call.concurrentLimit,
        })),
      ).toEqual(
        title === 'the previous token is no longer registered'
          ? [{ token: TOKEN_A, concurrentLimit: 6 }]
          : title === 'the previous token reservation is denied'
            ? [
                { token: TOKEN_B, concurrentLimit: 6 },
                { token: TOKEN_A, concurrentLimit: 6 },
              ]
            : [{ token: TOKEN_A, concurrentLimit: 6 }],
      );
      const notKeptLog = `Did not keep previous dispatch token for ${SESSION_NAME} (${previousTokenFingerprint}): ${reason}.`;
      expect(consoleLog).toHaveBeenCalledWith(notKeptLog);
      expect(
        consoleLog.mock.calls.filter(([line]) => line === notKeptLog),
      ).toHaveLength(1);
      expect(consoleError).not.toHaveBeenCalled();
      expect(
        consoleLog.mock.calls
          .flat()
          .some((value) => String(value).includes(TOKEN_B)),
      ).toBe(false);
    },
  );

  it.each<{
    title: string;
    inFlightCounts: Record<string, number>;
    usageOverrides: Record<string, Partial<ClaudeTokenUsage>>;
    reason: string;
    previousTokenFingerprint?: string;
  }>([
    {
      title: 'running count exceeds the concurrent limit',
      inFlightCounts: { [TOKEN_B]: 7 },
      usageOverrides: {},
      reason: 'concurrent limit exceeded',
    },
    {
      title: 'the previous token is at its weekly limit',
      inFlightCounts: {},
      usageOverrides: {
        [TOKEN_B]: {
          modelWeeklyLimits: {
            seven_day: { rejected: true, resetsAt: NOW_EPOCH_SECONDS + 200 },
          },
        },
      },
      reason: 'weekly limit reached',
    },
    {
      title: 'the previous token is at its five-hour limit',
      inFlightCounts: {},
      usageOverrides: { [TOKEN_B]: { fiveHourRejected: true } },
      reason: '5-hour limit reached',
    },
    {
      title: 'the previous token is blocked',
      inFlightCounts: {},
      usageOverrides: { [TOKEN_B]: { blocked: true } },
      reason: 'token blocked',
    },
    {
      title: 'the previous token is in cooldown',
      inFlightCounts: {},
      usageOverrides: {
        [TOKEN_B]: { blockedUntilEpoch: NOW_EPOCH_SECONDS + 1 },
      },
      reason: 'token in cooldown',
    },
    {
      title: 'the previous token reservation is denied',
      inFlightCounts: {},
      usageOverrides: {},
      reason: 'reservation denied',
    },
    {
      title: 'the previous token is no longer registered',
      inFlightCounts: {},
      usageOverrides: {},
      previousTokenFingerprint: 'fp-token-not-current',
      reason: 'token no longer registered',
    },
    {
      title: 'multiple conditions hold and the first precedence reason applies',
      inFlightCounts: { [TOKEN_B]: 7 },
      usageOverrides: {
        [TOKEN_B]: {
          blocked: true,
          blockedUntilEpoch: NOW_EPOCH_SECONDS + 1,
          fiveHourRejected: true,
          modelWeeklyLimits: {
            seven_day: { rejected: true, resetsAt: NOW_EPOCH_SECONDS + 200 },
          },
        },
      },
      reason: 'token blocked',
    },
  ])(
    'logs the exact not-kept reason when $title',
    async ({
      inFlightCounts,
      usageOverrides,
      reason,
      previousTokenFingerprint = FINGERPRINT_BY_TOKEN[TOKEN_B],
      title,
    }) => {
      const harness = createHarness({
        previousRecord: {
          tokenFingerprint: previousTokenFingerprint,
          lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
          diagnostic: null,
        },
        inFlightCounts,
        usageOverrides,
        reservationResults:
          title === 'the previous token reservation is denied'
            ? [false, true]
            : [true],
      });

      await runPreparation(harness.useCase);

      expect(
        harness.reserveTokenLaunchSlot.mock.calls.map(([call]) => ({
          token: call.token,
          concurrentLimit: call.concurrentLimit,
        })),
      ).toEqual(
        title === 'the previous token is no longer registered'
          ? [{ token: TOKEN_A, concurrentLimit: 6 }]
          : title === 'the previous token reservation is denied'
            ? [
                { token: TOKEN_B, concurrentLimit: 6 },
                { token: TOKEN_A, concurrentLimit: 6 },
              ]
            : [{ token: TOKEN_A, concurrentLimit: 6 }],
      );
      const notKeptLog = `Did not keep previous dispatch token for ${SESSION_NAME} (${previousTokenFingerprint}): ${reason}.`;
      expect(consoleLog).toHaveBeenCalledWith(notKeptLog);
      expect(
        consoleLog.mock.calls.filter(([line]) => line === notKeptLog),
      ).toHaveLength(1);
      expect(consoleError).not.toHaveBeenCalled();
      expect(
        consoleLog.mock.calls
          .flat()
          .some((value) => String(value).includes(TOKEN_B)),
      ).toBe(false);
    },
  );

  it.each<{
    title: string;
    registeredTokens: string[];
    usageOverrides: Record<string, Partial<ClaudeTokenUsage>>;
    previousTokenFingerprint: string;
    reason: string;
  }>([
    {
      title: 'the only registered token is blocked',
      registeredTokens: [TOKEN_A],
      usageOverrides: { [TOKEN_A]: { blocked: true } },
      previousTokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
      reason: 'token blocked',
    },
    {
      title: 'the only registered token is in cooldown',
      registeredTokens: [TOKEN_A],
      usageOverrides: {
        [TOKEN_A]: { blockedUntilEpoch: NOW_EPOCH_SECONDS + 1 },
      },
      previousTokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
      reason: 'token in cooldown',
    },
    {
      title: 'the only registered token has reached its five-hour limit',
      registeredTokens: [TOKEN_A],
      usageOverrides: { [TOKEN_A]: { fiveHourRejected: true } },
      previousTokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
      reason: '5-hour limit reached',
    },
    {
      title: 'the only registered token has reached its weekly limit',
      registeredTokens: [TOKEN_A],
      usageOverrides: {
        [TOKEN_A]: {
          modelWeeklyLimits: {
            seven_day: { rejected: true, resetsAt: NOW_EPOCH_SECONDS + 100 },
          },
        },
      },
      previousTokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
      reason: 'weekly limit reached',
    },
    {
      title: 'no token is registered',
      registeredTokens: [],
      usageOverrides: {},
      previousTokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
      reason: 'token no longer registered',
    },
  ])(
    'logs the criterion 4 not-kept reason when $title and no Claude token is selectable',
    async ({
      registeredTokens,
      usageOverrides,
      previousTokenFingerprint,
      reason,
    }) => {
      const harness = createHarness({
        previousRecord: {
          tokenFingerprint: previousTokenFingerprint,
          lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
          diagnostic: null,
        },
        registeredTokens,
        usageOverrides,
      });

      await runPreparation(harness.useCase);

      const notKeptLog = `Did not keep previous dispatch token for ${SESSION_NAME} (${previousTokenFingerprint}): ${reason}.`;
      expect(consoleLog).toHaveBeenCalledWith(notKeptLog);
      expect(
        consoleLog.mock.calls.filter(([line]) => line === notKeptLog),
      ).toHaveLength(1);
      expect(harness.reserveTokenLaunchSlot).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
      expect(
        [...consoleLog.mock.calls, ...consoleError.mock.calls]
          .flat()
          .some((value) =>
            registeredTokens
              .concat([TOKEN_A, TOKEN_B])
              .some((token) => String(value).includes(token)),
          ),
      ).toBe(false);
    },
  );

  it.each([
    {
      title: 'no previous record',
      previousRecord: {
        tokenFingerprint: null,
        lastDispatchEndedAtEpochSeconds: null,
        diagnostic: null,
      },
    },
    {
      title: 'a previous dispatch older than 60 minutes',
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3601,
        diagnostic: null,
      },
    },
  ])(
    'does not log a not-kept reason for $title',
    async ({ previousRecord }) => {
      const harness = createHarness({ previousRecord });

      await runPreparation(harness.useCase);

      expect(consoleLog).not.toHaveBeenCalledWith(
        expect.stringContaining('Did not keep previous dispatch token'),
      );
    },
  );

  it.each<{
    title: string;
    inFlightCounts?: Record<string, number>;
    usageOverrides?: Record<string, Partial<ClaudeTokenUsage>>;
    lastDispatchEndedAtEpochSeconds?: number;
    expectedToken: string;
    expectedConcurrentLimit: number;
  }>([
    {
      title:
        'keeps the previous token when tapered slots are full below the weekly threshold',
      inFlightCounts: { [TOKEN_B]: 3 },
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.94,
          modelWeeklyLimits: {
            seven_day: {
              rejected: false,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_B,
      expectedConcurrentLimit: 6,
    },
    {
      title: 'falls back at the weekly threshold',
      inFlightCounts: { [TOKEN_B]: 3 },
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.95,
          modelWeeklyLimits: {
            seven_day: {
              rejected: false,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_A,
      expectedConcurrentLimit: 6,
    },
    {
      title: 'keeps the previous token at the normal concurrent limit',
      inFlightCounts: { [TOKEN_B]: 6 },
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.94,
          modelWeeklyLimits: {
            seven_day: {
              rejected: false,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_B,
      expectedConcurrentLimit: 7,
    },
    {
      title: 'falls back above the normal concurrent limit',
      inFlightCounts: { [TOKEN_B]: 7 },
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.94,
          modelWeeklyLimits: {
            seven_day: {
              rejected: false,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_A,
      expectedConcurrentLimit: 6,
    },
    {
      title: 'falls back when the five-hour limit is rejected',
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.94,
          fiveHourRejected: true,
          modelWeeklyLimits: {
            seven_day: {
              rejected: false,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_A,
      expectedConcurrentLimit: 6,
    },
    {
      title: 'falls back when the weekly limit is rejected',
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.94,
          modelWeeklyLimits: {
            seven_day: {
              rejected: true,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_A,
      expectedConcurrentLimit: 6,
    },
    {
      title: 'falls back when the previous dispatch is outside the window',
      lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3601,
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.94,
          modelWeeklyLimits: {
            seven_day: {
              rejected: false,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_A,
      expectedConcurrentLimit: 6,
    },
    {
      title: 'falls back when the previous token is blocked',
      usageOverrides: {
        [TOKEN_B]: {
          sevenDayUtilization: 0.94,
          blocked: true,
          modelWeeklyLimits: {
            seven_day: {
              rejected: false,
              resetsAt: NOW_EPOCH_SECONDS + 6 * 24 * 3600,
            },
          },
        },
      },
      expectedToken: TOKEN_A,
      expectedConcurrentLimit: 6,
    },
  ])(
    '$title',
    async ({
      inFlightCounts,
      usageOverrides,
      lastDispatchEndedAtEpochSeconds = NOW_EPOCH_SECONDS - 3600,
      expectedToken,
      expectedConcurrentLimit,
    }) => {
      const harness = createHarness({
        previousRecord: {
          tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
          lastDispatchEndedAtEpochSeconds,
          diagnostic: null,
        },
        inFlightCounts,
        usageOverrides,
      });

      await runPreparation(harness.useCase);

      expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          token: expectedToken,
          concurrentLimit: expectedConcurrentLimit,
        }),
      );
      expect(
        harness.localCommandRunner.runCommand.mock.calls[0][2],
      ).toMatchObject({
        env: { CLAUDE_CODE_OAUTH_TOKEN: expectedToken },
      });
    },
  );

  it('writes the selected token fingerprint after selection', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: null,
        lastDispatchEndedAtEpochSeconds: null,
        diagnostic: null,
      },
    });

    await runPreparation(harness.useCase);

    const { writeSelectedTokenFingerprint } = harness;
    expect(writeSelectedTokenFingerprint).toHaveBeenCalledTimes(1);
    expect(writeSelectedTokenFingerprint).toHaveBeenCalledWith(
      SESSION_NAME,
      FINGERPRINT_BY_TOKEN[TOKEN_A],
      NOW_EPOCH_SECONDS,
    );
  });

  it('logs the diagnostic and proceeds with the existing choice when reading the record fails', async () => {
    const diagnostic = 'record-reader: unavailable';
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: null,
        lastDispatchEndedAtEpochSeconds: null,
        diagnostic,
      },
    });

    await runPreparation(harness.useCase);

    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(diagnostic),
    );
    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: TOKEN_A }),
    );
  });

  it('logs the fingerprint when the previous token is kept', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
    });

    await runPreparation(harness.useCase);

    expect(consoleLog).toHaveBeenCalledWith(
      `Kept previous dispatch token for ${SESSION_NAME} (${FINGERPRINT_BY_TOKEN[TOKEN_B]}).`,
    );
  });

  it('never logs or writes the raw token value', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
    });

    await runPreparation(harness.useCase);

    const consoleArguments = [
      ...consoleLog.mock.calls,
      ...consoleError.mock.calls,
    ].flat();
    expect(
      consoleArguments.some((value) => String(value).includes(TOKEN_B)),
    ).toBe(false);
    const { writeSelectedTokenFingerprint } = harness;
    expect(writeSelectedTokenFingerprint).toHaveBeenCalledWith(
      SESSION_NAME,
      FINGERPRINT_BY_TOKEN[TOKEN_B],
      NOW_EPOCH_SECONDS,
    );
    expect(writeSelectedTokenFingerprint).not.toHaveBeenCalledWith(
      expect.anything(),
      TOKEN_B,
      expect.anything(),
    );
  });

  it('keeps a resumed token after an earlier issue exhausts Claude slots', async () => {
    const normalConcurrentLimit = 6;
    const keptConcurrentLimit = normalConcurrentLimit + 1;
    const issueOneUrl = 'https://github.com/user/repo/issues/1';
    const issueTwoUrl = 'https://github.com/user/repo/issues/2';
    const issueTwoSessionName = `${issueTwoUrl}/${AGENT_NAME}`;
    const issueOne = createIssue({
      url: issueOneUrl,
      number: 1,
      createdAt: new Date('2020-01-01T00:00:00Z'),
    });
    const issueTwo = createIssue({
      url: issueTwoUrl,
      number: 2,
      itemId: 'item-2',
      createdAt: new Date('2020-01-01T00:01:00Z'),
    });
    const harness = createHarness({
      issues: [issueOne, issueTwo],
      previousRecord: {
        tokenFingerprint: null,
        lastDispatchEndedAtEpochSeconds: null,
        diagnostic: null,
      },
      previousRecordsBySessionName: {
        [issueTwoSessionName]: {
          tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
          lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
          diagnostic: null,
        },
      },
      inFlightCounts: {
        [TOKEN_A]: normalConcurrentLimit - 1,
        [TOKEN_B]: normalConcurrentLimit,
      },
      reservationResults: [false, true],
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        token: TOKEN_B,
        concurrentLimit: keptConcurrentLimit,
      }),
    );
    expect(consoleLog).toHaveBeenCalledWith(
      `Kept previous dispatch token for ${issueTwoSessionName} (${FINGERPRINT_BY_TOKEN[TOKEN_B]}).`,
    );
    expect(consoleLog).not.toHaveBeenCalledWith(
      expect.stringContaining(
        `Did not keep previous dispatch token for ${issueTwoSessionName}`,
      ),
    );
  });
});

describe('StartPreparationUseCase token choice after an API error', () => {
  let consoleLog: jest.SpyInstance<void, unknown[]>;
  let consoleError: jest.SpyInstance<void, unknown[]>;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    consoleLog = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleLog.mockRestore();
    consoleError.mockRestore();
    jest.useRealTimers();
  });

  const apiErrorEndComment = (
    fingerprint: string,
    endedAtEpochSeconds: number = NOW_EPOCH_SECONDS - 60,
  ) => ({
    id: 10,
    author: 'testuser',
    body: `Auto Status Check: NO_REPORT_AGAIN 1/3\n\nNo completion comment was posted.\n\nAPI_ERROR_TOKEN_FINGERPRINT: ${fingerprint}`,
    createdAt: new Date(endedAtEpochSeconds * 1000),
  });

  it('does not keep the token whose dispatch ended in an API error and uses the other token', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
        diagnostic: null,
      },
      reservationResults: [true, true],
      issueComments: [apiErrorEndComment(FINGERPRINT_BY_TOKEN[TOKEN_B])],
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot).toHaveBeenCalledTimes(1);
    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: TOKEN_A }),
    );
  });

  it('keeps the previous token again once a later dispatch end carries no API error', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
        diagnostic: null,
      },
      reservationResults: [true, true],
      issueComments: [
        apiErrorEndComment(FINGERPRINT_BY_TOKEN[TOKEN_B]),
        {
          id: 11,
          author: 'testuser',
          body: 'Auto Status Check: SESSION_INTERRUPTED_BEFORE_COMPLETION (no next-step agent)',
          createdAt: new Date(NOW.getTime() - 30_000),
        },
      ],
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ token: TOKEN_B }),
    );
  });

  it.each([
    {
      name: 'the last dispatch end carries an API error token fingerprint',
      issueComments: [apiErrorEndComment(FINGERPRINT_BY_TOKEN[TOKEN_B])],
      expectedFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_B],
    },
    {
      name: 'the last dispatch end carries no API error token fingerprint',
      issueComments: [],
      expectedFingerprint: null,
    },
  ])(
    'writes the API error fingerprint of the issue comments into this host record when $name',
    async ({ issueComments, expectedFingerprint }) => {
      const harness = createHarness({
        previousRecord: {
          tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
          lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
          diagnostic: null,
        },
        reservationResults: [true, true],
        issueComments,
      });

      await runPreparation(harness.useCase);

      expect(harness.writeApiErrorTokenFingerprint).toHaveBeenCalledWith(
        expect.stringContaining('/'),
        expectedFingerprint,
        NOW_EPOCH_SECONDS,
        expectedFingerprint === null ? null : NOW_EPOCH_SECONDS - 60,
      );
    },
  );

  it('leaves the task in Awaiting Workspace when the failed token is the only usable one', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
        diagnostic: null,
      },
      registeredTokens: [TOKEN_A],
      issueComments: [apiErrorEndComment(FINGERPRINT_BY_TOKEN[TOKEN_A])],
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot).not.toHaveBeenCalled();
    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      '2',
    );
  });

  it('does not write a comment or change status while the only failed token is within its one-hour wait', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
        apiErrorEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3599,
        diagnostic: null,
      },
      registeredTokens: [TOKEN_A],
      issueComments: [apiErrorEndComment(FINGERPRINT_BY_TOKEN[TOKEN_A])],
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot).not.toHaveBeenCalled();
    expect(harness.issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('launches the only failed token after its one-hour wait', async () => {
    const harness = createHarness({
      previousRecord: {
        tokenFingerprint: FINGERPRINT_BY_TOKEN[TOKEN_A],
        lastDispatchEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 60,
        apiErrorEndedAtEpochSeconds: NOW_EPOCH_SECONDS - 3600,
        diagnostic: null,
      },
      registeredTokens: [TOKEN_A],
      issueComments: [
        apiErrorEndComment(
          FINGERPRINT_BY_TOKEN[TOKEN_A],
          NOW_EPOCH_SECONDS - 3600,
        ),
      ],
    });

    await runPreparation(harness.useCase);

    expect(harness.reserveTokenLaunchSlot).toHaveBeenCalledWith(
      expect.objectContaining({ token: TOKEN_A }),
    );
    expect(
      harness.localCommandRunner.runCommand.mock.calls[0][2],
    ).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN_A },
    });
  });
});
