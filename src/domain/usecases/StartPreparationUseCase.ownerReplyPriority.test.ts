import { mock, type MockProxy } from 'jest-mock-extended';
import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { IssueLatestSessionBranchRepository } from './adapter-interfaces/IssueLatestSessionBranchRepository';
import type {
  IssueComment,
  IssueRepository,
} from './adapter-interfaces/IssueRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import type { TakeOwnershipSpawnRepository } from './adapter-interfaces/TakeOwnershipSpawnRepository';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import { StartPreparationUseCase } from './StartPreparationUseCase';

const OWNER = 'owner-user';

const createIssue = (number: number): Issue => ({
  nameWithOwner: 'sample-org/sample-repo',
  number,
  title: `Sample issue ${number}`,
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: 'Default Story',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: `https://github.com/sample-org/sample-repo/issues/${number}`,
  assignees: ['manager'],
  labels: ['category:impl'],
  org: 'sample-org',
  repo: 'sample-repo',
  body: '',
  itemId: `item-${number}`,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2020-01-01T00:00:00Z'),
  author: OWNER,
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const createProject = (): Project => ({
  id: 'project',
  url: 'https://github.com/users/sample-user/projects/1',
  databaseId: 1,
  name: 'Sample Project',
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
  agent: null,
});

const agentReportComment = (createdAt: string): IssueComment => ({
  id: 1,
  author: OWNER,
  body: 'From: :robot: sample-agent (sample-model)\n\n## Executive summary',
  createdAt: new Date(createdAt),
});

const ownerReplyComment = (createdAt: string): IssueComment => ({
  id: 2,
  author: OWNER,
  body: 'Please go ahead with the sample change.',
  createdAt: new Date(createdAt),
});

const createHarness = (
  issues: Issue[],
  commentsByUrl: Record<string, IssueComment[]>,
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
  issueRepository.getIssueOrPullRequestComments.mockImplementation(
    async (url) => commentsByUrl[url] ?? [],
  );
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
      Promise<{ stdout: string; stderr: string; exitCode: number }>,
      RunCommandCall
    >()
    .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
  const localCommandRunner: jest.Mocked<LocalCommandRunner> = {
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
  const projectRepository: jest.Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  > = {
    getByUrl: jest.fn().mockResolvedValue(createProject()),
    createField: jest.fn().mockResolvedValue(undefined),
    updateAgentList: jest.fn().mockResolvedValue([]),
  };
  const spawnRepository: jest.Mocked<TakeOwnershipSpawnRepository> = {
    listSpawns: jest.fn().mockReturnValue([]),
    listRunningIssueUrls: jest.fn().mockReturnValue([]),
  };
  const rateLimitRepository: jest.Mocked<GitHubGraphqlRateLimitRepository> = {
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
  return { useCase, issueRepository, runCommand };
};

const parameters = (maximumPreparingIssuesCount: number) => ({
  projectUrl: 'https://github.com/users/sample-user/projects/1',
  defaultAgentName: 'agent',
  defaultLlmModelName: 'sample-model',
  defaultLlmAgentName: null,
  configFilePath: 'config.yml',
  maximumPreparingIssuesCount,
  allowedIssueAuthors: [OWNER],
  manager: 'manager',
  codexHomeCandidates: null,
  labelsAsLlmAgentName: null,
  agents: null,
  normalConcurrentLimit: 6,
  minimumIssueAgeMs: 0,
});

type RunCommandCall = [
  string,
  string[],
  { env?: Record<string, string> } | undefined,
];

const launchedUrlsInOrder = (runCommand: jest.Mock<unknown, RunCommandCall>) =>
  runCommand.mock.calls.map((call) => call[1][0]);

const envOf = (
  runCommand: jest.Mock<unknown, RunCommandCall>,
  url: string,
): Record<string, string> | undefined =>
  runCommand.mock.calls.find((call) => call[1][0] === url)?.[2]?.env;

describe('StartPreparationUseCase.run owner-reply dispatch priority', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('launches the owner-replied item first with AW_PRIORITY_DISPATCH=1 when only one slot is free', async () => {
    const plain = createIssue(1);
    const replied = createIssue(2);
    const harness = createHarness([plain, replied], {
      [plain.url]: [agentReportComment('2026-01-01T00:00:00Z')],
      [replied.url]: [
        agentReportComment('2026-01-01T00:00:00Z'),
        ownerReplyComment('2026-01-02T00:00:00Z'),
      ],
    });

    const result = await harness.useCase.run({
      ...parameters(1),
    });

    expect(launchedUrlsInOrder(harness.runCommand)).toEqual([replied.url]);
    expect(envOf(harness.runCommand, replied.url)).toMatchObject({
      AW_PRIORITY_DISPATCH: '1',
    });
    expect(result.spawnedIssueUrls).toEqual([replied.url]);
  });

  it('launches owner-replied items oldest reply first ahead of the other items', async () => {
    const plain = createIssue(1);
    const newerReply = createIssue(2);
    const olderReply = createIssue(3);
    const harness = createHarness([plain, newerReply, olderReply], {
      [newerReply.url]: [ownerReplyComment('2026-01-05T00:00:00Z')],
      [olderReply.url]: [ownerReplyComment('2026-01-03T00:00:00Z')],
    });

    await harness.useCase.run({ ...parameters(3) });

    expect(launchedUrlsInOrder(harness.runCommand)).toEqual([
      olderReply.url,
      newerReply.url,
      plain.url,
    ]);
    expect(envOf(harness.runCommand, plain.url)?.AW_PRIORITY_DISPATCH).toBe(
      undefined,
    );
  });

  it('does not set the priority env when the newest comment is the agent report', async () => {
    const issue = createIssue(1);
    const harness = createHarness([issue], {
      [issue.url]: [
        ownerReplyComment('2026-01-01T00:00:00Z'),
        agentReportComment('2026-01-02T00:00:00Z'),
      ],
    });

    await harness.useCase.run({ ...parameters(1) });

    expect(launchedUrlsInOrder(harness.runCommand)).toEqual([issue.url]);
    expect(envOf(harness.runCommand, issue.url)?.AW_PRIORITY_DISPATCH).toBe(
      undefined,
    );
  });

  it('records a comment read failure for one candidate and still launches the other candidate', async () => {
    const failedIssue = createIssue(1);
    const remainingIssue = createIssue(2);
    const harness = createHarness([failedIssue, remainingIssue], {
      [remainingIssue.url]: [ownerReplyComment('2026-01-02T00:00:00Z')],
    });
    const commentReadFailure = new Error('comment read failed');
    harness.issueRepository.getIssueOrPullRequestComments.mockImplementation(
      async (url) => {
        if (url === failedIssue.url) {
          throw commentReadFailure;
        }
        return [ownerReplyComment('2026-01-02T00:00:00Z')];
      },
    );

    const thrown = await harness.useCase.run({ ...parameters(2) }).then(
      () => null,
      (error: unknown) => error,
    );

    expect(launchedUrlsInOrder(harness.runCommand)).toEqual([
      remainingIssue.url,
      failedIssue.url,
    ]);
    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
  });

  it.each([{ allowedIssueAuthors: null }, { allowedIssueAuthors: [] }])(
    'reads no comments and launches nothing when allowedIssueAuthors is $allowedIssueAuthors',
    async ({ allowedIssueAuthors }) => {
      const firstIssue = createIssue(1);
      const secondIssue = createIssue(2);
      const harness = createHarness([firstIssue, secondIssue], {
        [firstIssue.url]: [ownerReplyComment('2026-01-01T00:00:00Z')],
        [secondIssue.url]: [ownerReplyComment('2026-01-02T00:00:00Z')],
      });

      await harness.useCase.run({
        ...parameters(2),
        allowedIssueAuthors,
      });

      expect(
        harness.issueRepository.getIssueOrPullRequestComments,
      ).not.toHaveBeenCalled();
      expect(launchedUrlsInOrder(harness.runCommand)).toEqual([]);
    },
  );
});
