import { mock, MockProxy } from 'jest-mock-extended';
import type { ClaudeTokenUsage } from '../entities/ClaudeTokenUsage';
import type { Issue } from '../entities/Issue';
import type { FieldOption, Project } from '../entities/Project';
import { NO_STORY_STORY_NAME } from '../entities/RequiredProjectField';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type { DispatchHostLoadRepository } from './adapter-interfaces/DispatchHostLoadRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { IssueLatestSessionBranchRepository } from './adapter-interfaces/IssueLatestSessionBranchRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import type { RelatedPullRequest } from './adapter-interfaces/IssueRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import type { TakeOwnershipSpawnRepository } from './adapter-interfaces/TakeOwnershipSpawnRepository';
import type { Comment } from '../entities/Comment';
import type { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';
import { IssueAgentCommentWakeUseCase } from './IssueAgentCommentWakeUseCase';
import { OwnerRepliedIssueRevertUseCase } from './OwnerRepliedIssueRevertUseCase';
import {
  DEFAULT_MINIMUM_ISSUE_AGE_MS,
  SPAWN_CANDIDATE_BRANCH_SOURCE_CONCURRENCY,
  SpawnCandidateExclusionReason,
  StartPreparationUseCase,
} from './StartPreparationUseCase';

type Mocked<T> = jest.Mocked<T> & jest.MockedObject<T>;

// StartPreparationUseCase.run() captures `new Date().toISOString()` immediately before spawning
// `aw`, so the exact value is not deterministic across test runs; every assertion on the full
// `awArgs` array matches this UTC ISO-8601 shape instead of a fixed string.
const DISPATCH_STARTED_AT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

class InMemoryIssueLatestSessionBranchRepository implements IssueLatestSessionBranchRepository {
  constructor(
    private readonly latestSessionBranchNameByIssueUrl: ReadonlyMap<
      string,
      string
    >,
  ) {}

  findBranchNameByIssue = async (
    issue: Pick<Issue, 'org' | 'repo' | 'number'>,
  ): Promise<string | null> =>
    this.latestSessionBranchNameByIssueUrl.get(
      `https://github.com/${issue.org}/${issue.repo}/issues/${issue.number}`,
    ) ?? null;
}

const createMockStoryObjectMap = (
  issues: Issue[],
  nonGrayDefaultStoryColor: FieldOption['color'] = 'BLUE',
): StoryObjectMap => {
  const map: StoryObjectMap = new Map();
  map.set('Default Story', {
    story: {
      id: 'story-1',
      name: 'Default Story',
      color: nonGrayDefaultStoryColor,
      description: '',
    },
    storyIssue: null,
    issues: issues.map((issue) =>
      issue.story === null ? { ...issue, story: 'Default Story' } : issue,
    ),
  });
  return map;
};

let createdIssuesByUrl = new Map<string, Issue>();

const createMockIssue = (overrides: Partial<Issue> = {}): Issue => {
  const issue = buildMockIssue(overrides);
  createdIssuesByUrl.set(issue.url, issue);
  return issue;
};

const buildMockIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'user/repo',
  number: 1,
  title: 'Test Issue',
  state: 'OPEN',
  status: 'Backlog',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/user/repo/issues/1',
  assignees: ['manager-user'],
  labels: [],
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
  url: 'https://github.com/users/user/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: [
      { id: '1', name: 'Awaiting Workspace', color: 'GRAY', description: '' },
      { id: '2', name: 'Preparation', color: 'YELLOW', description: '' },
      { id: '3', name: 'Done', color: 'GREEN', description: '' },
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

describe('StartPreparationUseCase', () => {
  let useCase: StartPreparationUseCase;
  let mockProjectRepository: Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  >;
  let mockIssueRepository: MockProxy<IssueRepository>;
  let mockLocalCommandRunner: Mocked<LocalCommandRunner>;
  let mockClaudeTokenUsageRepository: Mocked<ClaudeTokenUsageRepository>;
  let mockTakeOwnershipSpawnRepository: Mocked<TakeOwnershipSpawnRepository>;
  let mockGitHubGraphqlRateLimitRepository: Mocked<GitHubGraphqlRateLimitRepository>;
  let mockProject: Project;
  beforeEach(() => {
    jest.resetAllMocks();
    createdIssuesByUrl = new Map<string, Issue>();
    mockProject = createMockProject();
    mockProjectRepository = {
      getByUrl: jest.fn(),
      createField: jest.fn().mockResolvedValue(undefined),
      updateAgentList: jest.fn().mockResolvedValue([]),
    };
    mockIssueRepository = mock<IssueRepository>();
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(new Map());
    mockIssueRepository.getAllOpened.mockResolvedValue([]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);
    mockIssueRepository.getOpenPullRequest.mockResolvedValue(null);
    mockIssueRepository.closePullRequest.mockResolvedValue(undefined);
    mockIssueRepository.deletePullRequestBranch.mockResolvedValue(undefined);
    mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    mockIssueRepository.setIssueAgentField.mockResolvedValue('applied');
    mockIssueRepository.removeLabel.mockResolvedValue(undefined);
    mockIssueRepository.getIssueByUrl.mockResolvedValue(
      createMockIssue({ status: 'Awaiting Workspace', dependedIssueUrls: [] }),
    );
    mockIssueRepository.get.mockImplementation((issueUrl: string) =>
      Promise.resolve(
        createdIssuesByUrl.get(issueUrl) ??
          buildMockIssue({
            url: issueUrl,
            status: 'Awaiting Workspace',
            dependedIssueUrls: [],
          }),
      ),
    );
    mockIssueRepository.removeIssueFromProjectCache.mockResolvedValue(
      undefined,
    );
    mockIssueRepository.appendIssueToProjectCache.mockResolvedValue(undefined);
    mockLocalCommandRunner = {
      runCommand: jest.fn(),
      spawnInteractive: jest.fn(),
    };
    mockClaudeTokenUsageRepository = {
      ensureObservable: jest.fn().mockResolvedValue(undefined),
      getAvailableTokenUsages: jest.fn().mockResolvedValue([]),
      getTokenInFlightCounts: jest.fn().mockResolvedValue({}),
      proxyBaseUrl: jest.fn().mockReturnValue('http://127.0.0.1:8787'),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };
    mockTakeOwnershipSpawnRepository = {
      listSpawns: jest.fn().mockReturnValue([]),
      listRunningIssueUrls: jest.fn().mockReturnValue([]),
    };
    mockGitHubGraphqlRateLimitRepository = {
      getRemainingRequestCount: jest.fn().mockResolvedValue(null),
    };
    useCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      mockTakeOwnershipSpawnRepository,
      mockGitHubGraphqlRateLimitRepository,
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
    );
  });
  it('should run aw command for awaiting workspace issues', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(mockProject);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'url1',
      status: 'Preparation',
    });
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });

  it('should reject and start no worker when listing running issue URLs fails', async () => {
    const error = new Error('proc directory could not be read');
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue(
      [],
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockTakeOwnershipSpawnRepository.listRunningIssueUrls.mockImplementation(
      () => {
        throw error;
      },
    );

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/user/repo',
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
      }),
    ).rejects.toThrow(error);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.spawnInteractive.mock.calls).toHaveLength(0);
  });

  it('should reject and start no worker when token usage loading fails', async () => {
    const error = new Error('token list could not be read');
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockRejectedValue(
      error,
    );

    await expect(
      useCase.run({
        projectUrl: 'https://github.com/user/repo',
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
      }),
    ).rejects.toThrow(error);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.spawnInteractive.mock.calls).toHaveLength(0);
  });

  it('passes --dispatchStartedAt to aw as a UTC ISO-8601 timestamp captured at dispatch time', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const beforeDispatch = Date.now();
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    const afterDispatch = Date.now();

    const awArgs = mockLocalCommandRunner.runCommand.mock.calls[0][1];
    const flagIndex = awArgs.indexOf('--dispatchStartedAt');
    expect(flagIndex).toBeGreaterThan(-1);
    const dispatchStartedAtValue = awArgs[flagIndex + 1];
    expect(dispatchStartedAtValue).toMatch(DISPATCH_STARTED_AT_PATTERN);
    const parsedMs = new Date(dispatchStartedAtValue).getTime();
    expect(Number.isNaN(parsedMs)).toBe(false);
    expect(parsedMs).toBeGreaterThanOrEqual(beforeDispatch);
    expect(parsedMs).toBeLessThanOrEqual(afterDispatch);
  });

  describe('Story option color GRAY exclusion', () => {
    const projectWithIcebox: Project = {
      ...createMockProject(),
      status: {
        name: 'Status',
        fieldId: 'status-field-id',
        statuses: [
          {
            id: '1',
            name: 'Awaiting Workspace',
            color: 'GRAY',
            description: '',
          },
          { id: '2', name: 'Preparation', color: 'YELLOW', description: '' },
          { id: '3', name: 'Done', color: 'GREEN', description: '' },
          { id: '4', name: 'Icebox', color: 'GRAY', description: '' },
        ],
      },
    };
    const findStatusIdByName = (statusName: string): string => {
      const status = projectWithIcebox.status.statuses.find(
        (candidate) => candidate.name === statusName,
      );
      if (!status) {
        throw new Error(
          `status '${statusName}' not found in projectWithIcebox fixture`,
        );
      }
      return status.id;
    };
    const iceboxStatusId = findStatusIdByName('Icebox');
    const preparationStatusId = findStatusIdByName('Preparation');

    it('starts no worker and sets Status to Icebox for an Awaiting Workspace issue whose Story option color is GRAY', async () => {
      const grayStoryIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/900',
        title: 'Issue under a disabled story',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithIcebox);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([grayStoryIssue], 'GRAY'),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(
        projectWithIcebox,
      );
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: 'https://github.com/user/repo/issues/900',
      });
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe(
        iceboxStatusId,
      );
    });

    it('dispatches an Awaiting Workspace issue exactly as before when its Story option color is not GRAY', async () => {
      const blueStoryIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/901',
        title: 'Issue under an active story',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithIcebox);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([blueStoryIssue], 'BLUE'),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: 'https://github.com/user/repo/issues/901',
        status: 'Preparation',
      });
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe(
        preparationStatusId,
      );
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    });

    it('dispatches only the issue under the non-GRAY story and sends the GRAY-story issue to Icebox without starting a worker for it, when both are Awaiting Workspace in the same run', async () => {
      const grayStoryIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/902',
        title: 'Issue under a disabled story',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        story: 'Disabled Story',
      });
      const blueStoryIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/903',
        title: 'Issue under an active story',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        story: 'Active Story',
      });
      const mixedStoryObjectMap: StoryObjectMap = new Map();
      mixedStoryObjectMap.set('story-gray', {
        story: {
          id: 'story-gray',
          name: 'Disabled Story',
          color: 'GRAY',
          description: '',
        },
        storyIssue: null,
        issues: [grayStoryIssue],
      });
      mixedStoryObjectMap.set('story-blue', {
        story: {
          id: 'story-blue',
          name: 'Active Story',
          color: 'BLUE',
          description: '',
        },
        storyIssue: null,
        issues: [blueStoryIssue],
      });
      mockProjectRepository.getByUrl.mockResolvedValue(projectWithIcebox);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        mixedStoryObjectMap,
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][0]).toBe(
        'https://github.com/user/repo/issues/903',
      );
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
      const updateStatusCallsByUrl = new Map(
        mockIssueRepository.updateStatus.mock.calls.map((call) => [
          call[1].url,
          call[2],
        ]),
      );
      expect(
        updateStatusCallsByUrl.get('https://github.com/user/repo/issues/902'),
      ).toBe(iceboxStatusId);
      expect(
        updateStatusCallsByUrl.get('https://github.com/user/repo/issues/903'),
      ).toBe(preparationStatusId);
    });

    describe('moveDisabledStoryIssueToIcebox edge cases', () => {
      it('writes no status and dispatches no worker for the GRAY-story issue when the project has no Icebox status option', async () => {
        const projectWithoutIcebox = createMockProject();
        const grayStoryIssue = createMockIssue({
          url: 'https://github.com/user/repo/issues/910',
          title:
            'Issue under a disabled story with no Icebox status configured',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
        });
        mockProjectRepository.getByUrl.mockResolvedValue(projectWithoutIcebox);
        mockIssueRepository.getStoryObjectMap.mockResolvedValue(
          createMockStoryObjectMap([grayStoryIssue], 'GRAY'),
        );
        mockLocalCommandRunner.runCommand.mockResolvedValue({
          stdout: '',
          stderr: '',
          exitCode: 0,
        });

        await useCase.run({
          projectUrl: 'https://github.com/user/repo',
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

        expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
        expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
        expect(grayStoryIssue.status).toBe('Awaiting Workspace');
      });

      it('skips the Icebox status write and dispatches no worker when the live issue snapshot is stale', async () => {
        const grayStoryIssue = createMockIssue({
          url: 'https://github.com/user/repo/issues/911',
          title: 'Issue under a disabled story with a stale snapshot',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
          isClosed: false,
        });
        mockProjectRepository.getByUrl.mockResolvedValue(projectWithIcebox);
        mockIssueRepository.getStoryObjectMap.mockResolvedValue(
          createMockStoryObjectMap([grayStoryIssue], 'GRAY'),
        );
        mockIssueRepository.get.mockImplementation(async (url) => {
          if (url === grayStoryIssue.url) {
            return { ...grayStoryIssue, status: 'Done', isClosed: true };
          }
          return createMockIssue({
            status: 'Awaiting Workspace',
            dependedIssueUrls: [],
          });
        });
        mockLocalCommandRunner.runCommand.mockResolvedValue({
          stdout: '',
          stderr: '',
          exitCode: 0,
        });

        await useCase.run({
          projectUrl: 'https://github.com/user/repo',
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

        expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
        expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
        expect(grayStoryIssue.status).toBe('Awaiting Workspace');
      });

      it('swallows StaleProjectItemError from the Icebox status write without dispatching a worker or rethrowing', async () => {
        const grayStoryIssue = createMockIssue({
          url: 'https://github.com/user/repo/issues/912',
          title:
            'Issue under a disabled story whose project item went stale on write',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
          itemId: 'item-912',
        });
        mockProjectRepository.getByUrl.mockResolvedValue(projectWithIcebox);
        mockIssueRepository.getStoryObjectMap.mockResolvedValue(
          createMockStoryObjectMap([grayStoryIssue], 'GRAY'),
        );
        mockIssueRepository.updateStatus.mockRejectedValue(
          new StaleProjectItemError(grayStoryIssue.itemId),
        );
        mockLocalCommandRunner.runCommand.mockResolvedValue({
          stdout: '',
          stderr: '',
          exitCode: 0,
        });

        await useCase.run({
          projectUrl: 'https://github.com/user/repo',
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

        expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
        expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
        expect(grayStoryIssue.status).toBe('Awaiting Workspace');
      });

      it('writes the live issue with the resolved project item ID, not the snapshot issue with the placeholder project item ID, when the Icebox snapshot check reports current', async () => {
        const grayStoryIssue = createMockIssue({
          url: 'https://github.com/user/repo/issues/913',
          title:
            'Issue under a disabled story whose project item ID changed since the snapshot',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
          story: 'Default Story',
          isClosed: false,
          itemId: 'placeholder-item-id',
        });
        const liveIssue: Issue = {
          ...grayStoryIssue,
          itemId: 'resolved-item-id',
        };
        mockProjectRepository.getByUrl.mockResolvedValue(projectWithIcebox);
        mockIssueRepository.getStoryObjectMap.mockResolvedValue(
          createMockStoryObjectMap([grayStoryIssue], 'GRAY'),
        );
        mockIssueRepository.get.mockImplementation(async (url: string) => {
          if (url === grayStoryIssue.url) {
            return liveIssue;
          }
          return createMockIssue({
            status: 'Awaiting Workspace',
            dependedIssueUrls: [],
          });
        });
        mockLocalCommandRunner.runCommand.mockResolvedValue({
          stdout: '',
          stderr: '',
          exitCode: 0,
        });

        await useCase.run({
          projectUrl: 'https://github.com/user/repo',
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

        expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
        expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(
          projectWithIcebox,
        );
        expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject(
          {
            url: grayStoryIssue.url,
            itemId: 'resolved-item-id',
          },
        );
        expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe(
          iceboxStatusId,
        );
      });
    });
  });

  describe('agent designation label migration to the Agent project field', () => {
    const projectWithAgentField = (options: FieldOption[]): Project => ({
      ...createMockProject(),
      agent: { name: 'Agent', fieldId: 'agent-field-id', options },
    });
    const runWithAgents = async (agents: string[] | null): Promise<void> => {
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents,
        normalConcurrentLimit: 6,
      });
    };
    const arrangeIssue = (project: Project, labels: string[]): void => {
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          createMockIssue({
            url: 'url1',
            title: 'Issue 1',
            labels,
            status: 'Awaiting Workspace',
          }),
        ]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
    };

    it('sets the existing Agent field option and removes the label when a label matches a configured agent definition', async () => {
      const project = projectWithAgentField([
        {
          id: 'agent-option-impl',
          name: 'impl',
          color: 'GRAY',
          description: '',
        },
        {
          id: 'agent-option-chore',
          name: 'chore',
          color: 'GRAY',
          description: '',
        },
      ]);
      arrangeIssue(project, ['chore']);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
          agent: 'chore',
        }),
      );

      await runWithAgents(['impl', 'chore', 'accounting']);

      expect(mockProjectRepository.updateAgentList.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.setIssueAgentField.mock.calls).toEqual([
        ['url1', project, 'agent-option-chore'],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.removeLabel.mock.calls[0][0]).toMatchObject({
        url: 'url1',
      });
      expect(mockIssueRepository.removeLabel.mock.calls[0][1]).toBe('chore');
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'chore',
      );
    });

    it('creates the missing Agent field option before setting it on the issue', async () => {
      const project = projectWithAgentField([]);
      arrangeIssue(project, ['impl']);
      mockProjectRepository.updateAgentList.mockResolvedValue([
        {
          id: 'agent-option-impl',
          name: 'impl',
          color: 'GRAY',
          description: '',
        },
      ]);

      await runWithAgents(['impl']);

      expect(mockProjectRepository.updateAgentList.mock.calls).toHaveLength(1);
      expect(mockProjectRepository.updateAgentList.mock.calls[0][1]).toEqual([
        { id: null, name: 'impl', color: 'GRAY', description: '' },
      ]);
      expect(mockIssueRepository.setIssueAgentField.mock.calls).toEqual([
        ['url1', project, 'agent-option-impl'],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toHaveLength(1);
    });

    it('creates the Agent field when the project has none, then sets it and removes the label', async () => {
      const project = createMockProject();
      arrangeIssue(project, ['chore']);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
          agent: 'chore',
        }),
      );
      mockProjectRepository.getByUrl.mockResolvedValueOnce(project);
      mockProjectRepository.getByUrl.mockResolvedValueOnce(
        projectWithAgentField([
          {
            id: 'agent-option-chore',
            name: 'chore',
            color: 'GRAY',
            description: '',
          },
        ]),
      );

      await runWithAgents(['chore']);

      expect(mockProjectRepository.createField.mock.calls).toHaveLength(1);
      expect(mockProjectRepository.createField.mock.calls[0][1]).toEqual({
        name: 'Agent',
        dataType: 'SINGLE_SELECT',
        options: [{ name: 'chore', color: 'GRAY', description: '' }],
      });
      expect(mockIssueRepository.setIssueAgentField.mock.calls).toEqual([
        ['url1', project, 'agent-option-chore'],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toHaveLength(1);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'chore',
      );
    });

    it('keeps the label and still uses it as the agent when the Agent field option cannot be resolved', async () => {
      const project = createMockProject();
      arrangeIssue(project, ['chore']);
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
          agent: 'chore',
        }),
      );
      mockProjectRepository.getByUrl.mockResolvedValue(project);

      await runWithAgents(['chore']);

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.removeLabel.mock.calls).toHaveLength(0);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'chore',
      );
    });

    it('leaves the labels untouched when no label matches a configured agent definition', async () => {
      const project = projectWithAgentField([
        {
          id: 'agent-option-impl',
          name: 'impl',
          color: 'GRAY',
          description: '',
        },
      ]);
      arrangeIssue(project, ['category:triager']);

      await runWithAgents(['impl']);

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.removeLabel.mock.calls).toHaveLength(0);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'agent1',
      );
    });

    it('leaves the labels untouched when no agent definition is configured', async () => {
      const project = projectWithAgentField([]);
      arrangeIssue(project, ['chore']);

      await runWithAgents(null);

      expect(mockIssueRepository.setIssueAgentField.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.removeLabel.mock.calls).toHaveLength(0);
    });
  });

  describe('writes resolved defaultAgentName to the Agent field when the issue has no agent configured', () => {
    const projectWithAgentOption = (
      optionId: string,
      optionName: string,
    ): Project => ({
      ...createMockProject(),
      agent: {
        name: 'Agent',
        fieldId: 'agent-field-id',
        options: [
          { id: optionId, name: optionName, color: 'GRAY', description: '' },
        ],
      },
    });

    it('sets the Agent field to the matching option when the project has a matching agent option and the issue has no agent configured', async () => {
      const project = projectWithAgentOption('agent-option-agent1', 'agent1');
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          createMockIssue({
            url: 'url1',
            status: 'Awaiting Workspace',
            labels: [],
            agent: null,
          }),
        ]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.setIssueAgentField).toHaveBeenCalledWith(
        'url1',
        project,
        'agent-option-agent1',
      );
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'agent1',
      );
    });

    it('writes the resolved agent name to the Agent field before spawning the worker', async () => {
      const project = projectWithAgentOption(
        'agent-option-developer',
        'developer',
      );
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          createMockIssue({
            url: 'url1',
            status: 'Awaiting Workspace',
            labels: [],
            agent: null,
          }),
        ]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'developer',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.setIssueAgentField).toHaveBeenCalledWith(
        'url1',
        project,
        'agent-option-developer',
      );
      expect(
        mockIssueRepository.setIssueAgentField.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mockLocalCommandRunner.runCommand.mock.invocationCallOrder[0],
      );
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'developer',
      );
    });

    it('does not write the Agent field when the live issue already has an agent set after the snapshot', async () => {
      const project = projectWithAgentOption('agent-option-agent1', 'agent1');
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          createMockIssue({
            url: 'url1',
            status: 'Awaiting Workspace',
            labels: [],
            agent: null,
          }),
        ]),
      );
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: 'url1',
          status: 'Awaiting Workspace',
          agent: 'agent1',
        }),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('does not write the Agent field when the live issue was removed from the project', async () => {
      const project = projectWithAgentOption('agent-option-agent1', 'agent1');
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          createMockIssue({
            url: 'url1',
            status: 'Awaiting Workspace',
            labels: [],
            agent: null,
          }),
        ]),
      );
      mockIssueRepository.get.mockResolvedValue(null);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });
  });

  it('keeps an issue out of Preparation when the aw command exits non-zero', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: 'The URL includes test-repository. Exiting.',
      stderr: '',
      exitCode: 1,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
    expect(mockIssueRepository.updateStatus.mock.calls[1][2]).toBe('1');
    expect(mockIssueRepository.updateStatus.mock.calls[1][1]).toMatchObject({
      url: 'url1',
    });
    expect(awaitingIssues[0].status).toBe('Awaiting Workspace');
  });

  it('skips an issue whose URL is already in the running worker list', async () => {
    const runningUrl = 'https://github.com/user/repo/issues/1';
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: runningUrl,
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockTakeOwnershipSpawnRepository.listRunningIssueUrls.mockReturnValue([
      runningUrl,
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('skips all spawning when active worker count meets the maxConcurrentWorkers cap', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
      createMockIssue({
        number: 2,
        url: 'https://github.com/user/repo/issues/11',
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockTakeOwnershipSpawnRepository.listRunningIssueUrls.mockReturnValue([
      'https://github.com/user/repo/issues/1',
      'https://github.com/user/repo/issues/2',
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      maxConcurrentWorkers: 2,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(
      mockLocalCommandRunner.runCommand.mock.calls.map((c) => c[0]),
    ).not.toContain('aw');
  });

  it('stops spawning mid-loop when workers started in the run bring the count to the cap', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
      createMockIssue({
        number: 2,
        url: 'https://github.com/user/repo/issues/11',
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockIssueRepository.getAllOpened.mockResolvedValue([]);
    mockTakeOwnershipSpawnRepository.listRunningIssueUrls.mockReturnValue([]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      maxConcurrentWorkers: 1,
      normalConcurrentLimit: 6,
    });

    const awCalls = mockLocalCommandRunner.runCommand.mock.calls.filter(
      (call) => call[0] === 'aw',
    );
    expect(awCalls).toHaveLength(1);
  });

  it('skips the preparation cycle when GraphQL rate limit is below the floor', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockGitHubGraphqlRateLimitRepository.getRemainingRequestCount.mockResolvedValue(
      499,
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      graphqlRateLimitFloor: 500,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
    expect(
      mockLocalCommandRunner.runCommand.mock.calls.map((c) => c[0]),
    ).not.toContain('aw');
  });

  it('proceeds with spawning when GraphQL remaining equals the floor exactly', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockIssueRepository.getAllOpened.mockResolvedValue([]);
    mockGitHubGraphqlRateLimitRepository.getRemainingRequestCount.mockResolvedValue(
      500,
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      graphqlRateLimitFloor: 500,
      normalConcurrentLimit: 6,
    });

    const awCalls = mockLocalCommandRunner.runCommand.mock.calls.filter(
      (call) => call[0] === 'aw',
    );
    expect(awCalls).toHaveLength(1);
  });

  it('proceeds with spawning when GraphQL rate limit check returns null', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/10',
        status: 'Awaiting Workspace',
        author: 'testuser',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockIssueRepository.getAllOpened.mockResolvedValue([]);
    mockGitHubGraphqlRateLimitRepository.getRemainingRequestCount.mockResolvedValue(
      null,
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      graphqlRateLimitFloor: 500,
      normalConcurrentLimit: 6,
    });

    const awCalls = mockLocalCommandRunner.runCommand.mock.calls.filter(
      (call) => call[0] === 'aw',
    );
    expect(awCalls).toHaveLength(1);
  });

  it('should pass --branch to aw command when issue has an existing linked PR', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const existingPR: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/42',
      branchName: 'i1',
      createdAt: new Date('2024-01-01'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const relatedPrIssue = createMockIssue({
      url: existingPR.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['url1'],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...awaitingIssues, relatedPrIssue]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([existingPR]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  it('should exclude an Awaiting Workspace board item from the spawn loop when the item itself is a PR (isPr: true), even though its own URL is a pull request URL', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/pull/354',
        title: 'PR 354',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        isPr: true,
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(mockIssueRepository.getOpenPullRequest).not.toHaveBeenCalled();
  });
  it('should not spawn a worker on a PR-type Awaiting Workspace board item after the fix, while a sibling task issue in the same status is still spawned via findRelatedOpenPRs', async () => {
    const prIssue = createMockIssue({
      url: 'https://github.com/user/repo/pull/354',
      title: 'PR 354',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      isPr: true,
    });
    const taskIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/500',
      title: 'Task 500',
      number: 500,
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([prIssue, taskIssue]),
    );
    mockIssueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/user/repo/pull/354',
      branchName: 'dependabot/npm_and_yarn/multi-cc382f683c',
      createdAt: new Date('2024-01-01'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(
      mockLocalCommandRunner.runCommand.mock.calls.some(
        (call) => call[1][0] === 'https://github.com/user/repo/pull/354',
      ),
    ).toBe(false);
    expect(
      mockIssueRepository.updateStatus.mock.calls.some(
        (call) => call[1].url === prIssue.url,
      ),
    ).toBe(false);
    expect(
      mockLocalCommandRunner.runCommand.mock.calls.some(
        (call) => call[1][0] === 'https://github.com/user/repo/issues/500',
      ),
    ).toBe(true);
  });
  it('should skip and not call wrapper when issue has one related open PR whose branch name has shell-unsafe characters', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/999',
        title: 'Issue 999',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const prWithUnsafeBranch: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/42',
      branchName: 'evil$(rm -rf /)',
      createdAt: new Date('2024-01-01'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const prIssueWithUnsafeBranch = createMockIssue({
      url: prWithUnsafeBranch.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/999'],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...awaitingIssues, prIssueWithUnsafeBranch]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      prWithUnsafeBranch,
    ]);
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('branch name contains unexpected characters'),
    );
    consoleErrorSpy.mockRestore();
  });
  it('should auto-resolve by adopting oldest PR, closing newer PR with branch delete and comments when issue has multiple related open PRs', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const olderPR: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/42',
      branchName: 'i1',
      createdAt: new Date('2024-01-01T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const newerPR: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/43',
      branchName: 'i1-fix',
      createdAt: new Date('2024-01-02T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const olderPrIssue = createMockIssue({
      url: olderPR.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    const newerPrIssue = createMockIssue({
      url: newerPR.url,
      number: 43,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...awaitingIssues, olderPrIssue, newerPrIssue]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      olderPR,
      newerPR,
    ]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.closePullRequest).toHaveBeenCalledWith(
      newerPR.url,
    );
    expect(mockIssueRepository.deletePullRequestBranch).toHaveBeenCalledWith(
      newerPR.url,
      newerPR.branchName,
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      newerPR.url,
      expect.stringContaining(olderPR.url),
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      'https://github.com/user/repo/issues/1',
      expect.stringContaining(newerPR.url),
    );
    expect(mockIssueRepository.closePullRequest).not.toHaveBeenCalledWith(
      olderPR.url,
    );
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'https://github.com/user/repo/issues/1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  describe('multiple related open PRs while the latest agent session works on the newer PR head branch', () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const createRelatedPullRequest = (
      overrides: Pick<RelatedPullRequest, 'url' | 'branchName' | 'createdAt'>,
    ): RelatedPullRequest => ({
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
      ...overrides,
    });
    const firstOpenedPullRequest = createRelatedPullRequest({
      url: 'https://github.com/user/repo/pull/2169',
      branchName: 'impl/i2161-signal-annotation-prisma-repos',
      createdAt: new Date('2026-09-24T21:45:55Z'),
    });
    const pullRequestOnLatestSessionBranch = createRelatedPullRequest({
      url: 'https://github.com/user/repo/pull/2186',
      branchName: 'impl-i2161-signal-annotation-prisma-repos',
      createdAt: new Date('2026-09-25T01:14:37Z'),
    });
    const runWithLatestSessionBranch = async (
      relatedOpenPullRequests: RelatedPullRequest[],
      issueLatestSessionBranchRepository: IssueLatestSessionBranchRepository,
    ): Promise<void> => {
      const awaitingIssue = createMockIssue({
        url: issueUrl,
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      const pullRequestIssues = relatedOpenPullRequests.map(
        (pullRequest, index) =>
          createMockIssue({
            url: pullRequest.url,
            number: 100 + index,
            isPr: true,
            isClosed: false,
            closingIssueReferenceUrls: [issueUrl],
          }),
      );
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([awaitingIssue, ...pullRequestIssues]),
      );
      mockIssueRepository.findRelatedOpenPRs.mockResolvedValue(
        relatedOpenPullRequests,
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      const useCaseWithLatestSessionBranch = new StartPreparationUseCase(
        mockProjectRepository,
        mockIssueRepository,
        mockLocalCommandRunner,
        mockClaudeTokenUsageRepository,
        mockTakeOwnershipSpawnRepository,
        mockGitHubGraphqlRateLimitRepository,
        issueLatestSessionBranchRepository,
      );
      await useCaseWithLatestSessionBranch.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
      });
    };

    it('adopts the newer PR on the branch the latest agent session has checked out, closes the first-opened PR and deletes only its branch', async () => {
      await runWithLatestSessionBranch(
        [firstOpenedPullRequest, pullRequestOnLatestSessionBranch],
        new InMemoryIssueLatestSessionBranchRepository(
          new Map([[issueUrl, 'impl-i2161-signal-annotation-prisma-repos']]),
        ),
      );

      expect(mockIssueRepository.closePullRequest.mock.calls).toEqual([
        [firstOpenedPullRequest.url],
      ]);
      expect(mockIssueRepository.deletePullRequestBranch.mock.calls).toEqual([
        [
          firstOpenedPullRequest.url,
          'impl/i2161-signal-annotation-prisma-repos',
        ],
      ]);
      expect(mockIssueRepository.createCommentByUrl.mock.calls).toEqual([
        [
          firstOpenedPullRequest.url,
          `This PR was automatically closed to resolve multiple-open-PR ambiguity for issue ${issueUrl}. The adopted canonical PR is ${pullRequestOnLatestSessionBranch.url}. It was adopted because the latest agent session for this issue has its head branch \`impl-i2161-signal-annotation-prisma-repos\` checked out.`,
        ],
        [
          issueUrl,
          `1 duplicate PR(s) were automatically closed to resolve multiple-open-PR ambiguity.\n\nRemoved PRs: ${firstOpenedPullRequest.url}\nAdopted PR: ${pullRequestOnLatestSessionBranch.url}\nIt was adopted because the latest agent session for this issue has its head branch \`impl-i2161-signal-annotation-prisma-repos\` checked out.`,
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls).toEqual([
        [
          'aw',
          [
            issueUrl,
            'agent1',
            'claude-opus',
            '--configFilePath',
            '/path/to/config.yml',
            '--branch',
            'impl-i2161-signal-annotation-prisma-repos',
            '--dispatchStartedAt',
            expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
          ],
        ],
      ]);
    });

    it('keeps adopting the first-opened PR when the latest agent session has a branch checked out that no open PR uses', async () => {
      await runWithLatestSessionBranch(
        [pullRequestOnLatestSessionBranch, firstOpenedPullRequest],
        new InMemoryIssueLatestSessionBranchRepository(
          new Map([[issueUrl, 'i1-unpushed']]),
        ),
      );

      expect(mockIssueRepository.closePullRequest.mock.calls).toEqual([
        [pullRequestOnLatestSessionBranch.url],
      ]);
      expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
        issueUrl,
        `1 duplicate PR(s) were automatically closed to resolve multiple-open-PR ambiguity.\n\nRemoved PRs: ${pullRequestOnLatestSessionBranch.url}\nAdopted PR: ${firstOpenedPullRequest.url}`,
      );
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toEqual([
        issueUrl,
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'impl/i2161-signal-annotation-prisma-repos',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ]);
    });

    it('does not look up the latest agent session branch when the issue has only one related open PR', async () => {
      const issueLatestSessionBranchRepository =
        new InMemoryIssueLatestSessionBranchRepository(
          new Map([[issueUrl, 'impl/i2161-signal-annotation-prisma-repos']]),
        );
      const findBranchNameByIssueSpy = jest.spyOn(
        issueLatestSessionBranchRepository,
        'findBranchNameByIssue',
      );

      await runWithLatestSessionBranch(
        [pullRequestOnLatestSessionBranch],
        issueLatestSessionBranchRepository,
      );

      expect(findBranchNameByIssueSpy).not.toHaveBeenCalled();
      expect(mockIssueRepository.closePullRequest).not.toHaveBeenCalled();
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toContain(
        'impl-i2161-signal-annotation-prisma-repos',
      );
    });
  });
  it('should not treat a cross-repository PR as duplicate when a same-repository PR exists', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/4290',
        title: 'Issue 4290',
        nameWithOwner: 'HiromiShikata/test-secretary-repo',
        number: 4290,
        org: 'HiromiShikata',
        repo: 'test-secretary-repo',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const sameRepoPR: RelatedPullRequest = {
      url: 'https://github.com/HiromiShikata/test-secretary-repo/pull/4610',
      branchName: 'i4290',
      createdAt: new Date('2026-08-28T13:38:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const crossRepoPR: RelatedPullRequest = {
      url: 'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/1813',
      branchName: 'i4290',
      createdAt: new Date('2026-08-28T10:55:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const sameRepoPrIssue = createMockIssue({
      url: sameRepoPR.url,
      number: 4610,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [
        'https://github.com/HiromiShikata/test-secretary-repo/issues/4290',
      ],
    });
    const crossRepoPrIssue = createMockIssue({
      url: crossRepoPR.url,
      number: 1813,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [
        'https://github.com/HiromiShikata/test-secretary-repo/issues/4290',
      ],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        ...awaitingIssues,
        sameRepoPrIssue,
        crossRepoPrIssue,
      ]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      sameRepoPR,
      crossRepoPR,
    ]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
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
    expect(mockIssueRepository.closePullRequest).not.toHaveBeenCalled();
    expect(mockIssueRepository.deletePullRequestBranch).not.toHaveBeenCalled();
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toContain(
      '--branch',
    );
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toContain(
      'i4290',
    );
  });
  it('should dispatch with the cross-repository PR head branch when the issue has no same-repository PR and exactly one cross-repository PR', async () => {
    const issueUrl =
      'https://github.com/HiromiShikata/test-secretary-repo/issues/4290';
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: issueUrl,
        title: 'Issue 4290',
        nameWithOwner: 'HiromiShikata/test-secretary-repo',
        number: 4290,
        org: 'HiromiShikata',
        repo: 'test-secretary-repo',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const crossRepoPR: RelatedPullRequest = {
      url: 'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/1813',
      branchName: 'impl-i4290-cross-repo-fix',
      createdAt: new Date('2026-08-28T10:55:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const crossRepoPrIssue = createMockIssue({
      url: crossRepoPR.url,
      number: 1813,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [issueUrl],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...awaitingIssues, crossRepoPrIssue]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([crossRepoPR]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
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
    expect(mockIssueRepository.closePullRequest).not.toHaveBeenCalled();
    expect(mockIssueRepository.deletePullRequestBranch).not.toHaveBeenCalled();
    expect(mockLocalCommandRunner.runCommand.mock.calls).toEqual([
      [
        'aw',
        [
          issueUrl,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          'impl-i4290-cross-repo-fix',
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ],
    ]);
  });
  it('should skip and not call wrapper when the issue has no same-repository PR and exactly one cross-repository PR with null branchName', async () => {
    const issueUrl =
      'https://github.com/HiromiShikata/test-secretary-repo/issues/4290';
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: issueUrl,
        title: 'Issue 4290',
        nameWithOwner: 'HiromiShikata/test-secretary-repo',
        number: 4290,
        org: 'HiromiShikata',
        repo: 'test-secretary-repo',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const crossRepoPRWithNullBranch: RelatedPullRequest = {
      url: 'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/1813',
      branchName: null,
      createdAt: new Date('2026-08-28T10:55:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const crossRepoPrIssueWithNullBranch = createMockIssue({
      url: crossRepoPRWithNullBranch.url,
      number: 1813,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [issueUrl],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        ...awaitingIssues,
        crossRepoPrIssueWithNullBranch,
      ]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      crossRepoPRWithNullBranch,
    ]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      `Skipping issue ${issueUrl}: related open PR has unavailable head branch.`,
    );
    consoleWarnSpy.mockRestore();
  });
  it('should fall back to the default branch name when the issue has no same-repository PR and two or more cross-repository PRs', async () => {
    const issueUrl =
      'https://github.com/HiromiShikata/test-secretary-repo/issues/4290';
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: issueUrl,
        title: 'Issue 4290',
        nameWithOwner: 'HiromiShikata/test-secretary-repo',
        number: 4290,
        org: 'HiromiShikata',
        repo: 'test-secretary-repo',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const firstCrossRepoPR: RelatedPullRequest = {
      url: 'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/1813',
      branchName: 'impl-i4290-tdpm-cross-repo-fix',
      createdAt: new Date('2026-08-28T10:55:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const secondCrossRepoPR: RelatedPullRequest = {
      url: 'https://github.com/HiromiShikata/some-other-repo/pull/42',
      branchName: 'impl-i4290-other-repo-fix',
      createdAt: new Date('2026-08-28T13:38:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const firstCrossRepoPrIssue = createMockIssue({
      url: firstCrossRepoPR.url,
      number: 1813,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [issueUrl],
    });
    const secondCrossRepoPrIssue = createMockIssue({
      url: secondCrossRepoPR.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [issueUrl],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        ...awaitingIssues,
        firstCrossRepoPrIssue,
        secondCrossRepoPrIssue,
      ]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      firstCrossRepoPR,
      secondCrossRepoPR,
    ]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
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
    expect(mockIssueRepository.closePullRequest).not.toHaveBeenCalled();
    expect(mockIssueRepository.deletePullRequestBranch).not.toHaveBeenCalled();
    expect(mockLocalCommandRunner.runCommand.mock.calls).toEqual([
      [
        'aw',
        [
          issueUrl,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          'i4290',
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ],
    ]);
  });
  it('should skip issue after resolving duplicates when adopted canonical PR has null branchName', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const olderPRNullBranch: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/42',
      branchName: null,
      createdAt: new Date('2024-01-01T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const newerPR: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/43',
      branchName: 'i1-fix',
      createdAt: new Date('2024-01-02T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const olderPrIssueNullBranch = createMockIssue({
      url: olderPRNullBranch.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    const newerPrIssue = createMockIssue({
      url: newerPR.url,
      number: 43,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        ...awaitingIssues,
        olderPrIssueNullBranch,
        newerPrIssue,
      ]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      olderPRNullBranch,
      newerPR,
    ]);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.closePullRequest).toHaveBeenCalledWith(
      newerPR.url,
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      newerPR.url,
      expect.stringContaining(olderPRNullBranch.url),
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      'https://github.com/user/repo/issues/1',
      expect.stringContaining(newerPR.url),
    );
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'adopted canonical PR has unavailable head branch',
      ),
    );
    consoleWarnSpy.mockRestore();
  });
  it('should retry once and succeed when createCommentByUrl first fails with a transient 502 error while posting the duplicate-PR comment, backing off via the injected sleep before retrying, then still post the issue comment and close the duplicate PR', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const olderPRNullBranch: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/42',
      branchName: null,
      createdAt: new Date('2024-01-01T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const newerPR: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/43',
      branchName: 'i1-fix',
      createdAt: new Date('2024-01-02T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const olderPrIssueNullBranch = createMockIssue({
      url: olderPRNullBranch.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    const newerPrIssue = createMockIssue({
      url: newerPR.url,
      number: 43,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        ...awaitingIssues,
        olderPrIssueNullBranch,
        newerPrIssue,
      ]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      olderPRNullBranch,
      newerPR,
    ]);
    const transientError = Object.assign(
      new Error(
        'Failed to create comment via GitHub REST API: 502 Bad Gateway',
      ),
      { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
    );
    mockIssueRepository.createCommentByUrl
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce({
        id: 2,
        author: '',
        body: 'duplicate PR comment',
        createdAt: new Date(0),
      });
    const mockSleep = jest
      .fn<Promise<void>, [number]>()
      .mockResolvedValue(undefined);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    const retryingUseCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      mockTakeOwnershipSpawnRepository,
      mockGitHubGraphqlRateLimitRepository,
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
      mockSleep,
    );

    await retryingUseCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
    });

    expect(mockIssueRepository.closePullRequest).toHaveBeenCalledWith(
      newerPR.url,
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      newerPR.url,
      expect.stringContaining(olderPRNullBranch.url),
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      'https://github.com/user/repo/issues/1',
      expect.stringContaining(newerPR.url),
    );
    expect(mockSleep).toHaveBeenCalledTimes(1);
    consoleWarnSpy.mockRestore();
  });
  it('should not re-post the duplicate-PR comment when createCommentByUrl first fails with a transient 502 error and a duplicate comment is found on re-check, then still post the issue comment and close the duplicate PR', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const olderPRNullBranch: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/42',
      branchName: null,
      createdAt: new Date('2024-01-01T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const newerPR: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/43',
      branchName: 'i1-fix',
      createdAt: new Date('2024-01-02T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const olderPrIssueNullBranch = createMockIssue({
      url: olderPRNullBranch.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    const newerPrIssue = createMockIssue({
      url: newerPR.url,
      number: 43,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        ...awaitingIssues,
        olderPrIssueNullBranch,
        newerPrIssue,
      ]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      olderPRNullBranch,
      newerPR,
    ]);
    const transientError = Object.assign(
      new Error(
        'Failed to create comment via GitHub REST API: 502 Bad Gateway',
      ),
      { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
    );
    mockIssueRepository.createCommentByUrl.mockRejectedValueOnce(
      transientError,
    );
    mockIssueRepository.getIssueOrPullRequestComments.mockImplementation(
      async (url: string) => {
        if (url !== newerPR.url) {
          return [];
        }
        const priorCallsToNewerPr =
          mockIssueRepository.createCommentByUrl.mock.calls.filter(
            (call) => call[0] === newerPR.url,
          );
        if (priorCallsToNewerPr.length === 0) {
          return [];
        }
        return [
          {
            id: 1,
            author: 'bot',
            body: priorCallsToNewerPr[0][1],
            createdAt: new Date(),
          },
        ];
      },
    );
    const mockSleep = jest
      .fn<Promise<void>, [number]>()
      .mockResolvedValue(undefined);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    const retryingUseCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      mockTakeOwnershipSpawnRepository,
      mockGitHubGraphqlRateLimitRepository,
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
      mockSleep,
    );

    await retryingUseCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
    });

    expect(mockIssueRepository.closePullRequest).toHaveBeenCalledWith(
      newerPR.url,
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      newerPR.url,
      expect.stringContaining(olderPRNullBranch.url),
    );
    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
      'https://github.com/user/repo/issues/1',
      expect.stringContaining(newerPR.url),
    );
    expect(mockSleep).toHaveBeenCalledTimes(1);
    consoleWarnSpy.mockRestore();
  });
  it('should not post duplicate-PR comments when identical comments already exist within dedup window', async () => {
    const issueUrl = 'https://github.com/user/repo/issues/1';
    const olderPrUrl = 'https://github.com/user/repo/pull/42';
    const newerPrUrl = 'https://github.com/user/repo/pull/43';
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: issueUrl,
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const olderPR: RelatedPullRequest = {
      url: olderPrUrl,
      branchName: 'i1',
      createdAt: new Date('2024-01-01T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const newerPR: RelatedPullRequest = {
      url: newerPrUrl,
      branchName: 'i1-fix',
      createdAt: new Date('2024-01-02T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const olderPrIssue = createMockIssue({
      url: olderPrUrl,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [issueUrl],
    });
    const newerPrIssue = createMockIssue({
      url: newerPrUrl,
      number: 43,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: [issueUrl],
    });
    const withinWindow = new Date(Date.now() - 30 * 60 * 1000);
    const prDedupComment = `This PR was automatically closed to resolve multiple-open-PR ambiguity for issue ${issueUrl}. The adopted canonical PR is ${olderPrUrl}.`;
    const issueDedupComment = `1 duplicate PR(s) were automatically closed to resolve multiple-open-PR ambiguity.\n\nRemoved PRs: ${newerPrUrl}\nAdopted PR: ${olderPrUrl}`;
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...awaitingIssues, olderPrIssue, newerPrIssue]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      olderPR,
      newerPR,
    ]);
    mockIssueRepository.getIssueOrPullRequestComments.mockImplementation(
      async (url: string) => {
        const body = url === newerPrUrl ? prDedupComment : issueDedupComment;
        return [
          {
            id: 3,
            author: 'bot',
            body,
            createdAt: withinWindow,
            url: `${url}#issuecomment-1`,
          },
        ];
      },
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.closePullRequest).toHaveBeenCalledWith(
      newerPrUrl,
    );
    expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
  });
  it('should skip and not call wrapper when issue has one related open PR with null branchName', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    const prWithNullBranch: RelatedPullRequest = {
      url: 'https://github.com/user/repo/pull/42',
      branchName: null,
      createdAt: new Date('2024-01-01'),
      isDraft: false,
      isConflicted: false,
      mergeable: null,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isResolvedAllReviewComments: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    };
    const prIssueWithNullBranch = createMockIssue({
      url: prWithNullBranch.url,
      number: 42,
      isPr: true,
      isClosed: false,
      closingIssueReferenceUrls: ['url1'],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...awaitingIssues, prIssueWithNullBranch]),
    );
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([
      prWithNullBranch,
    ]);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'Skipping issue url1: related open PR has unavailable head branch.',
    );
    consoleWarnSpy.mockRestore();
  });
  it('should assign workspace to awaiting issues', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: [],
        status: 'Awaiting Workspace',
      }),
      createMockIssue({
        url: 'url2',
        title: 'Issue 2',
        labels: [],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    // Both awaiting issues should be updated (forward iteration: url1 first, then url2)
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
    expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(mockProject);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'url1',
      status: 'Preparation',
    });
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
    expect(mockIssueRepository.updateStatus.mock.calls[1][0]).toBe(mockProject);
    expect(mockIssueRepository.updateStatus.mock.calls[1][1]).toMatchObject({
      url: 'url2',
      status: 'Preparation',
    });
    expect(mockIssueRepository.updateStatus.mock.calls[1][2]).toBe('2');
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
  });
  it('should stop assigning after maximum preparing issues count is reached', async () => {
    // When we already have 6 preparation issues and max is 6 (default),
    // the loop condition prevents processing any new issues
    const preparationIssues: Issue[] = Array.from({ length: 6 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: [],
        status: 'Preparation',
      }),
    );
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url7',
        title: 'Issue 7',
        labels: [],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...preparationIssues, ...awaitingIssues]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: null,
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    // Loop doesn't run because we're already at max (6 >= 6)
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });
  it('should pass configFilePath to aw command', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  it('should use configFilePath in aw command', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  it('falls back to defaultAgentName when Agent field is empty, ignoring llm-agent: labels', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['llm-agent:research', 'category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: 'default-llm-agent',
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-sonnet-4-6',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  it('falls back to defaultAgentName when Agent field is empty, ignoring category: labels', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: 'default-llm-agent',
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-sonnet-4-6',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  it('falls back to defaultAgentName when Agent field is empty, ignoring defaultLlmAgentName', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: [],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: 'default-llm-agent',
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-sonnet-4-6',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  it('should use llm-model label over defaultLlmModelName', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl', 'llm-model:claude-sonnet'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-sonnet',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });
  it('should log error and skip issue when no llm-model label and no defaultLlmModelName', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: null,
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'No LLM model configured for issue url1. Provide --defaultLlmModelName or add an llm-model: label.',
    );
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    consoleErrorSpy.mockRestore();
  });
  it('should mark Claude rotation unavailable when no default model is configured', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl', 'llm-model:claude-sonnet-4-6'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: null,
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'All 1 configured Claude OAuth token(s) are unavailable',
      ),
    );
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    consoleWarnSpy.mockRestore();
  });
  it('should continue processing subsequent issues when one issue has no model configured', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1 (no model)',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
      createMockIssue({
        url: 'url2',
        title: 'Issue 2 (with model label)',
        labels: ['category:impl', 'llm-model:claude-sonnet-4-6'],
        status: 'Awaiting Workspace',
        number: 2,
        itemId: 'item-2',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: null,
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'No LLM model configured for issue url1. Provide --defaultLlmModelName or add an llm-model: label.',
    );
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url2',
        'agent1',
        'claude-sonnet-4-6',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i2',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
    consoleErrorSpy.mockRestore();
  });
  it('should handle no awaiting workspace issues gracefully', async () => {
    // Test that the loop handles an empty awaiting workspace issues array
    const preparationIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: [],
        status: 'Preparation',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(preparationIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: null,
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    // No issues are in 'Awaiting Workspace' status, so no updates should happen
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });
  it('should use custom maximumPreparingIssuesCount when provided', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 10 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: [],
        status: 'Awaiting Workspace',
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 3,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
  });
  it('should use default maximumPreparingIssuesCount of 6 when null is provided', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 12 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: [],
        status: 'Awaiting Workspace',
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(6);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(6);
  });
  it('should allow six preparing processes per available Claude OAuth token when maximumPreparingIssuesCount is null', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 20 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: [],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-b',
        token: 'token-b',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 12,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(12);
    const spawnedTokens = mockLocalCommandRunner.runCommand.mock.calls.map(
      (call) => call[2]?.env?.CLAUDE_CODE_OAUTH_TOKEN,
    );
    expect(spawnedTokens.filter((token) => token === 'token-a')).toHaveLength(
      6,
    );
    expect(spawnedTokens.filter((token) => token === 'token-b')).toHaveLength(
      6,
    );
  });
  it('should cap configured maximumPreparingIssuesCount to six per available Claude OAuth token', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 20 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: [],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-b',
        token: 'token-b',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 20,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(12);
  });

  it('should not skip issues from repositories with workflow blockers', async () => {
    const blockerIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Blocker Issue',
      labels: [],
      status: 'Awaiting Workspace',
      state: 'OPEN',
      story: 'Workflow blocker',
    });

    const issueInBlockedRepo = createMockIssue({
      url: 'https://github.com/user/repo/issues/101',
      title: 'Issue in blocked repo',
      labels: [],
      status: 'Awaiting Workspace',
      state: 'OPEN',
      story: 'Default Story',
    });

    const workflowBlockerMap: StoryObjectMap = new Map();
    workflowBlockerMap.set('Workflow blocker', {
      story: {
        id: 'story-blocker',
        name: 'Workflow blocker',
        color: 'RED',
        description: '',
      },
      storyIssue: null,
      issues: [blockerIssue],
    });
    workflowBlockerMap.set('Default Story', {
      story: {
        id: 'story-1',
        name: 'Default Story',
        color: 'BLUE',
        description: '',
      },
      storyIssue: null,
      issues: [issueInBlockedRepo],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(workflowBlockerMap);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
    const updatedUrls = mockIssueRepository.updateStatus.mock.calls.map(
      (call) => call[1].url,
    );
    expect(updatedUrls).toContain('https://github.com/user/repo/issues/100');
    expect(updatedUrls).toContain('https://github.com/user/repo/issues/101');
  });

  it('should skip issues that have dependedIssueUrls', async () => {
    const issueWithDependency = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Issue with dependency',
      labels: [],
      status: 'Awaiting Workspace',
      dependedIssueUrls: ['https://github.com/user/repo/issues/2'],
    });
    const issueWithoutDependency = createMockIssue({
      url: 'https://github.com/user/repo/issues/3',
      title: 'Issue without dependency',
      labels: [],
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([issueWithDependency, issueWithoutDependency]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'https://github.com/user/repo/issues/3',
      status: 'Preparation',
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should skip issues where nextActionHour is in the future', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2024-01-01T10:00:00'));

      const issueWithFutureNextActionHour = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue with future next action hour',
        labels: [],
        status: 'Awaiting Workspace',
        nextActionHour: 15,
      });
      const issueWithoutNextActionHour = createMockIssue({
        url: 'https://github.com/user/repo/issues/2',
        title: 'Issue without next action hour',
        labels: [],
        status: 'Awaiting Workspace',
        nextActionHour: null,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          issueWithFutureNextActionHour,
          issueWithoutNextActionHour,
        ]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-sonnet-4-6',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: 'https://github.com/user/repo/issues/2',
        status: 'Preparation',
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should skip issues where nextActionDate is tomorrow or more future', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2024-01-15T10:00:00'));

      const issueWithFutureNextActionDate = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue with future next action date',
        labels: [],
        status: 'Awaiting Workspace',
        nextActionDate: new Date('2024-01-16'),
      });
      const issueWithoutNextActionDate = createMockIssue({
        url: 'https://github.com/user/repo/issues/2',
        title: 'Issue without next action date',
        labels: [],
        status: 'Awaiting Workspace',
        nextActionDate: null,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          issueWithFutureNextActionDate,
          issueWithoutNextActionDate,
        ]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-sonnet-4-6',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: 'https://github.com/user/repo/issues/2',
        status: 'Preparation',
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not skip issues where nextActionDate is today', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2024-01-15T10:00:00'));

      const issueWithTodayNextActionDate = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue with today next action date',
        labels: [],
        status: 'Awaiting Workspace',
        nextActionDate: new Date('2024-01-15'),
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issueWithTodayNextActionDate]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-sonnet-4-6',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not skip issues where nextActionDate is in the past', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2024-01-15T10:00:00'));

      const issueWithPastNextActionDate = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue with past next action date',
        labels: [],
        status: 'Awaiting Workspace',
        nextActionDate: new Date('2024-01-14'),
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issueWithPastNextActionDate]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-sonnet-4-6',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not skip issues where nextActionHour is in the past or current hour', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2024-01-01T15:00:00'));

      const issueWithPastNextActionHour = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue with past next action hour',
        labels: [],
        status: 'Awaiting Workspace',
        nextActionHour: 10,
      });

      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issueWithPastNextActionHour]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-sonnet-4-6',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Preparation',
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should skip issues from non-allowed authors', async () => {
    const issueFromAllowedAuthor = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Issue from allowed author',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'user1',
    });
    const issueFromNonAllowedAuthor = createMockIssue({
      url: 'https://github.com/user/repo/issues/2',
      title: 'Issue from non-allowed author',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'user3',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        issueFromAllowedAuthor,
        issueFromNonAllowedAuthor,
      ]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['user1', 'user2'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should process no issues when allowedIssueAuthors is null (fail-closed)', async () => {
    const issue1 = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Issue 1',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'user1',
    });
    const issue2 = createMockIssue({
      url: 'https://github.com/user/repo/issues/2',
      title: 'Issue 2',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'user2',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([issue1, issue2]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: null,
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should process no issues when allowedIssueAuthors is an empty list (fail-closed)', async () => {
    const issue1 = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Issue 1',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'user1',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([issue1]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: [],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should process a previously bot-bypassed author only when explicitly listed', async () => {
    const botIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Bot issue',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'dependabot[bot]',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([botIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['dependabot[bot]'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should not process a previously bot-bypassed author when not listed', async () => {
    const botIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Bot issue',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'dependabot[bot]',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([botIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['owner'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should skip issues with empty author when allowedIssueAuthors is configured (deny-by-default)', async () => {
    const issueWithEmptyAuthor = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Issue with empty author',
      labels: [],
      status: 'Awaiting Workspace',
      author: '',
    });
    const issueWithKnownAuthor = createMockIssue({
      url: 'https://github.com/user/repo/issues/2',
      title: 'Issue with known author',
      labels: [],
      status: 'Awaiting Workspace',
      author: 'user1',
      number: 2,
      itemId: 'item-2',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([issueWithEmptyAuthor, issueWithKnownAuthor]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['user1', 'user2'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'https://github.com/user/repo/issues/2',
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should skip issue with empty author when allowedIssueAuthors is set', async () => {
    const issueWithEmptyAuthor = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Issue with empty author',
      labels: [],
      status: 'Awaiting Workspace',
      author: '',
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([issueWithEmptyAuthor]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['user1'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should pick up an awaiting workspace issue assigned to the manager', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue assigned to manager',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: ['manager-user'],
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Preparation',
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should skip an awaiting workspace issue with no assignees', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue with no assignees',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: [],
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should skip an awaiting workspace issue assigned only to a non-manager', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue assigned to non-manager only',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: ['someone-else'],
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should pick up an awaiting workspace issue whose assignees include the manager alongside other assignees', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Renovate PR auto-assigned to manager',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: ['renovate[bot]', 'manager-user'],
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should pick up only the manager-assigned issue among mixed assignee issues', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Assigned to manager',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: ['manager-user'],
        number: 1,
        itemId: 'item-1',
      }),
      createMockIssue({
        url: 'https://github.com/user/repo/issues/2',
        title: 'Assigned to client only',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: ['client-user'],
        number: 2,
        itemId: 'item-2',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'https://github.com/user/repo/issues/1',
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it('should not pass --codexHome when codexHomeCandidates is null', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });

  it('should not pass --codexHome when codexHomeCandidates is empty array', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: [],
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
  });

  it('should pass --codexHome with the candidate when codexHomeCandidates has one entry', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: ['.codex-dev1'],
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'url1',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i1',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        '--codexHome',
        '.codex-dev1',
      ],
    ]);
  });

  it('should cycle through codexHomeCandidates across multiple issues', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      }),
      createMockIssue({
        url: 'url2',
        title: 'Issue 2',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 2,
        itemId: 'item-2',
      }),
      createMockIssue({
        url: 'url3',
        title: 'Issue 3',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 3,
        itemId: 'item-3',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: ['.codex-dev1', '.codex-dev2'],
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1]).toContain(
      '--codexHome',
    );
    expect(
      mockLocalCommandRunner.runCommand.mock.calls[0][1][
        mockLocalCommandRunner.runCommand.mock.calls[0][1].indexOf(
          '--codexHome',
        ) + 1
      ],
    ).toBe('.codex-dev1');
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][1]).toContain(
      '--codexHome',
    );
    expect(
      mockLocalCommandRunner.runCommand.mock.calls[1][1][
        mockLocalCommandRunner.runCommand.mock.calls[1][1].indexOf(
          '--codexHome',
        ) + 1
      ],
    ).toBe('.codex-dev2');
    expect(mockLocalCommandRunner.runCommand.mock.calls[2][1]).toContain(
      '--codexHome',
    );
    expect(
      mockLocalCommandRunner.runCommand.mock.calls[2][1][
        mockLocalCommandRunner.runCommand.mock.calls[2][1].indexOf(
          '--codexHome',
        ) + 1
      ],
    ).toBe('.codex-dev1');
  });

  it('should persist Preparation status via updateStatus with resolved status option id (regression for issue #519)', async () => {
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/519',
      title: 'Regression issue',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      itemId: 'item-regression',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(mockProject);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'https://github.com/user/repo/issues/519',
      itemId: 'item-regression',
    });
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
    const updateStatusCallOrder =
      mockIssueRepository.updateStatus.mock.invocationCallOrder[0];
    const runCommandCallOrder =
      mockLocalCommandRunner.runCommand.mock.invocationCallOrder[0];
    expect(updateStatusCallOrder).toBeLessThan(runCommandCallOrder);
  });

  it('should return early and log an error when preparationStatus option is not in the project', async () => {
    const projectWithoutPreparation: Project = {
      ...createMockProject(),
      status: {
        name: 'Status',
        fieldId: 'status-field-id',
        statuses: [
          {
            id: '1',
            name: 'Awaiting Workspace',
            color: 'GRAY',
            description: '',
          },
          { id: '3', name: 'Done', color: 'GREEN', description: '' },
        ],
      },
    };
    const awaitingIssue = createMockIssue({
      url: 'url-missing-option',
      title: 'Missing Preparation Option',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(projectWithoutPreparation);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "Preparation status option 'Preparation' not found in project.",
    );
    consoleErrorSpy.mockRestore();
  });

  it('should call getStoryObjectMap with the resolved project', async () => {
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([]),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: null,
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.getStoryObjectMap).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'project-1' }),
    );
  });

  it('should skip closed issues in awaiting workspace status', async () => {
    const closedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      title: 'Closed issue',
      labels: [],
      status: 'Awaiting Workspace',
      isClosed: true,
    });
    const openIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/2',
      number: 2,
      title: 'Open issue',
      labels: [],
      status: 'Awaiting Workspace',
      isClosed: false,
    });

    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([closedIssue, openIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: 'https://github.com/user/repo/issues/2',
    });
  });

  it('should pass CLAUDE_CODE_OAUTH_TOKEN and ANTHROPIC_BASE_URL to runCommand when tokens are available', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mock.calls,
    ).toHaveLength(1);
    expect(
      mockClaudeTokenUsageRepository.ensureObservable.mock.calls,
    ).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-a',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should fill the first Claude OAuth token to its concurrent limit before using the next token across multiple awaiting issues', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      }),
      createMockIssue({
        url: 'url2',
        title: 'Issue 2',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 2,
        itemId: 'item-2',
      }),
      createMockIssue({
        url: 'url3',
        title: 'Issue 3',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 3,
        itemId: 'item-3',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-b',
        token: 'token-b',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-a',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][2]).toMatchObject({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-a',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[2][2]).toMatchObject({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-a',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should not inject env when no tokens are available', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue(
      [],
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toBeUndefined();
    expect(
      mockClaudeTokenUsageRepository.ensureObservable.mock.calls,
    ).toHaveLength(0);
  });

  it('should choose the sooner-7-day-reset token when two eligible tokens have equal remaining capacity', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-far-reset',
        token: 'token-far-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
      {
        name: 'token-soon-reset',
        token: 'token-soon-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-soon-reset' },
    });
  });

  it('should keep filling the partially used token rather than switching to an idle token when both share the same 7-day free ratio and reset', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
      'token-busy': 4,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const sharedResetsAt = nowEpochSeconds + 30 * 3600;
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-busy',
        token: 'token-busy',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: {
            rejected: false,
            resetsAt: sharedResetsAt,
          },
        },
      },
      {
        name: 'token-idle',
        token: 'token-idle',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: {
            rejected: false,
            resetsAt: sharedResetsAt,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-busy' },
    });
  });

  it('should exclude a token with zero remaining capacity even when its 7-day reset is the soonest', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
      'token-soon-but-full': 6,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-soon-but-full',
        token: 'token-soon-but-full',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: {
            rejected: false,
            resetsAt: nowEpochSeconds + 10 * 3600,
          },
        },
      },
      {
        name: 'token-later-with-capacity',
        token: 'token-later-with-capacity',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-later-with-capacity' },
    });
  });

  it('should pick the token with the soonest 7-day reset deadline first', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-far-reset',
        token: 'token-far-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.7,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
      {
        name: 'token-soon-reset',
        token: 'token-soon-reset',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0.2,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-soon-reset',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should pick the soonest-7-day-reset token first even when existing Preparation issues exist (regression for issue 748)', async () => {
    const preparationIssues: Issue[] = Array.from({ length: 3 }, (_, i) =>
      createMockIssue({
        url: `https://github.com/user/repo/issues/${i + 1}`,
        title: `Preparing Issue ${i + 1}`,
        labels: [],
        status: 'Preparation',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Awaiting Issue',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 100,
      itemId: 'item-100',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...preparationIssues, awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-far-reset',
        token: 'token-far-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.7,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
      {
        name: 'token-soon-reset',
        token: 'token-soon-reset',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0.2,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-soon-reset',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should exclude blocked tokens from rotation', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-blocked',
        token: 'token-blocked',
        fiveHourUtilization: 0.05,
        sevenDayUtilization: 0,
        blocked: true,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-ok',
        token: 'token-ok',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-ok',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should exclude a token whose cooldown has not yet lapsed from rotation', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-cooldown',
        token: 'token-cooldown',
        fiveHourUtilization: 0.05,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: nowEpochSeconds + 90,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-ok',
        token: 'token-ok',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-ok',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should skip preparation when every configured token is blocked', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0.05,
        sevenDayUtilization: 0,
        blocked: true,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-b',
        token: 'token-b',
        fiveHourUtilization: 0.08,
        sevenDayUtilization: 0,
        blocked: true,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(
      mockClaudeTokenUsageRepository.ensureObservable.mock.calls,
    ).toHaveLength(0);
    expect(mockProjectRepository.getByUrl.mock.calls.length).toBeGreaterThan(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Claude tasks will be skipped'),
    );
    consoleWarnSpy.mockRestore();
  });

  it('should still spawn on a token at or above 95 percent 5h utilization because 5h utilization no longer excludes a token', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0.95,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-b',
        token: 'token-b',
        fiveHourUtilization: 0.97,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-a',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
    expect(consoleWarnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('5h utilization >= 90%'),
    );
    consoleWarnSpy.mockRestore();
  });

  it('should keep filling the token whose 7-day window resets soonest across spawns while it has remaining capacity', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      }),
      createMockIssue({
        url: 'url2',
        title: 'Issue 2',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 2,
        itemId: 'item-2',
      }),
      createMockIssue({
        url: 'url3',
        title: 'Issue 3',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 3,
        itemId: 'item-3',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-7d-mid-reset',
        token: 'token-7d-mid-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.5,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 50 * 3600,
          },
        },
      },
      {
        name: 'token-7d-soon-reset',
        token: 'token-7d-soon-reset',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 10 * 3600,
          },
        },
      },
      {
        name: 'token-7d-far-reset',
        token: 'token-7d-far-reset',
        fiveHourUtilization: 0.3,
        sevenDayUtilization: 0.7,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 150 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-soon-reset' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-soon-reset' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[2][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-soon-reset' },
    });
  });

  it('should pick the token with the sooner 7-day reset first', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 1 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-more-budget-sooner-reset',
        token: 'token-more-budget-sooner-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.2,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 200 * 3600,
          },
        },
      },
      {
        name: 'token-less-budget-later-reset',
        token: 'token-less-budget-later-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.7,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 300 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-more-budget-sooner-reset' },
    });
  });

  it('should fill the token whose 7-day window resets sooner first, even when another token has more free 7-day budget and cannot be drained before its deadline', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 1 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-least-budget-sooner-reset',
        token: 'token-least-budget-sooner-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.9,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 84 * 3600,
          },
        },
      },
      {
        name: 'token-undrainable-before-deadline',
        token: 'token-undrainable-before-deadline',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.2,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 94 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-least-budget-sooner-reset' },
    });
  });

  it('should fill the more-7-day-budget token to its concurrent limit before moving to the token with less budget when both 7-day resets are equal', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 3 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
      'token-more-budget': 4,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-more-budget',
        token: 'token-more-budget',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-least-budget',
        token: 'token-least-budget',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.7,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-more-budget' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-more-budget' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[2][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-least-budget' },
    });
  });

  it('should keep excluding an API-rejected token even when it has the least 7-day budget', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 1 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-rejected-least-budget',
        token: 'token-rejected-least-budget',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.9,
        blocked: false,
        rejected: true,
        fiveHourRejected: true,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 200 * 3600,
          },
        },
      },
      {
        name: 'token-ok',
        token: 'token-ok',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 200 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-ok' },
    });
  });

  it('should move to the next-soonest-reset token only after the soonest token capacity is exhausted', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 3 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
      'token-7d-soon-reset': 5,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-7d-soon-reset',
        token: 'token-7d-soon-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 10 * 3600,
          },
        },
      },
      {
        name: 'token-7d-far-reset',
        token: 'token-7d-far-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 150 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-soon-reset' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-far-reset' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[2][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-far-reset' },
    });
  });

  it('should cap total tasks to the sum of per-token 7-day adaptive concurrent limits', async () => {
    const awaitingIssues: Issue[] = Array.from({ length: 10 }, (_, i) =>
      createMockIssue({
        url: `url${i + 1}`,
        title: `Issue ${i + 1}`,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: i + 1,
        itemId: `item-${i + 1}`,
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-at-90-percent-7d',
        token: 'token-at-90-percent-7d',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.9,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    const spawnedTokens = mockLocalCommandRunner.runCommand.mock.calls.map(
      (call) => call[2]?.env?.CLAUDE_CODE_OAUTH_TOKEN,
    );
    expect(
      spawnedTokens.filter((token) => token === 'token-at-90-percent-7d'),
    ).toHaveLength(3);
  });

  it('should exclude a rejected token from rotation', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-rejected',
        token: 'token-rejected',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: true,
        fiveHourRejected: true,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-ok',
        token: 'token-ok',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-ok',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should re-admit a token after its 5h window reset normalizes utilization to 0 and clears rejection', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-reset',
        token: 'token-reset',
        fiveHourUtilization: 0,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-busy',
        token: 'token-busy',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-reset',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should exclude a token whose 5h window has not reset and remains at or above threshold', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-saturated',
        token: 'token-saturated',
        fiveHourUtilization: 0.95,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: true,
        fiveHourRejected: true,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-ok',
        token: 'token-ok',
        fiveHourUtilization: 0.2,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-ok',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should skip preparation when every configured token is rejected', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a',
        token: 'token-a',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: true,
        fiveHourRejected: true,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-b',
        token: 'token-b',
        fiveHourUtilization: 0.2,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: true,
        fiveHourRejected: true,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(
      mockClaudeTokenUsageRepository.ensureObservable.mock.calls,
    ).toHaveLength(0);
    expect(mockProjectRepository.getByUrl.mock.calls.length).toBeGreaterThan(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Claude tasks will be skipped'),
    );
    consoleWarnSpy.mockRestore();
  });

  it('should proceed with legacy spawn without env injection when no token list is configured', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue(
      [],
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(
      mockClaudeTokenUsageRepository.ensureObservable.mock.calls,
    ).toHaveLength(0);
    expect(mockProjectRepository.getByUrl).toHaveBeenCalled();
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toBeUndefined();
  });

  it('should re-admit a token whose seven_day_sonnet rejection has been cleared by stale-reset expiry', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const pastReset = Math.floor(Date.now() / 1000) - 3600;
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-recovered',
        token: 'token-recovered',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_sonnet: { rejected: false, resetsAt: pastReset },
        },
      },
      {
        name: 'token-busy',
        token: 'token-busy',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-sonnet-4-6',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-recovered',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should not exclude a token for a sonnet-only rejection when the model is opus', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const futureReset = Math.floor(Date.now() / 1000) + 3600;
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-sonnet-exhausted',
        token: 'token-sonnet-exhausted',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_sonnet: { rejected: true, resetsAt: futureReset },
        },
      },
      {
        name: 'token-higher-util',
        token: 'token-higher-util',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-sonnet-exhausted',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should exclude a token whose generic seven_day weekly limit is rejected regardless of model', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const futureReset = Math.floor(Date.now() / 1000) + 3600;
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-weekly-exhausted',
        token: 'token-weekly-exhausted',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: { rejected: true, resetsAt: futureReset },
        },
      },
      {
        name: 'token-ok',
        token: 'token-ok',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-ok',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should pick the token whose 7-day reset is sooner before the token whose 7-day reset is farther', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-b-far-reset',
        token: 'token-b-far-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
      {
        name: 'token-a-soon-reset',
        token: 'token-a-soon-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-a-soon-reset',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should exclude a blocked token even when it has a sooner 7-day reset than an eligible token', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a-blocked-soon-reset',
        token: 'token-a-blocked-soon-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: true,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
      {
        name: 'token-b-far-reset',
        token: 'token-b-far-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-b-far-reset',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should place a token whose 7-day reset is unknown after a token whose 7-day reset is known', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      }),
      createMockIssue({
        url: 'url2',
        title: 'Issue 2',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 2,
        itemId: 'item-2',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-a-unknown-reset',
        token: 'token-a-unknown-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'token-b-known-soon-reset',
        token: 'token-b-known-soon-reset',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-b-known-soon-reset' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-b-known-soon-reset' },
    });
  });

  it('should drain the soonest-reset token first when only the generic seven_day weekly limit (as bridged by the proxy from the snapshot top-level sevenDayReset) is present', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      }),
      createMockIssue({
        url: 'url2',
        title: 'Issue 2',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 2,
        itemId: 'item-2',
      }),
      createMockIssue({
        url: 'url3',
        title: 'Issue 3',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 3,
        itemId: 'item-3',
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-7d-far',
        token: 'token-7d-far',
        fiveHourUtilization: 0.05,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 150 * 3600,
          },
        },
      },
      {
        name: 'token-7d-soon',
        token: 'token-7d-soon',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 10 * 3600,
          },
        },
      },
      {
        name: 'token-7d-mid',
        token: 'token-7d-mid',
        fiveHourUtilization: 0.3,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 50 * 3600,
          },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-soon' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[1][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-soon' },
    });
    expect(mockLocalCommandRunner.runCommand.mock.calls[2][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-7d-soon' },
    });
  });

  it('should order tied 7-day deadlines by the larger 7-day free ratio when only the generic seven_day weekly limit (as bridged by the proxy) is present, ignoring 5-hour utilization', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const sharedResetsAt = nowEpochSeconds + 50 * 3600;
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-busy-5h',
        token: 'token-busy-5h',
        fiveHourUtilization: 0.6,
        sevenDayUtilization: 0.5,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: { rejected: false, resetsAt: sharedResetsAt },
        },
      },
      {
        name: 'token-idle-5h',
        token: 'token-idle-5h',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: { rejected: false, resetsAt: sharedResetsAt },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-idle-5h',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  it('should order identical 7-day reset deadlines by the larger 7-day free ratio, ignoring 5-hour utilization', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const sharedResetsAt = nowEpochSeconds + 50 * 3600;
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-busy-5h',
        token: 'token-busy-5h',
        fiveHourUtilization: 0.6,
        sevenDayUtilization: 0.5,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: { rejected: false, resetsAt: sharedResetsAt },
        },
      },
      {
        name: 'token-idle-5h',
        token: 'token-idle-5h',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: { rejected: false, resetsAt: sharedResetsAt },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: 'token-idle-5h',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
      },
    });
  });

  describe('agent selection precedence', () => {
    const runWithIssueLabels = async (params: {
      labels: string[];
      defaultAgentName: string;
      defaultLlmAgentName: string | null;
      labelsAsLlmAgentName: string[] | null;
      agent?: string | null;
    }): Promise<string> => {
      const awaitingIssues: Issue[] = [
        createMockIssue({
          url: 'url1',
          title: 'Issue 1',
          labels: params.labels,
          status: 'Awaiting Workspace',
          agent: params.agent ?? null,
        }),
      ];
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap(awaitingIssues),
      );
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
          agent: params.agent ?? null,
        }),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: params.defaultAgentName,
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: params.defaultLlmAgentName,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: params.labelsAsLlmAgentName,
        normalConcurrentLimit: 6,
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
      const awArgs = mockLocalCommandRunner.runCommand.mock.calls[0][1];
      return awArgs[1];
    };

    it('strips the llm-agent: prefix from the project agent field value', async () => {
      const selectedAgent = await runWithIssueLabels({
        agent: 'llm-agent:impl',
        labels: [],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: null,
      });
      expect(selectedAgent).toBe('impl');
    });

    it('keeps a project agent field value that carries no llm-agent: prefix', async () => {
      const selectedAgent = await runWithIssueLabels({
        agent: 'developer',
        labels: [],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: null,
      });
      expect(selectedAgent).toBe('developer');
    });

    it('uses defaultAgentName when Agent field is empty, ignoring llm-agent: label and labelsAsLlmAgentName', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['llm-agent:explicit-agent', 'story', 'category:impl'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['story'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('uses defaultAgentName when Agent field is empty, ignoring labelsAsLlmAgentName and category: label', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['story', 'category:impl'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['story'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('uses defaultAgentName when Agent field is empty, ignoring colon-containing label in labelsAsLlmAgentName', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['story:body-condition', 'category:impl'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['story', 'story:body-condition'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('uses defaultAgentName when Agent field is empty, ignoring category: label and unmatched labelsAsLlmAgentName', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['unrelated-label', 'category:impl'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['story'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('uses defaultAgentName when Agent field is empty, ignoring defaultLlmAgentName', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['unrelated-label'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['story'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('falls through to defaultAgentName when no llm-agent:, no labelsAsLlmAgentName match, no category: label, and no defaultLlmAgentName', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['unrelated-label'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: null,
        labelsAsLlmAgentName: ['story'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('ignores labels that are not listed in labelsAsLlmAgentName', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['untracked-label'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['story'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('ignores labels that are not listed in labelsAsLlmAgentName when other entries are present', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['untracked-label', 'another-untracked-label'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['story', 'story:body-condition'],
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('uses defaultAgentName when labelsAsLlmAgentName is null and Agent field is empty', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['category:impl'],
        defaultAgentName: 'default-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: null,
      });
      expect(selectedAgent).toBe('default-agent');
    });

    it('uses defaultAgentName when Agent field is empty and a bare label matches labelsAsLlmAgentName', async () => {
      const selectedAgent = await runWithIssueLabels({
        labels: ['chore'],
        defaultAgentName: 'triage-agent',
        defaultLlmAgentName: 'default-llm-agent',
        labelsAsLlmAgentName: ['chore'],
      });
      expect(selectedAgent).toBe('triage-agent');
    });
  });

  describe('dispatches using the live re-fetched Agent field value, not the stale cached one', () => {
    const runWithCachedAndLiveAgent = async (params: {
      cachedAgent: string | null;
      liveAgent: string | null;
      defaultAgentName: string;
    }): Promise<string> => {
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          createMockIssue({
            url: 'url1',
            title: 'Issue 1',
            labels: [],
            status: 'Awaiting Workspace',
            dependedIssueUrls: [],
            agent: params.cachedAgent,
          }),
        ]),
      );
      mockIssueRepository.get.mockResolvedValue(
        createMockIssue({
          url: 'url1',
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
          agent: params.liveAgent,
        }),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: params.defaultAgentName,
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
      return mockLocalCommandRunner.runCommand.mock.calls[0][1][1];
    };

    it.each<{
      name: string;
      cachedAgent: string | null;
      liveAgent: string | null;
      defaultAgentName: string;
      expectedDispatchedAgent: string;
    }>([
      {
        name: 'dispatches the live re-fetched agent when it differs from the stale cached agent',
        cachedAgent: 'chore',
        liveAgent: 'developer',
        defaultAgentName: 'fallback-agent',
        expectedDispatchedAgent: 'developer',
      },
      {
        name: 'dispatches the cached agent unchanged when the live re-fetch confirms it is still current',
        cachedAgent: 'chore',
        liveAgent: 'chore',
        defaultAgentName: 'fallback-agent',
        expectedDispatchedAgent: 'chore',
      },
      {
        name: 'falls back to defaultAgentName when the live re-fetch shows the Agent field cleared, even though the cached snapshot had an agent set',
        cachedAgent: 'developer',
        liveAgent: null,
        defaultAgentName: 'default-agent',
        expectedDispatchedAgent: 'default-agent',
      },
      {
        name: 'dispatches the live re-fetched agent, not defaultAgentName, when the cached snapshot had no agent set',
        cachedAgent: null,
        liveAgent: 'developer',
        defaultAgentName: 'default-agent',
        expectedDispatchedAgent: 'developer',
      },
    ])(
      '$name',
      async ({
        cachedAgent,
        liveAgent,
        defaultAgentName,
        expectedDispatchedAgent,
      }) => {
        const dispatchedAgent = await runWithCachedAndLiveAgent({
          cachedAgent,
          liveAgent,
          defaultAgentName,
        });
        expect(dispatchedAgent).toBe(expectedDispatchedAgent);
      },
    );
  });

  describe('NO STORY story bypasses the Agent field for agent selection', () => {
    const projectWithAgentOption = (
      optionId: string,
      optionName: string,
    ): Project => ({
      ...createMockProject(),
      agent: {
        name: 'Agent',
        fieldId: 'agent-field-id',
        options: [
          { id: optionId, name: optionName, color: 'GRAY', description: '' },
        ],
      },
    });

    it('dispatches the Agent field value and does not overwrite the Agent field when story is NO STORY and agent field is set', async () => {
      const project = projectWithAgentOption(
        'agent-option-systems-analyst',
        'systems-analyst',
      );
      const noStoryIssueWithAgentSet = createMockIssue({
        url: 'url1',
        status: 'Awaiting Workspace',
        labels: [],
        story:
          "regular / NO STORY; DON'T WORK ON THIS STORY, NEED TO SET STORY FIELD",
        agent: 'systems-analyst',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([noStoryIssueWithAgentSet]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        noStoryIssueWithAgentSet,
      ]);
      mockIssueRepository.get.mockResolvedValue(noStoryIssueWithAgentSet);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'systems-analyst',
      );
    });

    it('dispatches the explicitly designated agent even when story is NO STORY', async () => {
      const project = projectWithAgentOption('agent-option-liaison', 'liaison');
      const noStoryIssueWithLiaisonAgent = createMockIssue({
        url: 'url1',
        status: 'Awaiting Workspace',
        labels: [],
        story:
          "regular / NO STORY; DON'T WORK ON THIS STORY, NEED TO SET STORY FIELD",
        agent: 'liaison',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([noStoryIssueWithLiaisonAgent]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        noStoryIssueWithLiaisonAgent,
      ]);
      mockIssueRepository.get.mockResolvedValue(noStoryIssueWithLiaisonAgent);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'liaison',
      );
    });

    it('dispatches to defaultAgentName without setting the Agent field when story is NO STORY and agent field is null', async () => {
      const project = projectWithAgentOption('agent-option-agent1', 'agent1');
      const noStoryIssueWithNoAgent = createMockIssue({
        url: 'url1',
        status: 'Awaiting Workspace',
        labels: [],
        story:
          "regular / NO STORY; DON'T WORK ON THIS STORY, NEED TO SET STORY FIELD",
        agent: null,
      });
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([noStoryIssueWithNoAgent]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        noStoryIssueWithNoAgent,
      ]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'agent1',
      );
    });

    it('dispatches to defaultAgentName without setting the Agent field when story is null and agent field is null', async () => {
      const project = projectWithAgentOption('agent-option-agent1', 'agent1');
      const nullStoryIssueWithNoAgent = createMockIssue({
        url: 'url1',
        status: 'Awaiting Workspace',
        labels: [],
        story: null,
        agent: null,
      });
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      mockIssueRepository.getAllOpened.mockResolvedValue([
        nullStoryIssueWithNoAgent,
      ]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: [],
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.setIssueAgentField).not.toHaveBeenCalled();
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][1]).toBe(
        'agent1',
      );
    });
  });

  it('should select a token whose legacy per-model limit is rejected but the unified seven_day key is absent', async () => {
    const awaitingIssue = createMockIssue({
      url: 'url1',
      title: 'Issue 1',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 1,
      itemId: 'item-1',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const futureReset = Math.floor(Date.now() / 1000) + 3600;
    mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
      {
        name: 'token-with-opus-rejected',
        token: 'token-with-opus-rejected',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day_opus: { rejected: true, resetsAt: futureReset },
        },
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-with-opus-rejected' },
    });
  });

  describe('per-token in-flight global concurrency enforcement', () => {
    it('should not spawn when the selected token already has its full in-flight limit occupied by processes from other projects', async () => {
      const awaitingIssues: Issue[] = [
        createMockIssue({
          url: 'url1',
          title: 'Issue 1',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
          number: 1,
          itemId: 'item-1',
        }),
      ];
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap(awaitingIssues),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-at-90-percent-7d',
          token: 'token-at-90-percent-7d',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.9,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
        'token-at-90-percent-7d': 3,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    });

    it('should allow spawning up to the remaining capacity when a token is partially in use globally', async () => {
      const awaitingIssues: Issue[] = Array.from({ length: 5 }, (_, i) =>
        createMockIssue({
          url: `url${i + 1}`,
          title: `Issue ${i + 1}`,
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
          number: i + 1,
          itemId: `item-${i + 1}`,
        }),
      );
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap(awaitingIssues),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-at-90-percent-7d',
          token: 'token-at-90-percent-7d',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.9,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
        'token-at-90-percent-7d': 1,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
    });

    it('should pick the token with the most 7-day remaining budget when both 7-day resets are equal', async () => {
      const awaitingIssues: Issue[] = [
        createMockIssue({
          url: 'url1',
          title: 'Issue 1',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
          number: 1,
          itemId: 'item-1',
        }),
      ];
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap(awaitingIssues),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-a',
          token: 'token-a',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.9,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
        {
          name: 'token-b',
          token: 'token-b',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.1,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
        'token-a': 2,
        'token-b': 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][2]).toMatchObject({
        env: {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-b',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787',
        },
      });
    });
  });

  it('should log one aggregate spawn candidate exclusion summary per run with counts by reason', async () => {
    const currentHour = new Date().getUTCHours();
    const dayAfterTomorrow = new Date();
    dayAfterTomorrow.setUTCDate(dayAfterTomorrow.getUTCDate() + 2);
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/11',
        title: 'Depended Issue',
        status: 'Awaiting Workspace',
        number: 11,
        dependedIssueUrls: ['https://github.com/user/repo/issues/99'],
      }),
      createMockIssue({
        url: 'https://github.com/user/repo/issues/12',
        title: 'Future Next Action Date Issue',
        status: 'Awaiting Workspace',
        number: 12,
        nextActionDate: dayAfterTomorrow,
      }),
      createMockIssue({
        url: 'https://github.com/user/repo/issues/13',
        title: 'Future Next Action Hour Issue',
        status: 'Awaiting Workspace',
        number: 13,
        nextActionHour: currentHour + 1,
      }),
      createMockIssue({
        url: 'https://github.com/user/repo/issues/14',
        title: 'Disallowed Author Issue',
        status: 'Awaiting Workspace',
        number: 14,
        author: 'not-allowed-user',
      }),
      createMockIssue({
        url: 'https://github.com/user/repo/issues/14b',
        title: 'Not Assigned To Manager Issue',
        status: 'Awaiting Workspace',
        number: 145,
        assignees: ['someone-else'],
      }),
      createMockIssue({
        url: 'https://github.com/user/repo/issues/15',
        title: 'Spawnable Issue',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 15,
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    const summaryCalls = consoleLogSpy.mock.calls.filter((call) =>
      String(call[0]).includes('Spawn candidate exclusion summary'),
    );
    expect(summaryCalls).toHaveLength(1);
    expect(summaryCalls[0][0]).toBe(
      'Spawn candidate exclusion summary for https://github.com/user/repo: dependedIssueUrls=1, recentlyCreated=0, futureNextActionDate=1, nextActionHourNotReached=1, authorNotAllowed=1, notAssignedToManager=1',
    );
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][0]).toBe(
      'https://github.com/user/repo/issues/15',
    );
    consoleLogSpy.mockRestore();
  });

  it('should log the aggregate exclusion summary with zero counts when nothing is excluded', async () => {
    const awaitingIssues: Issue[] = [
      createMockIssue({
        url: 'https://github.com/user/repo/issues/21',
        title: 'Spawnable Issue',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 21,
      }),
    ];
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap(awaitingIssues),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    const summaryCalls = consoleLogSpy.mock.calls.filter((call) =>
      String(call[0]).includes('Spawn candidate exclusion summary'),
    );
    expect(summaryCalls).toHaveLength(1);
    expect(summaryCalls[0][0]).toBe(
      'Spawn candidate exclusion summary for https://github.com/user/repo: dependedIssueUrls=0, recentlyCreated=0, futureNextActionDate=0, nextActionHourNotReached=0, authorNotAllowed=0, notAssignedToManager=0',
    );
    consoleLogSpy.mockRestore();
  });

  describe('author-not-allowed issues in Awaiting Owner', () => {
    const notAllowedIssueUrl = 'https://github.com/user/repo/issues/100';
    const otherNotAllowedIssueUrl = 'https://github.com/user/repo/issues/101';
    const awaitingOwnerOptionId = 'awaiting-owner-id';
    const awaitingWorkspaceOptionId = '1';
    const notAllowedNotice =
      "This issue's author (not-allowed-user) is not on the approved author list for automatic processing. Owner review is required before this issue can proceed.";

    const projectWithAwaitingOwner = (): Project => ({
      ...createMockProject(),
      status: {
        ...createMockProject().status,
        statuses: [
          ...createMockProject().status.statuses,
          {
            id: awaitingOwnerOptionId,
            name: 'Awaiting Owner',
            color: 'GREEN',
            description: '',
          },
        ],
      },
    });

    const notAllowedIssue = (url: string, number: number): Issue =>
      buildMockIssue({
        url,
        number,
        title: 'Disallowed Author Issue',
        status: 'Awaiting Workspace',
        author: 'not-allowed-user',
        dependedIssueUrls: [],
      });

    const runPreparation = (
      project: Project,
      allowedIssueAuthors: string[] | null,
    ): Promise<unknown> => {
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      return useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors,
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
    };

    it.each([
      { name: 'null', allowedIssueAuthors: null },
      { name: 'empty', allowedIssueAuthors: [] },
    ])(
      'posts no notice and moves nothing when the allowed author list is $name',
      async ({ allowedIssueAuthors }) => {
        const issue = notAllowedIssue(notAllowedIssueUrl, 100);
        mockIssueRepository.getStoryObjectMap.mockResolvedValue(
          createMockStoryObjectMap([issue]),
        );

        await runPreparation(projectWithAwaitingOwner(), allowedIssueAuthors);

        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
        expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      },
    );

    it('still moves an author-not-allowed issue to Awaiting Owner when no preparing capacity is left', async () => {
      const issue = notAllowedIssue(notAllowedIssueUrl, 100);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );
      mockProjectRepository.getByUrl.mockResolvedValue(
        projectWithAwaitingOwner(),
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: 0,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });

      expect(mockIssueRepository.createCommentByUrl.mock.calls).toEqual([
        [notAllowedIssueUrl, notAllowedNotice],
      ]);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe(
        awaitingOwnerOptionId,
      );
    });

    it('leaves an allowed-author Awaiting Workspace issue without the notice or a move to Awaiting Owner', async () => {
      const issue = buildMockIssue({
        url: notAllowedIssueUrl,
        number: 100,
        title: 'Allowed Author Issue',
        status: 'Awaiting Workspace',
        author: 'testuser',
        dependedIssueUrls: [],
      });
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );

      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await runPreparation(projectWithAwaitingOwner(), ['testuser']);

      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalledWith(
        notAllowedIssueUrl,
        notAllowedNotice,
      );
      expect(
        mockIssueRepository.updateStatus.mock.calls.some(
          (call) => call[2] === awaitingOwnerOptionId,
        ),
      ).toBe(false);
    });

    it('posts the notice and then moves the issue to Awaiting Owner, never to Todo by human', async () => {
      const issue = notAllowedIssue(notAllowedIssueUrl, 100);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );

      await runPreparation(projectWithAwaitingOwner(), ['testuser']);

      expect(mockIssueRepository.createCommentByUrl.mock.calls).toEqual([
        [notAllowedIssueUrl, notAllowedNotice],
      ]);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      const [, movedIssue, movedOptionId] =
        mockIssueRepository.updateStatus.mock.calls[0];
      expect(movedIssue.url).toBe(notAllowedIssueUrl);
      expect(movedOptionId).toBe(awaitingOwnerOptionId);
    });

    it('moves the issue even when the notice already exists, without posting it again', async () => {
      const issue = notAllowedIssue(notAllowedIssueUrl, 100);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );
      mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        {
          id: 4,
          author: 'bot',
          body: notAllowedNotice,
          createdAt: new Date('2015-01-01T00:00:00Z'),
        },
      ]);

      await runPreparation(projectWithAwaitingOwner(), ['testuser']);

      expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe(
        awaitingOwnerOptionId,
      );
    });

    it('does not move the issue when its Status changed after the snapshot was read', async () => {
      const issue = notAllowedIssue(notAllowedIssueUrl, 100);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );
      mockIssueRepository.get.mockResolvedValue(
        buildMockIssue({ ...issue, status: 'Preparation' }),
      );

      await runPreparation(projectWithAwaitingOwner(), ['testuser']);

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    });

    it.each([
      { name: 'null', allowedIssueAuthors: null },
      { name: 'empty', allowedIssueAuthors: [] as string[] },
    ])(
      'posts nothing and moves nothing when the allowed author list is $name',
      async ({ allowedIssueAuthors }) => {
        const issue = notAllowedIssue(notAllowedIssueUrl, 100);
        mockIssueRepository.getStoryObjectMap.mockResolvedValue(
          createMockStoryObjectMap([issue]),
        );

        await runPreparation(projectWithAwaitingOwner(), allowedIssueAuthors);

        expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(
          0,
        );
        expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
      },
    );

    it('posts the notice but moves nothing when the project has no Awaiting Owner option', async () => {
      const issue = notAllowedIssue(notAllowedIssueUrl, 100);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );

      await runPreparation(createMockProject(), ['testuser']);

      expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    });

    it('keeps moving the other issues when one Status write fails, then reports the failure', async () => {
      const failingIssue = notAllowedIssue(notAllowedIssueUrl, 100);
      const otherIssue = notAllowedIssue(otherNotAllowedIssueUrl, 101);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([failingIssue, otherIssue]),
      );
      mockIssueRepository.updateStatus.mockImplementation(
        async (_project, issue) => {
          if (issue.url === notAllowedIssueUrl) {
            throw new Error('status write failed');
          }
        },
      );

      await expect(
        runPreparation(projectWithAwaitingOwner(), ['testuser']),
      ).rejects.toThrow(/Failed 1 operation\(s\) while dispatching/);

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
      expect(mockIssueRepository.updateStatus.mock.calls[1][1].url).toBe(
        otherNotAllowedIssueUrl,
      );
    });

    it('does not move an issue whose notice could not be written', async () => {
      const issue = notAllowedIssue(notAllowedIssueUrl, 100);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );
      mockIssueRepository.createCommentByUrl.mockRejectedValue(
        new Error('comment write failed'),
      );

      await expect(
        runPreparation(projectWithAwaitingOwner(), ['testuser']),
      ).rejects.toThrow(/Failed 1 operation\(s\) while dispatching/);

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    });

    it('keeps the issue in Awaiting Owner across two scheduled cycles when the owner replied and an agent commented', async () => {
      let storedStatus = 'Awaiting Workspace';
      const issueComments: Comment[] = [];
      mockIssueRepository.getStoryObjectMap.mockImplementation(async () =>
        createMockStoryObjectMap([
          buildMockIssue({
            ...notAllowedIssue(notAllowedIssueUrl, 100),
            status: storedStatus,
          }),
        ]),
      );
      mockIssueRepository.get.mockImplementation(async () =>
        buildMockIssue({
          ...notAllowedIssue(notAllowedIssueUrl, 100),
          status: storedStatus,
        }),
      );
      mockIssueRepository.getIssueOrPullRequestComments.mockImplementation(
        async () =>
          mockIssueRepository.createCommentByUrl.mock.calls.map(
            ([, body], index) => ({
              id: index + 1,
              author: 'bot',
              body,
              createdAt: new Date(),
            }),
          ),
      );
      mockIssueRepository.updateStatus.mockImplementation(
        async (_project, _issue, optionId) => {
          storedStatus =
            optionId === awaitingOwnerOptionId
              ? 'Awaiting Owner'
              : 'Awaiting Workspace';
        },
      );
      const commentRepository = mock<IssueCommentRepository>();
      commentRepository.getCommentsFromIssue.mockImplementation(
        async () => issueComments,
      );
      const project = projectWithAwaitingOwner();
      mockProjectRepository.getByUrl.mockResolvedValue(project);
      const ownerRevert = new OwnerRepliedIssueRevertUseCase(
        mockIssueRepository,
        commentRepository,
      );
      const agentCommentWake = new IssueAgentCommentWakeUseCase({
        issueRepository: mockIssueRepository,
        issueCommentRepository: commentRepository,
      });
      const currentIssues = (): Issue[] => [
        buildMockIssue({
          ...notAllowedIssue(notAllowedIssueUrl, 100),
          status: storedStatus,
        }),
      ];

      for (let cycle = 0; cycle < 2; cycle++) {
        if (cycle === 1) {
          issueComments.push(
            {
              id: 'agent-1',
              author: 'testuser',
              content: 'From: :robot: developer (claude-opus)\n\nagent note',
              createdAt: new Date(Date.now() + 1000),
              updatedAt: new Date(Date.now() + 1000),
            },
            {
              id: 'owner-1',
              author: 'testuser',
              content: 'owner reply',
              createdAt: new Date(Date.now() + 2000),
              updatedAt: new Date(Date.now() + 2000),
            },
          );
        }
        await runPreparation(project, ['testuser']);
        await ownerRevert.run({
          project,
          issues: currentIssues(),
          allowedIssueAuthors: ['testuser'],
        });
        await agentCommentWake.run({
          project,
          issues: currentIssues(),
          allowedIssueAuthors: ['testuser'],
        });
      }

      expect(storedStatus).toBe('Awaiting Owner');
      expect(
        mockIssueRepository.updateStatus.mock.calls.filter(
          ([, , optionId]) => optionId === awaitingWorkspaceOptionId,
        ),
      ).toHaveLength(0);
      expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(1);
      expect(commentRepository.createComment.mock.calls).toHaveLength(0);
    });
  });

  it('should post an English authorNotAllowed comment and never update status', async () => {
    const projectWithTodoByHuman: Project = {
      ...createMockProject(),
      status: {
        ...createMockProject().status,
        statuses: [
          ...createMockProject().status.statuses,
          {
            id: 'todo-by-human-id',
            name: 'Todo by human',
            color: 'PINK',
            description: '',
          },
        ],
      },
    };
    const authorNotAllowedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Disallowed Author Issue',
      status: 'Awaiting Workspace',
      number: 100,
      author: 'not-allowed-user',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(projectWithTodoByHuman);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([authorNotAllowedIssue]),
    );
    mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(1);
    const [postedUrl, postedBody] =
      mockIssueRepository.createCommentByUrl.mock.calls[0];
    expect(postedUrl).toBe('https://github.com/user/repo/issues/100');
    expect(postedBody).toBe(
      "This issue's author (not-allowed-user) is not on the approved author list for automatic processing. Owner review is required before this issue can proceed.",
    );
    expect(postedBody).not.toContain('allowedIssueAuthors');
    expect(postedBody).not.toMatch(/[぀-ヿ一-鿿]/);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should not post a duplicate authorNotAllowed comment even when the existing comment is many years old', async () => {
    const projectWithTodoByHuman: Project = {
      ...createMockProject(),
      status: {
        ...createMockProject().status,
        statuses: [
          ...createMockProject().status.statuses,
          {
            id: 'todo-by-human-id',
            name: 'Todo by human',
            color: 'PINK',
            description: '',
          },
        ],
      },
    };
    const authorNotAllowedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Disallowed Author Issue',
      status: 'Awaiting Workspace',
      number: 100,
      author: 'not-allowed-user',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(projectWithTodoByHuman);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([authorNotAllowedIssue]),
    );
    mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
      {
        id: 4,
        author: 'bot',
        body: "This issue's author (not-allowed-user) is not on the approved author list for automatic processing. Owner review is required before this issue can proceed.",
        createdAt: new Date('2015-01-01T00:00:00Z'),
      },
    ]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should still post the authorNotAllowed comment when no Todo by human status option exists on the project', async () => {
    const authorNotAllowedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Disallowed Author Issue',
      status: 'Awaiting Workspace',
      number: 100,
      author: 'not-allowed-user',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([authorNotAllowedIssue]),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(1);
    const [postedUrl, postedBody] =
      mockIssueRepository.createCommentByUrl.mock.calls[0];
    expect(postedUrl).toBe('https://github.com/user/repo/issues/100');
    expect(postedBody).toBe(
      "This issue's author (not-allowed-user) is not on the approved author list for automatic processing. Owner review is required before this issue can proceed.",
    );
    expect(postedBody).not.toContain('allowedIssueAuthors');
    expect(postedBody).not.toMatch(/[぀-ヿ一-鿿]/);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should skip authorNotAllowed pre-loop when allowedIssueAuthors is null even if Todo by human status exists', async () => {
    const projectWithTodoByHuman: Project = {
      ...createMockProject(),
      status: {
        ...createMockProject().status,
        statuses: [
          ...createMockProject().status.statuses,
          {
            id: 'todo-by-human-id',
            name: 'Todo by human',
            color: 'PINK',
            description: '',
          },
        ],
      },
    };
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      status: 'Awaiting Workspace',
      number: 100,
      author: 'some-user',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(projectWithTodoByHuman);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: null,
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should post an English authorNotAllowed comment and never update status when the preparation queue is at capacity', async () => {
    const projectWithTodoByHuman: Project = {
      ...createMockProject(),
      status: {
        ...createMockProject().status,
        statuses: [
          ...createMockProject().status.statuses,
          {
            id: 'todo-by-human-id',
            name: 'Todo by human',
            color: 'PINK',
            description: '',
          },
        ],
      },
    };
    const preparationIssues = Array.from({ length: 6 }, (_, idx) =>
      createMockIssue({
        url: `https://github.com/user/repo/issues/${200 + idx}`,
        number: 200 + idx,
        status: 'Preparation',
        author: 'testuser',
      }),
    );
    const authorNotAllowedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Disallowed Author Issue',
      status: 'Awaiting Workspace',
      number: 100,
      author: 'not-allowed-user',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(projectWithTodoByHuman);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...preparationIssues, authorNotAllowedIssue]),
    );
    mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.createCommentByUrl.mock.calls).toHaveLength(1);
    const [postedUrl, postedBody] =
      mockIssueRepository.createCommentByUrl.mock.calls[0];
    expect(postedUrl).toBe('https://github.com/user/repo/issues/100');
    expect(postedBody).toBe(
      "This issue's author (not-allowed-user) is not on the approved author list for automatic processing. Owner review is required before this issue can proceed.",
    );
    expect(postedBody).not.toContain('allowedIssueAuthors');
    expect(postedBody).not.toMatch(/[぀-ヿ一-鿿]/);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  it('should retry once and succeed when createCommentByUrl first fails with a transient 502 error, backing off via the injected sleep before retrying, when posting the authorNotAllowed comment', async () => {
    const authorNotAllowedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Disallowed Author Issue',
      status: 'Awaiting Workspace',
      number: 100,
      author: 'not-allowed-user',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([authorNotAllowedIssue]),
    );
    mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    const transientError = Object.assign(
      new Error(
        'Failed to create comment via GitHub REST API: 502 Bad Gateway',
      ),
      { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
    );
    mockIssueRepository.createCommentByUrl
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce({
        id: 5,
        author: '',
        body: 'author not allowed',
        createdAt: new Date(0),
      });
    const mockSleep = jest
      .fn<Promise<void>, [number]>()
      .mockResolvedValue(undefined);
    const retryingUseCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      mockTakeOwnershipSpawnRepository,
      mockGitHubGraphqlRateLimitRepository,
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
      mockSleep,
    );

    await retryingUseCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
    });

    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
    expect(mockSleep).toHaveBeenCalledTimes(1);
  });

  it('should not re-post when createCommentByUrl first fails with a transient 502 error and a duplicate comment is found on re-check, when posting the authorNotAllowed comment', async () => {
    const authorNotAllowedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/100',
      title: 'Disallowed Author Issue',
      status: 'Awaiting Workspace',
      number: 100,
      author: 'not-allowed-user',
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([authorNotAllowedIssue]),
    );
    const transientError = Object.assign(
      new Error(
        'Failed to create comment via GitHub REST API: 502 Bad Gateway',
      ),
      { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
    );
    mockIssueRepository.createCommentByUrl.mockRejectedValueOnce(
      transientError,
    );
    mockIssueRepository.getIssueOrPullRequestComments
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 6,
          author: 'bot',
          body: "This issue's author (not-allowed-user) is not on the approved author list for automatic processing. Owner review is required before this issue can proceed.",
          createdAt: new Date(),
        },
      ]);
    const mockSleep = jest
      .fn<Promise<void>, [number]>()
      .mockResolvedValue(undefined);
    const retryingUseCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      mockTakeOwnershipSpawnRepository,
      mockGitHubGraphqlRateLimitRepository,
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
      mockSleep,
    );

    await retryingUseCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: null,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
    });

    expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(mockSleep).toHaveBeenCalledTimes(1);
  });

  it('selects an issue whose body starts with the agent report prefix as a spawn candidate', () => {
    const agentBody =
      'From: :robot: some-agent (claude-sonnet-4-5)\nSome content.';
    const issue = createMockIssue({
      body: agentBody,
      assignees: ['manager-user'],
      author: 'testuser',
    });
    const result = useCase.spawnCandidateExclusionReasonOf(
      issue,
      ['testuser'],
      'manager-user',
      new Date(),
    );
    expect(result).toBeNull();
  });

  describe('minimum issue age guard (recentlyCreated exclusion reason)', () => {
    const now = new Date('2026-01-15T10:00:00Z');
    const startOfTomorrow = new Date('2026-01-16T00:00:00Z');
    const futureNextActionHour = now.getUTCHours() + 1;

    type ReactivationTriggerCase =
      'none pending' | 'pending (future date)' | 'pending (hour not reached)';

    const reactivationFieldsFor = (
      reactivationTrigger: ReactivationTriggerCase,
    ): { nextActionDate: Date | null; nextActionHour: number | null } => {
      if (reactivationTrigger === 'pending (future date)') {
        return { nextActionDate: startOfTomorrow, nextActionHour: null };
      }
      if (reactivationTrigger === 'pending (hour not reached)') {
        return { nextActionDate: null, nextActionHour: futureNextActionHour };
      }
      return { nextActionDate: null, nextActionHour: null };
    };

    it.each<{
      rowNumber: number;
      ageMs: number;
      body: string;
      dependedIssueUrls: string[];
      reactivationTrigger: ReactivationTriggerCase;
      authorAllowed: boolean;
      assignedToManager: boolean;
      expectedReason: SpawnCandidateExclusionReason | null;
    }>([
      {
        rowNumber: 1,
        ageMs: 30 * 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'recentlyCreated',
      },
      {
        rowNumber: 2,
        ageMs: 4 * 60 * 1000 + 59 * 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'recentlyCreated',
      },
      {
        rowNumber: 3,
        ageMs: DEFAULT_MINIMUM_ISSUE_AGE_MS,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: null,
      },
      {
        rowNumber: 4,
        ageMs: DEFAULT_MINIMUM_ISSUE_AGE_MS + 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: null,
      },
      {
        rowNumber: 5,
        ageMs: 10 * 60 * 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: null,
      },
      {
        rowNumber: 6,
        ageMs: 30 * 1000,
        body: 'Human-created issue',
        dependedIssueUrls: ['https://github.com/user/repo/issues/999'],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'dependedIssueUrls',
      },
      {
        rowNumber: 7,
        ageMs: 10 * 60 * 1000,
        body: 'Human-created issue',
        dependedIssueUrls: ['https://github.com/user/repo/issues/999'],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'dependedIssueUrls',
      },
      {
        rowNumber: 8,
        ageMs: 10 * 60 * 1000,
        body: 'Human-created issue',
        dependedIssueUrls: [],
        reactivationTrigger: 'pending (future date)',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'futureNextActionDate',
      },
      {
        rowNumber: 9,
        ageMs: 10 * 60 * 1000,
        body: 'Human-created issue',
        dependedIssueUrls: [],
        reactivationTrigger: 'pending (hour not reached)',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'nextActionHourNotReached',
      },
      {
        rowNumber: 10,
        ageMs: 10 * 60 * 1000,
        body: 'Human-created issue',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: false,
        assignedToManager: true,
        expectedReason: 'authorNotAllowed',
      },
      {
        rowNumber: 11,
        ageMs: 10 * 60 * 1000,
        body: 'Human-created issue',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: false,
        expectedReason: 'notAssignedToManager',
      },
      {
        rowNumber: 12,
        ageMs: 30 * 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'pending (future date)',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'recentlyCreated',
      },
      {
        rowNumber: 13,
        ageMs: 30 * 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'pending (hour not reached)',
        authorAllowed: true,
        assignedToManager: true,
        expectedReason: 'recentlyCreated',
      },
      {
        rowNumber: 14,
        ageMs: 30 * 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: false,
        assignedToManager: true,
        expectedReason: 'recentlyCreated',
      },
      {
        rowNumber: 15,
        ageMs: 30 * 1000,
        body: 'From: :robot: developer (m)\n',
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: false,
        expectedReason: 'recentlyCreated',
      },
    ])(
      'row $rowNumber: ageMs=$ageMs, dependedIssueUrls.length=$dependedIssueUrls.length, reactivationTrigger=$reactivationTrigger, authorAllowed=$authorAllowed, assignedToManager=$assignedToManager -> $expectedReason',
      ({
        ageMs,
        body,
        dependedIssueUrls,
        reactivationTrigger,
        authorAllowed,
        assignedToManager,
        expectedReason,
      }) => {
        const { nextActionDate, nextActionHour } =
          reactivationFieldsFor(reactivationTrigger);
        const issue = createMockIssue({
          createdAt: new Date(now.getTime() - ageMs),
          dependedIssueUrls,
          nextActionDate,
          nextActionHour,
          author: authorAllowed ? 'testuser' : 'not-allowed-user',
          assignees: assignedToManager ? ['manager-user'] : ['someone-else'],
          body,
        });

        const result = useCase.spawnCandidateExclusionReasonOf(
          issue,
          ['testuser'],
          'manager-user',
          now,
        );

        expect(result).toBe(expectedReason);
      },
    );

    it('logs a recentlyCreated count in the Spawn candidate exclusion summary line for an issue younger than the minimum issue age', async () => {
      const recentlyCreatedIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/201',
        title: 'Recently Created Issue',
        status: 'Awaiting Workspace',
        number: 201,
        body: 'From: :robot: developer (m)\n',
        createdAt: new Date(Date.now() - 30 * 1000),
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([recentlyCreatedIssue]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      const consoleLogSpy = jest
        .spyOn(console, 'log')
        .mockImplementation(() => {});

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      const summaryCalls = consoleLogSpy.mock.calls.filter((call) =>
        String(call[0]).includes('Spawn candidate exclusion summary'),
      );
      expect(summaryCalls).toHaveLength(1);
      expect(summaryCalls[0][0]).toContain('recentlyCreated=1');
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
      consoleLogSpy.mockRestore();
    });

    it.each<{
      body: string;
      labels: string[];
      dependedIssueUrls: string[];
      reactivationTrigger: ReactivationTriggerCase;
      authorAllowed: boolean;
      assignedToManager: boolean;
      ageMs: number;
      expectedReason: SpawnCandidateExclusionReason | null;
    }>([
      {
        body: '',
        labels: [],
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: null,
      },
      {
        body: 'From: :robot: developer (m)\n',
        labels: ['inbound-message'],
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: null,
      },
      {
        body: 'Human-created issue',
        labels: [],
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: null,
      },
      {
        body: 'Text From: :robot: agent',
        labels: [],
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: null,
      },
      {
        body: 'From: :robot: developer (m)\n',
        labels: [],
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: 'recentlyCreated',
      },
      {
        body: '',
        labels: ['inbound-message'],
        dependedIssueUrls: [],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: null,
      },
      {
        body: 'Human-created issue',
        labels: [],
        dependedIssueUrls: ['https://github.com/user/repo/issues/999'],
        reactivationTrigger: 'none pending',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: 'dependedIssueUrls',
      },
      {
        body: 'Human-created issue',
        labels: [],
        dependedIssueUrls: [],
        reactivationTrigger: 'pending (future date)',
        authorAllowed: true,
        assignedToManager: true,
        ageMs: 30 * 1000,
        expectedReason: 'futureNextActionDate',
      },
      {
        body: 'Human-created issue',
        labels: [],
        dependedIssueUrls: [],
        reactivationTrigger: 'pending (hour not reached)',
        authorAllowed: true,
        assignedToManager: false,
        ageMs: DEFAULT_MINIMUM_ISSUE_AGE_MS + 1000,
        expectedReason: 'nextActionHourNotReached',
      },
    ])(
      'body=$body, labels=$labels, ageMs=$ageMs, dependedIssueUrls=$dependedIssueUrls, reactivationTrigger=$reactivationTrigger, authorAllowed=$authorAllowed, assignedToManager=$assignedToManager -> $expectedReason',
      ({
        body,
        labels,
        dependedIssueUrls,
        reactivationTrigger,
        authorAllowed,
        assignedToManager,
        ageMs,
        expectedReason,
      }) => {
        const { nextActionDate, nextActionHour } =
          reactivationFieldsFor(reactivationTrigger);
        const issue = createMockIssue({
          body,
          labels,
          createdAt: new Date(now.getTime() - ageMs),
          dependedIssueUrls,
          nextActionDate,
          nextActionHour,
          author: authorAllowed ? 'testuser' : 'not-allowed-user',
          assignees: assignedToManager ? ['manager-user'] : ['someone-else'],
        });
        expect(
          useCase.spawnCandidateExclusionReasonOf(
            issue,
            ['testuser'],
            'manager-user',
            now,
          ),
        ).toBe(expectedReason);
      },
    );
  });

  it('should never warn about Story-unset Awaiting Workspace issues and should spawn them as Tier B candidates alongside real-story issues', async () => {
    const issueWithStory = createMockIssue({
      url: 'https://github.com/user/repo/issues/31',
      title: 'Issue With Story',
      labels: ['category:impl'],
      status: 'Awaiting Workspace',
      number: 31,
      story: 'Default Story',
    });
    const storyUnsetAwaitingWorkspaceIssueOne = createMockIssue({
      url: 'https://github.com/user/repo/issues/32',
      title: 'Story Unset Issue One',
      status: 'Awaiting Workspace',
      number: 32,
      story: null,
      createdAt: new Date('2020-01-01T00:00:00Z'),
    });
    const storyUnsetAwaitingWorkspaceIssueTwo = createMockIssue({
      url: 'https://github.com/user/repo/issues/33',
      title: 'Story Unset Issue Two',
      status: 'Awaiting Workspace',
      number: 33,
      story: null,
      createdAt: new Date('2020-01-02T00:00:00Z'),
    });
    const storyUnsetOtherStatusIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/34',
      title: 'Story Unset Other Status Issue',
      status: 'Todo',
      number: 34,
      story: null,
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([issueWithStory]),
    );
    mockIssueRepository.getAllOpened.mockResolvedValue([
      issueWithStory,
      storyUnsetAwaitingWorkspaceIssueOne,
      storyUnsetAwaitingWorkspaceIssueTwo,
      storyUnsetOtherStatusIssue,
    ]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {});
    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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
    const storyUnsetWarningCalls = consoleWarnSpy.mock.calls.filter((call) =>
      String(call[0]).includes('Story is unset'),
    );
    expect(storyUnsetWarningCalls).toHaveLength(0);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        'https://github.com/user/repo/issues/32',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i32',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
    expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
      'aw',
      [
        'https://github.com/user/repo/issues/31',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i31',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
    expect(mockLocalCommandRunner.runCommand.mock.calls[2]).toEqual([
      'aw',
      [
        'https://github.com/user/repo/issues/33',
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i33',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
    consoleWarnSpy.mockRestore();
  });

  describe('two-tier no-story spawn candidate ordering', () => {
    it('spawns a no-story Awaiting Workspace item with no dependency, no pending trigger and an empty Agent field using the default agent in the same run', async () => {
      const noStoryIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/50',
        title: 'No Story Issue',
        status: 'Awaiting Workspace',
        number: 50,
        story: null,
        agent: null,
        dependedIssueUrls: [],
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getAllOpened.mockResolvedValue([noStoryIssue]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
        'aw',
        [
          'https://github.com/user/repo/issues/50',
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          'i50',
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
    });

    it('with 3 free slots, spawns the oldest Tier B item followed by the first 2 Tier A items in Story option order when 130 Tier B items and 5 Tier A items are eligible', async () => {
      const tierBIssues: Issue[] = Array.from({ length: 130 }, (_, index) =>
        createMockIssue({
          url: `https://github.com/user/repo/issues/${2000 + index}`,
          number: 2000 + index,
          title: `No Story Issue ${index}`,
          status: 'Awaiting Workspace',
          story: null,
          agent: null,
          dependedIssueUrls: [],
          createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, index)),
        }),
      );
      const tierAIssues: Issue[] = Array.from({ length: 5 }, (_, index) =>
        createMockIssue({
          url: `https://github.com/user/repo/issues/${3000 + index}`,
          number: 3000 + index,
          title: `Real Story Issue ${index}`,
          status: 'Awaiting Workspace',
          story: 'Default Story',
          agent: null,
          dependedIssueUrls: [],
        }),
      );
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap(tierAIssues),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        ...tierAIssues,
        ...tierBIssues,
      ]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: 3,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
        'aw',
        [
          tierBIssues[0].url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${tierBIssues[0].number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
        'aw',
        [
          tierAIssues[0].url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${tierAIssues[0].number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[2]).toEqual([
        'aw',
        [
          tierAIssues[1].url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${tierAIssues[1].number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
    });

    it('with 3 free slots, spawns the 3 oldest Tier B items when 130 Tier B items are eligible and no Tier A item is eligible', async () => {
      const tierBIssues: Issue[] = Array.from({ length: 130 }, (_, index) =>
        createMockIssue({
          url: `https://github.com/user/repo/issues/${4000 + index}`,
          number: 4000 + index,
          title: `No Story Issue ${index}`,
          status: 'Awaiting Workspace',
          story: null,
          agent: null,
          dependedIssueUrls: [],
          createdAt: new Date(Date.UTC(2021, 0, 1, 0, 0, index)),
        }),
      );
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getAllOpened.mockResolvedValue(tierBIssues);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: 3,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
      [0, 1, 2].forEach((slotIndex) => {
        expect(mockLocalCommandRunner.runCommand.mock.calls[slotIndex]).toEqual(
          [
            'aw',
            [
              tierBIssues[slotIndex].url,
              'agent1',
              'claude-opus',
              '--configFilePath',
              '/path/to/config.yml',
              '--branch',
              `i${tierBIssues[slotIndex].number}`,
              '--dispatchStartedAt',
              expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
            ],
          ],
        );
      });
    });

    it('with only 2 free slots, spawns both explicit NO STORY items oldest first and does not reach a real Story A item ranked after NO STORY', async () => {
      const explicitNoStoryIssueOlder = createMockIssue({
        url: 'https://github.com/user/repo/issues/5000',
        number: 5000,
        title: 'Explicit NO STORY Issue Older',
        status: 'Awaiting Workspace',
        story: NO_STORY_STORY_NAME,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, 0)),
      });
      const explicitNoStoryIssueNewer = createMockIssue({
        url: 'https://github.com/user/repo/issues/5001',
        number: 5001,
        title: 'Explicit NO STORY Issue Newer',
        status: 'Awaiting Workspace',
        story: NO_STORY_STORY_NAME,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, 1)),
      });
      const storyAIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5002',
        number: 5002,
        title: 'Real Story A Issue',
        status: 'Awaiting Workspace',
        story: 'Default Story',
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, 2)),
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          explicitNoStoryIssueOlder,
          explicitNoStoryIssueNewer,
          storyAIssue,
        ]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        explicitNoStoryIssueOlder,
        explicitNoStoryIssueNewer,
        storyAIssue,
      ]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: 2,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
        'aw',
        [
          explicitNoStoryIssueOlder.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${explicitNoStoryIssueOlder.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
        'aw',
        [
          explicitNoStoryIssueNewer.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${explicitNoStoryIssueNewer.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
    });

    it('with 3 free slots, spawns both explicit NO STORY items followed by a real Story A item ranked after NO STORY', async () => {
      const explicitNoStoryIssueOlder = createMockIssue({
        url: 'https://github.com/user/repo/issues/5100',
        number: 5100,
        title: 'Explicit NO STORY Issue Older',
        status: 'Awaiting Workspace',
        story: NO_STORY_STORY_NAME,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 2, 0, 0, 0)),
      });
      const explicitNoStoryIssueNewer = createMockIssue({
        url: 'https://github.com/user/repo/issues/5101',
        number: 5101,
        title: 'Explicit NO STORY Issue Newer',
        status: 'Awaiting Workspace',
        story: NO_STORY_STORY_NAME,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 2, 0, 0, 1)),
      });
      const storyAIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5102',
        number: 5102,
        title: 'Real Story A Issue',
        status: 'Awaiting Workspace',
        story: 'Default Story',
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 2, 0, 0, 2)),
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          explicitNoStoryIssueOlder,
          explicitNoStoryIssueNewer,
          storyAIssue,
        ]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        explicitNoStoryIssueOlder,
        explicitNoStoryIssueNewer,
        storyAIssue,
      ]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: 3,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
        'aw',
        [
          explicitNoStoryIssueOlder.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${explicitNoStoryIssueOlder.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
        'aw',
        [
          explicitNoStoryIssueNewer.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${explicitNoStoryIssueNewer.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[2]).toEqual([
        'aw',
        [
          storyAIssue.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${storyAIssue.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
    });

    it('with only 2 free slots, spawns the genuinely storyless item then the explicit NO STORY item ranked before Story A, and does not reach Story A', async () => {
      const storylessIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5200',
        number: 5200,
        title: 'Genuinely Storyless Issue',
        status: 'Awaiting Workspace',
        story: null,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 3, 0, 0, 0)),
      });
      const explicitNoStoryIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5201',
        number: 5201,
        title: 'Explicit NO STORY Issue',
        status: 'Awaiting Workspace',
        story: NO_STORY_STORY_NAME,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 3, 0, 0, 1)),
      });
      const storyAIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5202',
        number: 5202,
        title: 'Real Story A Issue',
        status: 'Awaiting Workspace',
        story: 'Default Story',
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 3, 0, 0, 2)),
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([explicitNoStoryIssue, storyAIssue]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        storylessIssue,
        explicitNoStoryIssue,
        storyAIssue,
      ]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: 2,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(2);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
        'aw',
        [
          storylessIssue.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${storylessIssue.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
        'aw',
        [
          explicitNoStoryIssue.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${explicitNoStoryIssue.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
    });

    it('with 3 free slots, spawns the genuinely storyless item, then the explicit NO STORY item, then Story A', async () => {
      const storylessIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5300',
        number: 5300,
        title: 'Genuinely Storyless Issue',
        status: 'Awaiting Workspace',
        story: null,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 4, 0, 0, 0)),
      });
      const explicitNoStoryIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5301',
        number: 5301,
        title: 'Explicit NO STORY Issue',
        status: 'Awaiting Workspace',
        story: NO_STORY_STORY_NAME,
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 4, 0, 0, 1)),
      });
      const storyAIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/5302',
        number: 5302,
        title: 'Real Story A Issue',
        status: 'Awaiting Workspace',
        story: 'Default Story',
        agent: null,
        dependedIssueUrls: [],
        createdAt: new Date(Date.UTC(2020, 0, 4, 0, 0, 2)),
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([explicitNoStoryIssue, storyAIssue]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        storylessIssue,
        explicitNoStoryIssue,
        storyAIssue,
      ]);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: 3,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(3);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
        'aw',
        [
          storylessIssue.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${storylessIssue.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[1]).toEqual([
        'aw',
        [
          explicitNoStoryIssue.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${explicitNoStoryIssue.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
      expect(mockLocalCommandRunner.runCommand.mock.calls[2]).toEqual([
        'aw',
        [
          storyAIssue.url,
          'agent1',
          'claude-opus',
          '--configFilePath',
          '/path/to/config.yml',
          '--branch',
          `i${storyAIssue.number}`,
          '--dispatchStartedAt',
          expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
        ],
      ]);
    });
  });

  describe('token in-flight count refresh', () => {
    it('refreshes the token in-flight counts once before abandoning a run so a freed slot is used', async () => {
      const awaitingIssue = createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([awaitingIssue]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-a',
          token: 'token-a',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.1,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts
        .mockResolvedValueOnce({ 'token-a': 6 })
        .mockResolvedValueOnce({ 'token-a': 0 });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(
        mockClaudeTokenUsageRepository.getTokenInFlightCounts.mock.calls,
      ).toHaveLength(2);
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    });

    it('abandons the run when the refreshed in-flight counts still leave no token slot', async () => {
      const awaitingIssue = createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([awaitingIssue]),
      );
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-a',
          token: 'token-a',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.1,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
        'token-a': 6,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    });
  });

  describe('token in-flight count refresh call-count regression pin', () => {
    it('calls getTokenInFlightCounts exactly once when the first read already has room for the selected token', async () => {
      const awaitingIssue = createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([awaitingIssue]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-a',
          token: 'token-a',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.1,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
        'token-a': 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(
        mockClaudeTokenUsageRepository.getTokenInFlightCounts.mock.calls,
      ).toHaveLength(1);
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    });

    it('calls getTokenInFlightCounts exactly twice, and never a third time, when the refreshed read still leaves no token with room', async () => {
      const awaitingIssue = createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([awaitingIssue]),
      );
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-a',
          token: 'token-a',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.1,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
        'token-a': 6,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(
        mockClaudeTokenUsageRepository.getTokenInFlightCounts.mock.calls,
      ).toHaveLength(2);
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    });

    it('reverts the issue to Awaiting Workspace status via the existing fallback when every token has reached its concurrent worker limit even after the refresh', async () => {
      const awaitingIssue = createMockIssue({
        url: 'url1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        number: 1,
        itemId: 'item-1',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([awaitingIssue]),
      );
      mockClaudeTokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([
        {
          name: 'token-a',
          token: 'token-a',
          fiveHourUtilization: 0.1,
          sevenDayUtilization: 0.1,
          blocked: false,
          rejected: false,
          fiveHourRejected: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
        },
      ]);
      mockClaudeTokenUsageRepository.getTokenInFlightCounts.mockResolvedValue({
        'token-a': 6,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
      expect(mockIssueRepository.updateStatus.mock.calls[1][1]).toMatchObject({
        url: 'url1',
      });
      expect(mockIssueRepository.updateStatus.mock.calls[1][2]).toBe('1');
    });
  });

  it('only prefetches branch sources for candidates within the free preparation slots', async () => {
    // 5 candidates, 2 free preparation slots (maximumPreparingIssuesCount=2, currentPreparation=0).
    const candidates = Array.from({ length: 5 }, (_, i) =>
      createMockIssue({
        number: i + 1,
        url: `https://github.com/user/repo/issues/${i + 1}`,
        itemId: `item-${i + 1}`,
        title: `Candidate ${i + 1}`,
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: ['manager-user'],
      }),
    );
    const prIssuesEnablingBoardCacheGuard = Array.from({ length: 5 }, (_, i) =>
      createMockIssue({
        number: i + 1000,
        url: `https://github.com/user/repo/pull/${i + 1000}`,
        itemId: `pr-item-${i}`,
        isPr: true,
        isClosed: false,
        closingIssueReferenceUrls: [
          `https://github.com/user/repo/issues/${i + 1}`,
        ],
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([
        ...candidates,
        ...prIssuesEnablingBoardCacheGuard,
      ]),
    );
    mockIssueRepository.getAllOpened.mockResolvedValue([]);
    mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 2,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.findRelatedOpenPRs).toHaveBeenCalledTimes(2);
  });

  it('fetches no branch sources when free preparation slots is zero or negative', async () => {
    // 5 candidates, 2 existing Preparation issues filling the configured maximum of 2.
    const preparingIssues = Array.from({ length: 2 }, (_, i) =>
      createMockIssue({
        number: i + 100,
        url: `https://github.com/user/repo/issues/${i + 100}`,
        itemId: `prep-item-${i}`,
        status: 'Preparation',
        author: 'testuser',
        assignees: ['manager-user'],
      }),
    );
    const candidates = Array.from({ length: 5 }, (_, i) =>
      createMockIssue({
        number: i + 1,
        url: `https://github.com/user/repo/issues/${i + 1}`,
        itemId: `item-${i + 1}`,
        title: `Candidate ${i + 1}`,
        status: 'Awaiting Workspace',
        author: 'testuser',
        assignees: ['manager-user'],
      }),
    );
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([...preparingIssues, ...candidates]),
    );
    mockIssueRepository.getAllOpened.mockResolvedValue([]);

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 2,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockIssueRepository.findRelatedOpenPRs).not.toHaveBeenCalled();
  });

  it('mutates the original issue object status rather than a shallow copy so the in-memory cache reflects the new status', async () => {
    const originalIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      number: 1,
      status: 'Awaiting Workspace',
      story: 'Default Story',
      author: 'testuser',
      assignees: ['manager-user'],
    });
    const storyObjectMap: import('../entities/StoryObjectMap').StoryObjectMap =
      new Map();
    storyObjectMap.set('Default Story', {
      story: {
        id: 'story-1',
        name: 'Default Story',
        color: 'BLUE',
        description: '',
      },
      storyIssue: null,
      issues: [originalIssue],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
    mockIssueRepository.getAllOpened.mockResolvedValue([]);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(originalIssue.status).toBe('Preparation');
  });

  it('spawns normally when re-fetched issue is still Awaiting Workspace with no dependencies', async () => {
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockIssueRepository.get.mockResolvedValue(
      createMockIssue({ status: 'Awaiting Workspace', dependedIssueUrls: [] }),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
  });

  it.each([
    {
      label:
        'does not spawn when re-fetched issue has non-empty dependedIssueUrls',
      refetchedIssue: createMockIssue({
        status: 'Awaiting Workspace',
        dependedIssueUrls: ['https://github.com/user/repo/issues/99'],
      }),
    },
    {
      label:
        'does not spawn when re-fetched issue status is no longer Awaiting Workspace',
      refetchedIssue: createMockIssue({
        status: 'Preparation',
        dependedIssueUrls: [],
      }),
    },
    {
      label: 'does not spawn when the live item read returns null',
      refetchedIssue: null,
    },
  ])(
    '$label',
    async ({
      refetchedIssue,
    }: {
      refetchedIssue: import('../entities/Issue').Issue | null;
    }) => {
      const awaitingIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Awaiting Workspace',
        dependedIssueUrls: [],
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([awaitingIssue]),
      );
      mockIssueRepository.get.mockResolvedValue(refetchedIssue);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    },
  );

  it('does not spawn and self-heals the project cache when the re-fetched issue is already closed', async () => {
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
      isClosed: false,
    });
    const refetchedClosedIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
      isClosed: true,
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockIssueRepository.get.mockResolvedValue(refetchedClosedIssue);
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(0);
    expect(
      mockIssueRepository.removeIssueFromProjectCache.mock.calls,
    ).toContainEqual([
      mockProject.id,
      expect.objectContaining({
        url: awaitingIssue.url,
        itemId: awaitingIssue.itemId,
        isClosed: false,
      }),
    ]);
    expect(
      mockIssueRepository.appendIssueToProjectCache.mock.calls,
    ).toContainEqual([
      mockProject.id,
      expect.objectContaining({
        url: refetchedClosedIssue.url,
        itemId: refetchedClosedIssue.itemId,
        isClosed: true,
      }),
    ]);
  });

  it('spawns the next-ranked eligible candidate in the same run when the top-ranked candidate has no prefetched branch source and fails the live re-fetch eligibility check', async () => {
    const topCandidate = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      number: 1,
      itemId: 'item-1',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });
    const nextCandidate = createMockIssue({
      url: 'https://github.com/user/repo/issues/2',
      number: 2,
      itemId: 'item-2',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([topCandidate, nextCandidate]),
    );
    mockIssueRepository.get.mockImplementation(async (url: string) => {
      if (url === topCandidate.url) {
        return createMockIssue({
          url: topCandidate.url,
          status: 'Failed Preparation',
          dependedIssueUrls: [],
        });
      }
      return createMockIssue({
        url: nextCandidate.url,
        status: 'Awaiting Workspace',
        dependedIssueUrls: [],
      });
    });
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 1,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0]).toEqual([
      'aw',
      [
        nextCandidate.url,
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        'i2',
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ]);
    expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
    expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
      url: nextCandidate.url,
    });
    expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
  });

  it('does not leave the one free preparation slot unused when the top-ranked candidate becomes ineligible before spawning, even with further eligible candidates ranked below the second one', async () => {
    const topCandidate = createMockIssue({
      url: 'https://github.com/user/repo/issues/10',
      number: 10,
      itemId: 'item-10',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });
    const secondCandidate = createMockIssue({
      url: 'https://github.com/user/repo/issues/11',
      number: 11,
      itemId: 'item-11',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });
    const thirdCandidate = createMockIssue({
      url: 'https://github.com/user/repo/issues/12',
      number: 12,
      itemId: 'item-12',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([topCandidate, secondCandidate, thirdCandidate]),
    );
    mockIssueRepository.get.mockImplementation(async (url: string) => {
      if (url === topCandidate.url) {
        return createMockIssue({
          url: topCandidate.url,
          status: 'Failed Preparation',
          dependedIssueUrls: [],
        });
      }
      return createMockIssue({
        url,
        status: 'Awaiting Workspace',
        dependedIssueUrls: [],
      });
    });
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 1,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 6,
    });

    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][0]).toBe(
      secondCandidate.url,
    );
  });

  it('does not move to Preparation or spawn when the live item left Awaiting Workspace after the item snapshot was taken, even though the on-disk cache still shows Awaiting Workspace', async () => {
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      dependedIssueUrls: [],
    });
    mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
    mockIssueRepository.getStoryObjectMap.mockResolvedValue(
      createMockStoryObjectMap([awaitingIssue]),
    );
    mockIssueRepository.getIssueByUrl.mockResolvedValue(
      createMockIssue({ status: 'Awaiting Workspace', dependedIssueUrls: [] }),
    );
    mockIssueRepository.get.mockResolvedValue(
      createMockIssue({ status: 'In Tmux by human', dependedIssueUrls: [] }),
    );
    mockLocalCommandRunner.runCommand.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(mockIssueRepository.get.mock.calls).toEqual([
      ['https://github.com/user/repo/issues/1', mockProject],
      ['https://github.com/user/repo/issues/1', mockProject],
    ]);
    expect(mockIssueRepository.updateStatus.mock.calls).toEqual([]);
    expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
  });

  describe('StaleProjectItemError handling in updateStatus calls', () => {
    it('does not spawn a worker for an issue whose Preparation status write hits a StaleProjectItemError, but still spawns a later candidate', async () => {
      const staleIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        number: 1,
        title: 'Stale Issue',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      const laterIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/2',
        number: 2,
        title: 'Later Issue',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([staleIssue, laterIssue]),
      );
      mockIssueRepository.updateStatus.mockImplementation(
        async (_project, issue, statusId) => {
          if (issue.url === staleIssue.url && statusId === '2') {
            throw new StaleProjectItemError('PVTI_stale_preparation');
          }
          return undefined;
        },
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
      expect(mockLocalCommandRunner.runCommand.mock.calls[0][1][0]).toBe(
        laterIssue.url,
      );
    });

    it('resolves run() when the revert-to-Awaiting-Workspace status write hits a StaleProjectItemError after the aw command exits non-zero', async () => {
      const awaitingIssues: Issue[] = [
        createMockIssue({
          url: 'url1',
          title: 'Issue 1',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
        }),
      ];
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap(awaitingIssues),
      );
      mockIssueRepository.updateStatus
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new StaleProjectItemError('PVTI_lADODxwUyc4BU85azg8zlIU'),
        );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: 'The URL includes test-repository. Exiting.',
        stderr: '',
        exitCode: 1,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
      expect(mockIssueRepository.updateStatus.mock.calls[1][2]).toBe('1');
    });

    it('rejects run() when updateStatus fails with an ordinary error unrelated to a stale project item', async () => {
      const awaitingIssues: Issue[] = [
        createMockIssue({
          url: 'url1',
          title: 'Issue 1',
          labels: ['category:impl'],
          status: 'Awaiting Workspace',
        }),
      ];
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap(awaitingIssues),
      );
      mockIssueRepository.updateStatus.mockRejectedValue(
        new Error('GitHub API rate limit exceeded'),
      );

      await expect(
        useCase.run({
          projectUrl: 'https://github.com/user/repo',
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
        }),
      ).rejects.toThrow('GitHub API rate limit exceeded');
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    });
  });

  describe('resolved project item ID use in updateStatus calls', () => {
    it('writes the live issue with the resolved project item ID, not the snapshot issue with the placeholder project item ID, when the Preparation status write staleness check reports current', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        itemId: 'placeholder-item-id',
      });
      const liveIssue: Issue = { ...issue, itemId: 'resolved-item-id' };
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );
      mockIssueRepository.get.mockResolvedValue(liveIssue);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(1);
      expect(mockIssueRepository.updateStatus.mock.calls[0][0]).toBe(
        mockProject,
      );
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: issue.url,
        itemId: 'resolved-item-id',
      });
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
    });

    it('writes the live issue with the resolved project item ID on the revert-to-Awaiting-Workspace call too, when the Preparation write succeeded using the live item ID and the aw command then exits non-zero', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        title: 'Issue 1',
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
        itemId: 'placeholder-item-id',
      });
      const liveIssue: Issue = { ...issue, itemId: 'resolved-item-id' };
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );
      mockIssueRepository.get.mockResolvedValue(liveIssue);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: 'The URL includes test-repository. Exiting.',
        stderr: '',
        exitCode: 1,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(mockIssueRepository.updateStatus.mock.calls).toHaveLength(2);
      expect(mockIssueRepository.updateStatus.mock.calls[0][1]).toMatchObject({
        url: issue.url,
        itemId: 'resolved-item-id',
      });
      expect(mockIssueRepository.updateStatus.mock.calls[0][2]).toBe('2');
      expect(mockIssueRepository.updateStatus.mock.calls[1][1]).toMatchObject({
        url: issue.url,
        itemId: 'resolved-item-id',
      });
      expect(mockIssueRepository.updateStatus.mock.calls[1][2]).toBe('1');
    });

    it('moves an issue to Preparation and back to Awaiting Workspace without a comment when aw exits with CPU-gate refusal code 75', async () => {
      const issue = createMockIssue({
        url: 'https://github.com/user/repo/issues/75',
        number: 75,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([issue]),
      );
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 75,
      });

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(
        mockIssueRepository.updateStatus.mock.calls.map((call) => call[2]),
      ).toEqual(['2', '1']);
      const failedPreparationStatusId = mockProject.status.statuses.find(
        (status) => status.name === 'Failed Preparation',
      )?.id;
      expect(
        mockIssueRepository.updateStatus.mock.calls.every(
          (call) => call[2] !== failedPreparationStatusId,
        ),
      ).toBe(true);
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('does not write Preparation, a comment, or a launch-slot reservation after CPU-gate refusal, and probes the same dispatch target only once', async () => {
      const firstIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/201',
        number: 201,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      const secondIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/202',
        number: 202,
        labels: ['category:impl'],
        status: 'Awaiting Workspace',
      });
      const getDispatchHostLoads = jest
        .fn()
        .mockResolvedValue([{ hostName: 'delegated', load1: 13, cpuCount: 4 }]);
      const dispatchHostLoadRepository: DispatchHostLoadRepository = {
        getDispatchHostLoads,
      };
      useCase = new StartPreparationUseCase(
        mockProjectRepository,
        mockIssueRepository,
        mockLocalCommandRunner,
        mockClaudeTokenUsageRepository,
        mockTakeOwnershipSpawnRepository,
        mockGitHubGraphqlRateLimitRepository,
        new InMemoryIssueLatestSessionBranchRepository(new Map()),
        undefined,
        undefined,
        undefined,
        undefined,
        dispatchHostLoadRepository,
      );
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([firstIssue, secondIssue]),
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(getDispatchHostLoads).toHaveBeenCalledTimes(1);
      expect(getDispatchHostLoads).toHaveBeenCalledWith({ localOnly: false });
      expect(mockIssueRepository.updateStatus).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(
        mockClaudeTokenUsageRepository.reserveTokenLaunchSlot.mock.calls,
      ).toHaveLength(0);
      expect(mockLocalCommandRunner.runCommand.mock.calls).toHaveLength(0);
    });
  });

  describe('spawn candidate whose live re-fetch shows it is no longer on the project board', () => {
    const buildAwaitingWorkspaceIssue = (
      issueNumber: number,
      story: Issue['story'],
      createdAt: Date,
    ): Issue =>
      createMockIssue({
        url: `https://github.com/user/repo/issues/${issueNumber}`,
        number: issueNumber,
        itemId: `item-${issueNumber}`,
        title: `Awaiting Workspace Issue ${issueNumber}`,
        status: 'Awaiting Workspace',
        story,
        agent: null,
        dependedIssueUrls: [],
        createdAt,
      });

    const expectedAwCommandFor = (issue: Issue): [string, unknown[]] => [
      'aw',
      [
        issue.url,
        'agent1',
        'claude-opus',
        '--configFilePath',
        '/path/to/config.yml',
        '--branch',
        `i${issue.number}`,
        '--dispatchStartedAt',
        expect.stringMatching(DISPATCH_STARTED_AT_PATTERN),
      ],
    ];

    const mockLiveRefetchReturningNullForIssueUrls = (
      offProjectBoardIssueUrls: string[],
    ): void => {
      mockIssueRepository.get.mockImplementation(async (url: string) =>
        offProjectBoardIssueUrls.includes(url)
          ? null
          : createMockIssue({
              url,
              status: 'Awaiting Workspace',
              dependedIssueUrls: [],
            }),
      );
    };

    const runWithFreePreparationSlotCount = async (
      freePreparationSlotCount: number,
    ): Promise<void> => {
      mockProjectRepository.getByUrl.mockResolvedValue(mockProject);
      mockLocalCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus',
        defaultLlmAgentName: null,
        configFilePath: '/path/to/config.yml',
        maximumPreparingIssuesCount: freePreparationSlotCount,
        allowedIssueAuthors: ['testuser'],
        manager: 'manager-user',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        normalConcurrentLimit: 6,
      });
    };

    const spawnedIssueUrls = (): string[] =>
      mockLocalCommandRunner.runCommand.mock.calls.map((call) => call[1][0]);

    const statusWrittenIssueUrls = (): string[] =>
      mockIssueRepository.updateStatus.mock.calls.map((call) => call[1].url);

    it('removes the oldest unstoried Awaiting Workspace issue from the project cache and neither spawns it nor writes its status when its live re-fetch returns null', async () => {
      const oldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9101,
        null,
        new Date(Date.UTC(2020, 0, 1)),
      );
      const nextOldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9102,
        null,
        new Date(Date.UTC(2020, 0, 2)),
      );
      const storiedIssue = buildAwaitingWorkspaceIssue(
        9103,
        'Default Story',
        new Date(Date.UTC(2019, 0, 1)),
      );
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([storiedIssue]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        storiedIssue,
        oldestUnstoriedIssue,
        nextOldestUnstoriedIssue,
      ]);
      mockLiveRefetchReturningNullForIssueUrls([oldestUnstoriedIssue.url]);

      await runWithFreePreparationSlotCount(1);

      expect(
        mockIssueRepository.removeIssueFromProjectCache.mock.calls,
      ).toEqual([
        [
          mockProject.id,
          expect.objectContaining({
            url: oldestUnstoriedIssue.url,
            itemId: oldestUnstoriedIssue.itemId,
          }),
        ],
      ]);
      expect(spawnedIssueUrls()).not.toContain(oldestUnstoriedIssue.url);
      expect(statusWrittenIssueUrls()).not.toContain(oldestUnstoriedIssue.url);
    });

    it('gives the single free preparation slot to the next-oldest unstoried issue instead of a storied issue when the oldest unstoried issue re-fetches as off the project board', async () => {
      const oldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9201,
        null,
        new Date(Date.UTC(2020, 0, 1)),
      );
      const nextOldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9202,
        null,
        new Date(Date.UTC(2020, 0, 2)),
      );
      const storiedIssue = buildAwaitingWorkspaceIssue(
        9203,
        'Default Story',
        new Date(Date.UTC(2019, 0, 1)),
      );
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([storiedIssue]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        storiedIssue,
        oldestUnstoriedIssue,
        nextOldestUnstoriedIssue,
      ]);
      mockLiveRefetchReturningNullForIssueUrls([oldestUnstoriedIssue.url]);

      await runWithFreePreparationSlotCount(1);

      expect(mockLocalCommandRunner.runCommand.mock.calls).toEqual([
        expectedAwCommandFor(nextOldestUnstoriedIssue),
      ]);
    });

    it('with two free preparation slots, spawns the next-oldest unstoried issue and then the first storied issue when the oldest unstoried issue re-fetches as off the project board', async () => {
      const oldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9301,
        null,
        new Date(Date.UTC(2020, 0, 1)),
      );
      const nextOldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9302,
        null,
        new Date(Date.UTC(2020, 0, 2)),
      );
      const newestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9303,
        null,
        new Date(Date.UTC(2020, 0, 3)),
      );
      const firstStoriedIssue = buildAwaitingWorkspaceIssue(
        9304,
        'Default Story',
        new Date(Date.UTC(2019, 0, 1)),
      );
      const secondStoriedIssue = buildAwaitingWorkspaceIssue(
        9305,
        'Default Story',
        new Date(Date.UTC(2019, 0, 2)),
      );
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([firstStoriedIssue, secondStoriedIssue]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        firstStoriedIssue,
        secondStoriedIssue,
        newestUnstoriedIssue,
        oldestUnstoriedIssue,
        nextOldestUnstoriedIssue,
      ]);
      mockLiveRefetchReturningNullForIssueUrls([oldestUnstoriedIssue.url]);

      await runWithFreePreparationSlotCount(2);

      expect(mockLocalCommandRunner.runCommand.mock.calls).toEqual([
        expectedAwCommandFor(nextOldestUnstoriedIssue),
        expectedAwCommandFor(firstStoriedIssue),
      ]);
    });

    it('removes a storied candidate from the project cache, skips it and spawns the next candidate when its live re-fetch returns null', async () => {
      const offProjectBoardStoriedIssue = buildAwaitingWorkspaceIssue(
        9401,
        'Default Story',
        new Date(Date.UTC(2019, 0, 1)),
      );
      const nextStoriedIssue = buildAwaitingWorkspaceIssue(
        9402,
        'Default Story',
        new Date(Date.UTC(2019, 0, 2)),
      );
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([
          offProjectBoardStoriedIssue,
          nextStoriedIssue,
        ]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        offProjectBoardStoriedIssue,
        nextStoriedIssue,
      ]);
      mockLiveRefetchReturningNullForIssueUrls([
        offProjectBoardStoriedIssue.url,
      ]);

      await runWithFreePreparationSlotCount(1);

      expect(
        mockIssueRepository.removeIssueFromProjectCache.mock.calls,
      ).toEqual([
        [
          mockProject.id,
          expect.objectContaining({
            url: offProjectBoardStoriedIssue.url,
            itemId: offProjectBoardStoriedIssue.itemId,
          }),
        ],
      ]);
      expect(statusWrittenIssueUrls()).not.toContain(
        offProjectBoardStoriedIssue.url,
      );
      expect(mockLocalCommandRunner.runCommand.mock.calls).toEqual([
        expectedAwCommandFor(nextStoriedIssue),
      ]);
    });

    it('does not remove any candidate from the project cache when every live re-fetch returns an issue', async () => {
      const oldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9501,
        null,
        new Date(Date.UTC(2020, 0, 1)),
      );
      const nextOldestUnstoriedIssue = buildAwaitingWorkspaceIssue(
        9502,
        null,
        new Date(Date.UTC(2020, 0, 2)),
      );
      const storiedIssue = buildAwaitingWorkspaceIssue(
        9503,
        'Default Story',
        new Date(Date.UTC(2019, 0, 1)),
      );
      mockIssueRepository.getStoryObjectMap.mockResolvedValue(
        createMockStoryObjectMap([storiedIssue]),
      );
      mockIssueRepository.getAllOpened.mockResolvedValue([
        storiedIssue,
        oldestUnstoriedIssue,
        nextOldestUnstoriedIssue,
      ]);
      mockLiveRefetchReturningNullForIssueUrls([]);

      await runWithFreePreparationSlotCount(2);

      expect(mockLocalCommandRunner.runCommand.mock.calls).toEqual([
        expectedAwCommandFor(oldestUnstoriedIssue),
        expectedAwCommandFor(storiedIssue),
      ]);
      expect(
        mockIssueRepository.removeIssueFromProjectCache,
      ).not.toHaveBeenCalled();
    });
  });
});

describe('StartPreparationUseCase.buildRotationOrder', () => {
  const mockProjectRepositoryForRotation: Mocked<
    Pick<ProjectRepository, 'getByUrl' | 'createField' | 'updateAgentList'>
  > = {
    getByUrl: jest.fn(),
    createField: jest.fn(),
    updateAgentList: jest.fn(),
  };
  const mockIssueRepositoryForRotation: MockProxy<IssueRepository> =
    mock<IssueRepository>();
  mockIssueRepositoryForRotation.getIssueOrPullRequestComments.mockResolvedValue(
    [],
  );
  mockIssueRepositoryForRotation.get.mockResolvedValue(null);
  const mockLocalCommandRunnerForRotation: Mocked<LocalCommandRunner> = {
    runCommand: jest.fn(),
    spawnInteractive: jest.fn(),
  };
  const mockClaudeTokenUsageRepositoryForRotation: Mocked<ClaudeTokenUsageRepository> =
    {
      ensureObservable: jest.fn(),
      getAvailableTokenUsages: jest.fn(),
      getTokenInFlightCounts: jest.fn(),
      proxyBaseUrl: jest.fn(),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };

  const useCase = new StartPreparationUseCase(
    mockProjectRepositoryForRotation,
    mockIssueRepositoryForRotation,
    mockLocalCommandRunnerForRotation,
    mockClaudeTokenUsageRepositoryForRotation,
    {
      listSpawns: jest.fn().mockReturnValue([]),
      listRunningIssueUrls: jest.fn().mockReturnValue([]),
    },
    { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
    new InMemoryIssueLatestSessionBranchRepository(new Map()),
  );

  it('lists selected tokens first in ascending 7-day reset deadline order then excluded tokens', () => {
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const tokenUsages: ClaudeTokenUsage[] = [
      {
        name: 'far-7d-reset',
        token: 'sk-ant-far',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0.8,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
      {
        name: 'soon-7d-reset',
        token: 'sk-ant-soon',
        fiveHourUtilization: 0.5,
        sevenDayUtilization: 0.1,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
      {
        name: 'blocked-token',
        token: 'sk-ant-blocked',
        fiveHourUtilization: 0.0,
        sevenDayUtilization: 0,
        blocked: true,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ];
    const result = useCase.buildRotationOrder(tokenUsages);

    expect(result[0].name).toBe('soon-7d-reset');
    expect(result[1].name).toBe('far-7d-reset');
    expect(result[2].name).toBe('blocked-token');
    expect(result[2].blocked).toBe(true);
    expect(result[2].thresholdExcluded).toBe(false);
  });

  it('does not include raw token strings in output entries', () => {
    const tokenUsages = [
      {
        name: 'my-token',
        token: 'sk-ant-secret-value',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ];
    const result = useCase.buildRotationOrder(tokenUsages);
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('sk-ant-secret-value');
    expect(result[0].name).toBe('my-token');
  });

  it('excludes a token whose blockedUntilEpoch is in the future and marks it cooldownExcluded', () => {
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const tokenUsages: ClaudeTokenUsage[] = [
      {
        name: 'cooling-down',
        token: 'sk-ant-cooldown',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: nowEpochSeconds + 90,
        modelWeeklyLimits: {},
      },
      {
        name: 'available',
        token: 'sk-ant-available',
        fiveHourUtilization: 0.2,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ];

    const result = useCase.buildRotationOrder(tokenUsages);

    expect(result[0].name).toBe('available');
    const cooling = result.find((entry) => entry.name === 'cooling-down');
    expect(cooling?.cooldownExcluded).toBe(true);
    expect(cooling?.blocked).toBe(false);
    expect(cooling?.rejected).toBe(false);
    expect(cooling?.thresholdExcluded).toBe(false);
  });

  it('selects a token again once its cooldown has lapsed', () => {
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const tokenUsages: ClaudeTokenUsage[] = [
      {
        name: 'lapsed-cooldown',
        token: 'sk-ant-lapsed',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: nowEpochSeconds - 1,
        modelWeeklyLimits: {},
      },
    ];

    const result = useCase.buildRotationOrder(tokenUsages);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('lapsed-cooldown');
    expect(result[0].cooldownExcluded).toBe(false);
    expect(result[0].thresholdExcluded).toBe(false);
  });

  it('selects a token whose overall rejected status is true but the unified seven_day weekly window is not rejected', () => {
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const tokenUsages: ClaudeTokenUsage[] = [
      {
        name: 'overall-rejected-seven-day-ok',
        token: 'sk-ant-overall-rejected',
        fiveHourUtilization: 0.53,
        sevenDayUtilization: 0.88,
        blocked: false,
        rejected: true,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
    ];

    const result = useCase.buildRotationOrder(tokenUsages);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('overall-rejected-seven-day-ok');
    expect(result[0].rejected).toBe(false);
    expect(result[0].thresholdExcluded).toBe(false);
    expect(result[0].cooldownExcluded).toBe(false);
  });

  it('excludes a token whose 5-hour window is rejected and marks it rejected in the rotation entry', () => {
    const tokenUsages: ClaudeTokenUsage[] = [
      {
        name: 'five-hour-rejected',
        token: 'sk-ant-5h-rejected',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: true,
        fiveHourRejected: true,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
      {
        name: 'available',
        token: 'sk-ant-available',
        fiveHourUtilization: 0.2,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ];

    const result = useCase.buildRotationOrder(tokenUsages);

    expect(result[0].name).toBe('available');
    const excluded = result.find(
      (entry) => entry.name === 'five-hour-rejected',
    );
    expect(excluded?.rejected).toBe(true);
    expect(excluded?.thresholdExcluded).toBe(false);
    expect(excluded?.cooldownExcluded).toBe(false);
  });

  it('excludes a token whose 7-day weekly window is rejected and marks it rejected in the rotation entry', () => {
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const tokenUsages: ClaudeTokenUsage[] = [
      {
        name: 'weekly-rejected',
        token: 'sk-ant-weekly-rejected',
        fiveHourUtilization: 0.1,
        sevenDayUtilization: 1.0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {
          seven_day: {
            rejected: true,
            resetsAt: nowEpochSeconds + 20 * 3600,
          },
        },
      },
      {
        name: 'available',
        token: 'sk-ant-available',
        fiveHourUtilization: 0.2,
        sevenDayUtilization: 0,
        blocked: false,
        rejected: false,
        fiveHourRejected: false,
        blockedUntilEpoch: 0,
        modelWeeklyLimits: {},
      },
    ];

    const result = useCase.buildRotationOrder(tokenUsages);

    expect(result[0].name).toBe('available');
    const excluded = result.find((entry) => entry.name === 'weekly-rejected');
    expect(excluded?.rejected).toBe(true);
    expect(excluded?.blocked).toBe(false);
    expect(excluded?.thresholdExcluded).toBe(false);
    expect(excluded?.cooldownExcluded).toBe(false);
  });
});

describe('StartPreparationUseCase.getTokenConcurrentLimit', () => {
  let useCase: StartPreparationUseCase;
  beforeEach(() => {
    const mockClaudeTokenUsageRepository = {
      ensureObservable: jest.fn(),
      getAvailableTokenUsages: jest.fn(),
      getTokenInFlightCounts: jest.fn(),
      proxyBaseUrl: jest.fn(),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };
    useCase = new StartPreparationUseCase(
      {
        getByUrl: jest.fn(),
        createField: jest.fn(),
        updateAgentList: jest.fn(),
      },
      {
        getStoryObjectMap: jest.fn(),
        getAllOpened: jest.fn(),
        updateStatus: jest.fn(),
        findRelatedOpenPRs: jest.fn(),
        getOpenPullRequest: jest.fn(),
        closePullRequest: jest.fn(),
        deletePullRequestBranch: jest.fn(),
        createCommentByUrl: jest.fn(),
        getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
        setIssueAgentField: jest.fn(),
        removeLabel: jest.fn(),
        get: jest.fn().mockResolvedValue(null),
        removeIssueFromProjectCache: jest.fn(),
        appendIssueToProjectCache: jest.fn(),
      },
      { runCommand: jest.fn(), spawnInteractive: jest.fn() },
      mockClaudeTokenUsageRepository,
      {
        listSpawns: jest.fn().mockReturnValue([]),
        listRunningIssueUrls: jest.fn().mockReturnValue([]),
      },
      { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
    );
  });

  it('returns the full limit when both 5-hour and 7-day utilization are low', () => {
    expect(useCase.getTokenConcurrentLimit(0.1, undefined, 6)).toBe(6);
  });

  it('preserves the existing 7-day taper when 5-hour utilization is low', () => {
    expect(useCase.getTokenConcurrentLimit(0.9, undefined, 6)).toBe(3);
  });

  it('scales the limit down by the token selection weight', () => {
    expect(useCase.getTokenConcurrentLimit(0.1, 0.5, 6)).toBe(3);
  });

  it('keeps the full limit when the token carries no selection weight', () => {
    expect(useCase.getTokenConcurrentLimit(0.1, undefined, 6)).toBe(6);
  });

  it('never lets a selection weight take the limit below one slot', () => {
    expect(useCase.getTokenConcurrentLimit(0.1, 0.01, 6)).toBe(1);
  });

  it('uses normalConcurrentLimit as the full-speed ceiling when both utilizations are low', () => {
    expect(useCase.getTokenConcurrentLimit(0.1, undefined, 10)).toBe(10);
  });

  it('tapers from normalConcurrentLimit when utilization is above the threshold', () => {
    expect(useCase.getTokenConcurrentLimit(0.9, undefined, 10)).toBe(5);
  });

  const FIVE_HOUR_WINDOW_SECONDS = 5 * 60 * 60;
  const sevenDayResetWindowCases: Array<{
    name: string;
    sevenDayUtilization: number;
    secondsUntilSevenDayReset: number;
    expectedLimit: number;
  }> = [
    {
      name: 'keeps the normal limit when the 7-day reset is 30 minutes away and 5-hour utilization is 0',
      sevenDayUtilization: 0.98,
      secondsUntilSevenDayReset: 30 * 60,
      expectedLimit: 6,
    },
    {
      name: 'keeps the normal limit when the 7-day reset is exactly one 5-hour window away',
      sevenDayUtilization: 0.98,
      secondsUntilSevenDayReset: FIVE_HOUR_WINDOW_SECONDS,
      expectedLimit: 6,
    },
    {
      name: 'keeps the 7-day taper when the 7-day reset is 6 hours away',
      sevenDayUtilization: 0.98,
      secondsUntilSevenDayReset: 6 * 60 * 60,
      expectedLimit: 1,
    },
    {
      name: 'keeps the 7-day taper when no 7-day reset is known',
      sevenDayUtilization: 0.98,
      secondsUntilSevenDayReset: Number.POSITIVE_INFINITY,
      expectedLimit: 1,
    },
    {
      name: 'keeps the 7-day taper when the 7-day reset has already passed',
      sevenDayUtilization: 0.98,
      secondsUntilSevenDayReset: -60,
      expectedLimit: 1,
    },
  ];

  it.each(sevenDayResetWindowCases)(
    '$name',
    ({ sevenDayUtilization, secondsUntilSevenDayReset, expectedLimit }) => {
      expect(
        useCase.getTokenConcurrentLimit(
          sevenDayUtilization,
          undefined,
          6,
          secondsUntilSevenDayReset,
        ),
      ).toBe(expectedLimit);
    },
  );
});

describe('StartPreparationUseCase.run normalConcurrentLimit', () => {
  it('applies a custom normalConcurrentLimit to cap token concurrency per token', async () => {
    const mockProject = createMockProject();
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      story: 'some-story',
    });
    const mockProjectRepository = {
      getByUrl: jest.fn().mockResolvedValue(mockProject),
      createField: jest.fn().mockResolvedValue(undefined),
      updateAgentList: jest.fn().mockResolvedValue([]),
    };
    const mockIssueRepository = {
      getStoryObjectMap: jest
        .fn()
        .mockResolvedValue(createMockStoryObjectMap([awaitingIssue])),
      getAllOpened: jest.fn().mockResolvedValue([awaitingIssue]),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      findRelatedOpenPRs: jest.fn().mockResolvedValue([]),
      getOpenPullRequest: jest.fn().mockResolvedValue(null),
      closePullRequest: jest.fn().mockResolvedValue(undefined),
      deletePullRequestBranch: jest.fn().mockResolvedValue(undefined),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      removeLabel: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
        }),
      ),
      removeIssueFromProjectCache: jest.fn(),
      appendIssueToProjectCache: jest.fn(),
    };
    const mockLocalCommandRunner = {
      runCommand: jest
        .fn()
        .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
      spawnInteractive: jest.fn(),
    };
    const token = 'token-a';
    const mockClaudeTokenUsageRepository = {
      ensureObservable: jest.fn().mockResolvedValue(undefined),
      getAvailableTokenUsages: jest.fn().mockResolvedValue([
        {
          token,
          name: 'token-a',
          fiveHourUtilization: 0.0,
          sevenDayUtilization: 0.0,
          fiveHourRejected: false,
          blocked: false,
          blockedUntilEpoch: 0,
          modelWeeklyLimits: {},
          selectionWeight: undefined,
        },
      ]),
      getTokenInFlightCounts: jest.fn().mockResolvedValue({ [token]: 0 }),
      proxyBaseUrl: jest.fn().mockReturnValue('http://127.0.0.1:8787'),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };
    const mockTakeOwnershipSpawnRepository = {
      listSpawns: jest.fn().mockReturnValue([]),
      listRunningIssueUrls: jest.fn().mockReturnValue([]),
    };
    const useCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      mockTakeOwnershipSpawnRepository,
      { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
    );

    await useCase.run({
      projectUrl: 'https://github.com/users/user/projects/1',
      defaultAgentName: 'agent1',
      defaultLlmModelName: 'claude-opus',
      defaultLlmAgentName: null,
      configFilePath: '/path/to/config.yml',
      maximumPreparingIssuesCount: 20,
      allowedIssueAuthors: ['testuser'],
      manager: 'manager-user',
      codexHomeCandidates: null,
      labelsAsLlmAgentName: null,
      normalConcurrentLimit: 10,
    });

    expect(mockLocalCommandRunner.runCommand).toHaveBeenCalledTimes(1);
    expect(mockLocalCommandRunner.runCommand).toHaveBeenCalledWith(
      'aw',
      expect.any(Array),
      expect.anything(),
    );
  });
});

describe('StartPreparationUseCase.run board-cache PR guard', () => {
  it('does not call findRelatedOpenPRs for candidates when the board cache shows no related open PRs', async () => {
    const mockProject = createMockProject();
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      author: 'testuser',
    });
    const mockProjectRepository = {
      getByUrl: jest.fn().mockResolvedValue(mockProject),
      createField: jest.fn().mockResolvedValue(undefined),
      updateAgentList: jest.fn().mockResolvedValue([]),
    };
    const findRelatedOpenPRs = jest.fn().mockResolvedValue([]);
    const mockIssueRepository = {
      getStoryObjectMap: jest
        .fn()
        .mockResolvedValue(createMockStoryObjectMap([awaitingIssue])),
      getAllOpened: jest.fn().mockResolvedValue([]),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      findRelatedOpenPRs,
      getOpenPullRequest: jest.fn().mockResolvedValue(null),
      closePullRequest: jest.fn().mockResolvedValue(undefined),
      deletePullRequestBranch: jest.fn().mockResolvedValue(undefined),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      removeLabel: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
        }),
      ),
      removeIssueFromProjectCache: jest.fn(),
      appendIssueToProjectCache: jest.fn(),
    };
    const mockLocalCommandRunner = {
      runCommand: jest
        .fn()
        .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
      spawnInteractive: jest.fn(),
    };
    const mockClaudeTokenUsageRepository = {
      ensureObservable: jest.fn().mockResolvedValue(undefined),
      getAvailableTokenUsages: jest.fn().mockResolvedValue([]),
      getTokenInFlightCounts: jest.fn().mockResolvedValue({}),
      proxyBaseUrl: jest.fn().mockReturnValue('http://127.0.0.1:8787'),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };
    const useCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      {
        listSpawns: jest.fn().mockReturnValue([]),
        listRunningIssueUrls: jest.fn().mockReturnValue([]),
      },
      { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(mockLocalCommandRunner.runCommand).toHaveBeenCalledTimes(1);
  });

  it('does not call findRelatedOpenPRs when the only board PR targeting the candidate is closed', async () => {
    const mockProject = createMockProject();
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      author: 'testuser',
    });
    const closedPrIssue = createMockIssue({
      url: 'https://github.com/user/repo/pull/999',
      isPr: true,
      isClosed: true,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    const mockProjectRepository = {
      getByUrl: jest.fn().mockResolvedValue(mockProject),
      createField: jest.fn().mockResolvedValue(undefined),
      updateAgentList: jest.fn().mockResolvedValue([]),
    };
    const findRelatedOpenPRs = jest.fn().mockResolvedValue([]);
    const mockIssueRepository = {
      getStoryObjectMap: jest
        .fn()
        .mockResolvedValue(
          createMockStoryObjectMap([awaitingIssue, closedPrIssue]),
        ),
      getAllOpened: jest.fn().mockResolvedValue([]),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      findRelatedOpenPRs,
      getOpenPullRequest: jest.fn().mockResolvedValue(null),
      closePullRequest: jest.fn().mockResolvedValue(undefined),
      deletePullRequestBranch: jest.fn().mockResolvedValue(undefined),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      removeLabel: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
        }),
      ),
      removeIssueFromProjectCache: jest.fn(),
      appendIssueToProjectCache: jest.fn(),
    };
    const mockLocalCommandRunner = {
      runCommand: jest
        .fn()
        .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
      spawnInteractive: jest.fn(),
    };
    const mockClaudeTokenUsageRepository = {
      ensureObservable: jest.fn().mockResolvedValue(undefined),
      getAvailableTokenUsages: jest.fn().mockResolvedValue([]),
      getTokenInFlightCounts: jest.fn().mockResolvedValue({}),
      proxyBaseUrl: jest.fn().mockReturnValue('http://127.0.0.1:8787'),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };
    const useCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      {
        listSpawns: jest.fn().mockReturnValue([]),
        listRunningIssueUrls: jest.fn().mockReturnValue([]),
      },
      { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(findRelatedOpenPRs).not.toHaveBeenCalled();
  });

  it('calls findRelatedOpenPRs for a Story-unset awaiting-workspace candidate whose Story-unset open PR is only visible via getAllOpened', async () => {
    const mockProject = createMockProject();
    const awaitingIssue = createMockIssue({
      url: 'https://github.com/user/repo/issues/1',
      status: 'Awaiting Workspace',
      author: 'testuser',
      story: null,
    });
    const openPrIssue = createMockIssue({
      url: 'https://github.com/user/repo/pull/999',
      isPr: true,
      isClosed: false,
      story: null,
      closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
    });
    const mockProjectRepository = {
      getByUrl: jest.fn().mockResolvedValue(mockProject),
      createField: jest.fn().mockResolvedValue(undefined),
      updateAgentList: jest.fn().mockResolvedValue([]),
    };
    const findRelatedOpenPRs = jest.fn().mockResolvedValue([]);
    const mockIssueRepository = {
      getStoryObjectMap: jest.fn().mockResolvedValue(new Map()),
      getAllOpened: jest.fn().mockResolvedValue([awaitingIssue, openPrIssue]),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      findRelatedOpenPRs,
      getOpenPullRequest: jest.fn().mockResolvedValue(null),
      closePullRequest: jest.fn().mockResolvedValue(undefined),
      deletePullRequestBranch: jest.fn().mockResolvedValue(undefined),
      createCommentByUrl: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      setIssueAgentField: jest.fn().mockResolvedValue(undefined),
      removeLabel: jest.fn().mockResolvedValue(undefined),
      getIssueByUrl: jest.fn().mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
        }),
      ),
      get: jest.fn().mockResolvedValue(
        createMockIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: [],
        }),
      ),
      removeIssueFromProjectCache: jest.fn(),
      appendIssueToProjectCache: jest.fn(),
    };
    const mockLocalCommandRunner = {
      runCommand: jest
        .fn()
        .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
      spawnInteractive: jest.fn(),
    };
    const mockClaudeTokenUsageRepository = {
      ensureObservable: jest.fn().mockResolvedValue(undefined),
      getAvailableTokenUsages: jest.fn().mockResolvedValue([]),
      getTokenInFlightCounts: jest.fn().mockResolvedValue({}),
      proxyBaseUrl: jest.fn().mockReturnValue('http://127.0.0.1:8787'),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };
    const useCase = new StartPreparationUseCase(
      mockProjectRepository,
      mockIssueRepository,
      mockLocalCommandRunner,
      mockClaudeTokenUsageRepository,
      {
        listSpawns: jest.fn().mockReturnValue([]),
        listRunningIssueUrls: jest.fn().mockReturnValue([]),
      },
      { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
    );

    await useCase.run({
      projectUrl: 'https://github.com/user/repo',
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

    expect(findRelatedOpenPRs).toHaveBeenCalledWith(awaitingIssue.url);
  });

  it.each([
    {
      label:
        'calls findRelatedOpenPRs exactly once when the awaiting-workspace issue url is present in both allOpenedIssues and allProjectOpenIssues',
      awaitingIssueStory: 'Story A',
      includeAwaitingIssueInStoryObjectMap: true,
      includeOpenPrIssueInGetAllOpened: true,
      expectedCallCount: 1,
    },
    {
      label:
        'calls findRelatedOpenPRs for a Story-unset awaiting-workspace candidate whose only referencing open PR is Story-set and absent from getAllOpened',
      awaitingIssueStory: null,
      includeAwaitingIssueInStoryObjectMap: false,
      includeOpenPrIssueInGetAllOpened: false,
      expectedCallCount: 1,
    },
  ])(
    '$label',
    async ({
      awaitingIssueStory,
      includeAwaitingIssueInStoryObjectMap,
      includeOpenPrIssueInGetAllOpened,
      expectedCallCount,
    }: {
      awaitingIssueStory: string | null;
      includeAwaitingIssueInStoryObjectMap: boolean;
      includeOpenPrIssueInGetAllOpened: boolean;
      expectedCallCount: number;
    }) => {
      const mockProject = createMockProject();
      const awaitingIssue = createMockIssue({
        url: 'https://github.com/user/repo/issues/1',
        status: 'Awaiting Workspace',
        author: 'testuser',
        story: awaitingIssueStory,
      });
      const openPrIssue = createMockIssue({
        url: 'https://github.com/user/repo/pull/999',
        isPr: true,
        isClosed: false,
        story: 'Story A',
        closingIssueReferenceUrls: ['https://github.com/user/repo/issues/1'],
      });
      const storyObjectMapIssues = includeAwaitingIssueInStoryObjectMap
        ? [awaitingIssue, openPrIssue]
        : [openPrIssue];
      const getAllOpenedIssues = includeOpenPrIssueInGetAllOpened
        ? [awaitingIssue, openPrIssue]
        : [awaitingIssue];
      const mockProjectRepository = {
        getByUrl: jest.fn().mockResolvedValue(mockProject),
        createField: jest.fn().mockResolvedValue(undefined),
        updateAgentList: jest.fn().mockResolvedValue([]),
      };
      const findRelatedOpenPRs = jest.fn().mockResolvedValue([]);
      const mockIssueRepository = {
        getStoryObjectMap: jest
          .fn()
          .mockResolvedValue(createMockStoryObjectMap(storyObjectMapIssues)),
        getAllOpened: jest.fn().mockResolvedValue(getAllOpenedIssues),
        updateStatus: jest.fn().mockResolvedValue(undefined),
        findRelatedOpenPRs,
        getOpenPullRequest: jest.fn().mockResolvedValue(null),
        closePullRequest: jest.fn().mockResolvedValue(undefined),
        deletePullRequestBranch: jest.fn().mockResolvedValue(undefined),
        createCommentByUrl: jest.fn().mockResolvedValue(undefined),
        getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
        setIssueAgentField: jest.fn().mockResolvedValue(undefined),
        removeLabel: jest.fn().mockResolvedValue(undefined),
        get: jest.fn().mockResolvedValue(
          createMockIssue({
            status: 'Awaiting Workspace',
            dependedIssueUrls: [],
          }),
        ),
        removeIssueFromProjectCache: jest.fn(),
        appendIssueToProjectCache: jest.fn(),
      };
      const mockLocalCommandRunner = {
        runCommand: jest
          .fn()
          .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
        spawnInteractive: jest.fn(),
      };
      const mockClaudeTokenUsageRepository = {
        ensureObservable: jest.fn().mockResolvedValue(undefined),
        getAvailableTokenUsages: jest.fn().mockResolvedValue([]),
        getTokenInFlightCounts: jest.fn().mockResolvedValue({}),
        proxyBaseUrl: jest.fn().mockReturnValue('http://127.0.0.1:8787'),
        reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
      };
      const useCase = new StartPreparationUseCase(
        mockProjectRepository,
        mockIssueRepository,
        mockLocalCommandRunner,
        mockClaudeTokenUsageRepository,
        {
          listSpawns: jest.fn().mockReturnValue([]),
          listRunningIssueUrls: jest.fn().mockReturnValue([]),
        },
        { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
        new InMemoryIssueLatestSessionBranchRepository(new Map()),
      );

      await useCase.run({
        projectUrl: 'https://github.com/user/repo',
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

      expect(findRelatedOpenPRs).toHaveBeenCalledTimes(expectedCallCount);
      expect(findRelatedOpenPRs).toHaveBeenCalledWith(awaitingIssue.url);
    },
  );
});

describe('StartPreparationUseCase.fetchSpawnCandidateBranchSources', () => {
  const buildRelatedPullRequest = (url: string): RelatedPullRequest => ({
    url,
    branchName: 'feature',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    isDraft: false,
    isConflicted: false,
    mergeable: 'MERGEABLE',
    isPassedAllCiJob: true,
    isCiStateSuccess: true,
    isResolvedAllReviewComments: true,
    isBranchOutOfDate: false,
    missingRequiredCheckNames: [],
    ciStatusAvailability: 'AVAILABLE',
    reviewDecision: null,
  });

  const buildUseCase = (
    issueRepositoryOverrides: Partial<
      ConstructorParameters<typeof StartPreparationUseCase>[1]
    >,
  ): StartPreparationUseCase => {
    const mockClaudeTokenUsageRepository = {
      ensureObservable: jest.fn(),
      getAvailableTokenUsages: jest.fn(),
      getTokenInFlightCounts: jest.fn(),
      proxyBaseUrl: jest.fn(),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    };
    return new StartPreparationUseCase(
      {
        getByUrl: jest.fn(),
        createField: jest.fn(),
        updateAgentList: jest.fn(),
      },
      {
        getStoryObjectMap: jest.fn(),
        getAllOpened: jest.fn(),
        updateStatus: jest.fn(),
        findRelatedOpenPRs: jest.fn(),
        getOpenPullRequest: jest.fn(),
        closePullRequest: jest.fn(),
        deletePullRequestBranch: jest.fn(),
        createCommentByUrl: jest.fn(),
        getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
        setIssueAgentField: jest.fn(),
        removeLabel: jest.fn(),
        get: jest.fn().mockResolvedValue(null),
        removeIssueFromProjectCache: jest.fn(),
        appendIssueToProjectCache: jest.fn(),
        ...issueRepositoryOverrides,
      },
      { runCommand: jest.fn(), spawnInteractive: jest.fn() },
      mockClaudeTokenUsageRepository,
      {
        listSpawns: jest.fn().mockReturnValue([]),
        listRunningIssueUrls: jest.fn().mockReturnValue([]),
      },
      { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
      new InMemoryIssueLatestSessionBranchRepository(new Map()),
    );
  };

  it('looks up related open pull requests for issue urls concurrently up to the configured limit', async () => {
    const issueUrls = Array.from(
      { length: 20 },
      (_, index) => `https://github.com/owner/repo/issues/${index + 1}`,
    );
    let inFlightCount = 0;
    let observedMaxInFlight = 0;
    const findRelatedOpenPRs = jest.fn(async (issueUrl: string) => {
      inFlightCount += 1;
      observedMaxInFlight = Math.max(observedMaxInFlight, inFlightCount);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlightCount -= 1;
      return [buildRelatedPullRequest(issueUrl.replace('/issues/', '/pull/'))];
    });
    const useCase = buildUseCase({ findRelatedOpenPRs });

    const branchSources = await useCase.fetchSpawnCandidateBranchSources(
      issueUrls,
      new Set(issueUrls),
    );

    expect(findRelatedOpenPRs).toHaveBeenCalledTimes(20);
    expect(observedMaxInFlight).toBe(SPAWN_CANDIDATE_BRANCH_SOURCE_CONCURRENCY);
    expect(branchSources.size).toBe(20);
    for (const issueUrl of issueUrls) {
      expect(branchSources.get(issueUrl)?.relatedOpenPullRequests).toHaveLength(
        1,
      );
      expect(branchSources.get(issueUrl)?.openPullRequest).toBeNull();
    }
  });

  it('skips findRelatedOpenPRs and returns empty relatedOpenPullRequests for issue URLs not in the known open PRs set', async () => {
    const issueUrl = 'https://github.com/owner/repo/issues/1';
    const findRelatedOpenPRs = jest.fn();
    const useCase = buildUseCase({ findRelatedOpenPRs });

    const branchSources = await useCase.fetchSpawnCandidateBranchSources(
      [issueUrl],
      new Set(),
    );

    expect(findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(branchSources.get(issueUrl)?.relatedOpenPullRequests).toEqual([]);
    expect(branchSources.get(issueUrl)?.openPullRequest).toBeNull();
  });

  it('calls findRelatedOpenPRs only for issue URLs in the known open PRs set', async () => {
    const issueWithPr = 'https://github.com/owner/repo/issues/1';
    const issueWithoutPr = 'https://github.com/owner/repo/issues/2';
    const findRelatedOpenPRs = jest.fn().mockResolvedValue([]);
    const useCase = buildUseCase({ findRelatedOpenPRs });

    await useCase.fetchSpawnCandidateBranchSources(
      [issueWithPr, issueWithoutPr],
      new Set([issueWithPr]),
    );

    expect(findRelatedOpenPRs).toHaveBeenCalledTimes(1);
    expect(findRelatedOpenPRs).toHaveBeenCalledWith(issueWithPr);
    expect(findRelatedOpenPRs).not.toHaveBeenCalledWith(issueWithoutPr);
  });
});

const createRotationTestUseCase = (): StartPreparationUseCase =>
  new StartPreparationUseCase(
    {
      getByUrl: jest.fn(),
      createField: jest.fn(),
      updateAgentList: jest.fn(),
    },
    mock<IssueRepository>(),
    { runCommand: jest.fn(), spawnInteractive: jest.fn() },
    {
      ensureObservable: jest.fn(),
      getAvailableTokenUsages: jest.fn(),
      getTokenInFlightCounts: jest.fn(),
      proxyBaseUrl: jest.fn(),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    },
    {
      listSpawns: jest.fn().mockReturnValue([]),
      listRunningIssueUrls: jest.fn().mockReturnValue([]),
    },
    { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
    new InMemoryIssueLatestSessionBranchRepository(new Map()),
  );

const createRotationTokenUsage = (
  overrides: Partial<ClaudeTokenUsage> &
    Pick<ClaudeTokenUsage, 'name' | 'token'>,
): ClaudeTokenUsage => ({
  fiveHourUtilization: 0.1,
  sevenDayUtilization: 0,
  blocked: false,
  rejected: false,
  fiveHourRejected: false,
  blockedUntilEpoch: 0,
  modelWeeklyLimits: {},
  ...overrides,
});

describe('StartPreparationUseCase token limit pinned by the 7-day taper', () => {
  const useCase = createRotationTestUseCase();

  it.each([
    { sevenDayUtilization: 0.1, expectedLimit: 6 },
    { sevenDayUtilization: 0.8, expectedLimit: 6 },
    { sevenDayUtilization: 0.85, expectedLimit: 5 },
    { sevenDayUtilization: 0.9, expectedLimit: 3 },
    { sevenDayUtilization: 0.95, expectedLimit: 2 },
    { sevenDayUtilization: 0.98, expectedLimit: 1 },
    { sevenDayUtilization: 0.99, expectedLimit: 1 },
  ])(
    'tapers the limit to $expectedLimit when 7-day utilization is $sevenDayUtilization and 5-hour utilization is 0.1',
    ({ sevenDayUtilization, expectedLimit }) => {
      expect(
        useCase.getTokenConcurrentLimit(sevenDayUtilization, undefined, 6),
      ).toBe(expectedLimit);
    },
  );

  const FIVE_HOUR_WINDOW_SECONDS = 5 * 60 * 60;
  it.each([
    {
      name: 'the 7-day reset is 30 minutes away',
      secondsUntilSevenDayReset: 30 * 60,
      expectedLimit: 6,
    },
    {
      name: 'the 7-day reset is exactly one 5-hour window away',
      secondsUntilSevenDayReset: FIVE_HOUR_WINDOW_SECONDS,
      expectedLimit: 6,
    },
    {
      name: 'the 7-day reset is 6 hours away',
      secondsUntilSevenDayReset: 6 * 60 * 60,
      expectedLimit: 1,
    },
  ])(
    'gives expected limit $expectedLimit at 7-day utilization 0.98 when $name',
    ({ secondsUntilSevenDayReset, expectedLimit }) => {
      expect(
        useCase.getTokenConcurrentLimit(
          0.98,
          undefined,
          6,
          secondsUntilSevenDayReset,
        ),
      ).toBe(expectedLimit);
    },
  );

  it.each([
    { selectionWeight: undefined, expectedLimit: 6 },
    { selectionWeight: 1, expectedLimit: 6 },
    { selectionWeight: 0.5, expectedLimit: 3 },
    { selectionWeight: 0.01, expectedLimit: 1 },
  ])(
    'multiplies the limit by selectionWeight $selectionWeight with a minimum of one slot',
    ({ selectionWeight, expectedLimit }) => {
      expect(useCase.getTokenConcurrentLimit(0.1, selectionWeight, 6)).toBe(
        expectedLimit,
      );
    },
  );

  it('applies selectionWeight to the 7-day taper result', () => {
    expect(useCase.getTokenConcurrentLimit(0.9, 0.5, 6)).toBe(1);
  });

  it.each([
    { sevenDayUtilization: 0.1, expectedLimit: 10 },
    { sevenDayUtilization: 0.9, expectedLimit: 5 },
    { sevenDayUtilization: 0.95, expectedLimit: 3 },
  ])(
    'tapers from normalConcurrentLimit 10 to $expectedLimit at 7-day utilization $sevenDayUtilization',
    ({ sevenDayUtilization, expectedLimit }) => {
      expect(
        useCase.getTokenConcurrentLimit(sevenDayUtilization, undefined, 10),
      ).toBe(expectedLimit);
    },
  );
});

describe('StartPreparationUseCase rotation exclusion and order pinned by the 5-hour-independent filters', () => {
  const useCase = createRotationTestUseCase();
  const nowEpochSeconds = Math.floor(Date.now() / 1000);
  const goodToken = createRotationTokenUsage({
    name: 'good',
    token: 'sk-ant-good',
    fiveHourUtilization: 0.1,
  });

  it.each([
    {
      label: 'blocked',
      override: { blocked: true },
      expected: {
        blocked: true,
        rejected: false,
        cooldownExcluded: false,
      },
    },
    {
      label: 'fiveHourRejected',
      override: { fiveHourRejected: true },
      expected: {
        blocked: false,
        rejected: true,
        cooldownExcluded: false,
      },
    },
    {
      label: 'in cooldown',
      override: { blockedUntilEpoch: nowEpochSeconds + 90 },
      expected: {
        blocked: false,
        rejected: false,
        cooldownExcluded: true,
      },
    },
    {
      label: 'weekly-limit rejected',
      override: {
        modelWeeklyLimits: {
          seven_day: {
            rejected: true,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      },
      expected: {
        blocked: false,
        rejected: true,
        cooldownExcluded: false,
      },
    },
  ])(
    'excludes the $label token at low 5-hour utilization and keeps the other token first',
    ({ override, expected }) => {
      const excludedToken = createRotationTokenUsage({
        name: 'excluded',
        token: 'sk-ant-excluded',
        fiveHourUtilization: 0.1,
        ...override,
      });
      const result = useCase.buildRotationOrder([excludedToken, goodToken]);

      expect(result[0]).toMatchObject({ name: 'good', blocked: false });
      expect(result).toHaveLength(2);
      expect(result[1]).toMatchObject({
        name: 'excluded',
        ...expected,
        thresholdExcluded: false,
      });
    },
  );

  it('sorts tokens with distinct 7-day resets soonest first regardless of 5-hour utilization', () => {
    const tokenUsages = [
      createRotationTokenUsage({
        name: 'reset-in-100h',
        token: 'sk-ant-100h',
        fiveHourUtilization: 0.1,
        modelWeeklyLimits: {
          seven_day: {
            rejected: false,
            resetsAt: nowEpochSeconds + 100 * 3600,
          },
        },
      }),
      createRotationTokenUsage({
        name: 'reset-in-20h',
        token: 'sk-ant-20h',
        fiveHourUtilization: 0.2,
        modelWeeklyLimits: {
          seven_day: { rejected: false, resetsAt: nowEpochSeconds + 20 * 3600 },
        },
      }),
      createRotationTokenUsage({
        name: 'reset-in-50h',
        token: 'sk-ant-50h',
        fiveHourUtilization: 0.3,
        modelWeeklyLimits: {
          seven_day: { rejected: false, resetsAt: nowEpochSeconds + 50 * 3600 },
        },
      }),
    ];
    const result = useCase.buildRotationOrder(tokenUsages);

    expect(result.map((entry) => entry.name)).toEqual([
      'reset-in-20h',
      'reset-in-50h',
      'reset-in-100h',
    ]);
  });
});

describe('StartPreparationUseCase token limit without a 5-hour taper', () => {
  const useCase = createRotationTestUseCase();

  it.each([
    { fiveHourUtilization: 0.95, expectedLimit: 6 },
    { fiveHourUtilization: 0.99, expectedLimit: 6 },
  ])(
    'keeps the normal limit 6 at 5-hour utilization $fiveHourUtilization when 7-day utilization is 0.1',
    ({ expectedLimit }) => {
      expect(useCase.getTokenConcurrentLimit(0.1, undefined, 6)).toBe(
        expectedLimit,
      );
    },
  );
});

describe('StartPreparationUseCase rotation without a 5-hour exclusion threshold', () => {
  const useCase = createRotationTestUseCase();

  it.each([
    { fiveHourUtilization: 0.9 },
    { fiveHourUtilization: 0.95 },
    { fiveHourUtilization: 0.99 },
  ])(
    'does not exclude a token at 5-hour utilization $fiveHourUtilization with thresholdExcluded false',
    ({ fiveHourUtilization }) => {
      const result = useCase.buildRotationOrder([
        createRotationTokenUsage({
          name: 'high-5h',
          token: 'sk-ant-high-5h',
          fiveHourUtilization,
        }),
      ]);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        name: 'high-5h',
        blocked: false,
        rejected: false,
        cooldownExcluded: false,
        thresholdExcluded: false,
      });
    },
  );

  it('orders equal 7-day resets by larger 7-day free ratio even when 5-hour utilization orders them the other way', () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 50 * 3600;
    const lowFreeLowFiveHour = createRotationTokenUsage({
      name: 'low-free-7d-low-5h',
      token: 'sk-ant-low-free',
      fiveHourUtilization: 0.1,
      sevenDayUtilization: 0.6,
      modelWeeklyLimits: { seven_day: { rejected: false, resetsAt } },
    });
    const highFreeHighFiveHour = createRotationTokenUsage({
      name: 'high-free-7d-high-5h',
      token: 'sk-ant-high-free',
      fiveHourUtilization: 0.7,
      sevenDayUtilization: 0.1,
      modelWeeklyLimits: { seven_day: { rejected: false, resetsAt } },
    });
    const result = useCase.buildRotationOrder([
      lowFreeLowFiveHour,
      highFreeHighFiveHour,
    ]);

    expect(result.map((entry) => entry.name)).toEqual([
      'high-free-7d-high-5h',
      'low-free-7d-low-5h',
    ]);
  });
});

const createPreparationRunUseCase = (
  tokenUsages: ClaudeTokenUsage[],
): {
  useCase: StartPreparationUseCase;
  mockIssueRepository: MockProxy<IssueRepository>;
  mockLocalCommandRunner: Mocked<LocalCommandRunner>;
} => {
  const mockIssueRepository = mock<IssueRepository>();
  mockIssueRepository.getAllOpened.mockResolvedValue([]);
  mockIssueRepository.findRelatedOpenPRs.mockResolvedValue([]);
  mockIssueRepository.getOpenPullRequest.mockResolvedValue(null);
  mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
  mockIssueRepository.setIssueAgentField.mockResolvedValue('applied');
  mockIssueRepository.removeIssueFromProjectCache.mockResolvedValue(undefined);
  mockIssueRepository.appendIssueToProjectCache.mockResolvedValue(undefined);
  mockIssueRepository.updateStatus.mockResolvedValue(undefined);
  mockIssueRepository.get.mockImplementation((issueUrl: string) =>
    Promise.resolve(
      buildMockIssue({
        url: issueUrl,
        status: 'Awaiting Workspace',
        dependedIssueUrls: [],
      }),
    ),
  );
  const mockLocalCommandRunner: Mocked<LocalCommandRunner> = {
    runCommand: jest
      .fn()
      .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
    spawnInteractive: jest.fn(),
  };
  const useCase = new StartPreparationUseCase(
    {
      getByUrl: jest.fn().mockResolvedValue(createMockProject()),
      createField: jest.fn().mockResolvedValue(undefined),
      updateAgentList: jest.fn().mockResolvedValue([]),
    },
    mockIssueRepository,
    mockLocalCommandRunner,
    {
      ensureObservable: jest.fn().mockResolvedValue(undefined),
      getAvailableTokenUsages: jest.fn().mockResolvedValue(tokenUsages),
      getTokenInFlightCounts: jest.fn().mockResolvedValue({}),
      proxyBaseUrl: jest.fn().mockReturnValue('http://127.0.0.1:8787'),
      reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
    },
    {
      listSpawns: jest.fn().mockReturnValue([]),
      listRunningIssueUrls: jest.fn().mockReturnValue([]),
    },
    { getRemainingRequestCount: jest.fn().mockResolvedValue(null) },
    new InMemoryIssueLatestSessionBranchRepository(new Map()),
  );
  return { useCase, mockIssueRepository, mockLocalCommandRunner };
};

const createUnlimitedRunTokenUsage = (name: string): ClaudeTokenUsage => ({
  name,
  token: name,
  fiveHourUtilization: 0,
  sevenDayUtilization: 0,
  blocked: false,
  rejected: false,
  fiveHourRejected: false,
  blockedUntilEpoch: 0,
  modelWeeklyLimits: {},
});

const createAwaitingRunIssues = (count: number): Issue[] =>
  Array.from({ length: count }, (_, i) =>
    createMockIssue({
      url: `https://github.com/user/repo/issues/${i + 1}`,
      number: i + 1,
      title: `Issue ${i + 1}`,
      labels: [],
      status: 'Awaiting Workspace',
      story: 'Default Story',
      itemId: `item-${i + 1}`,
    }),
  );

const runAndCountSpawnsPerToken = async (params: {
  tokenNames: string[];
  awaitingIssueCount: number;
  maximumPreparingIssuesCount: number | null;
}): Promise<Record<string, number>> => {
  const { useCase, mockIssueRepository, mockLocalCommandRunner } =
    createPreparationRunUseCase(
      params.tokenNames.map(createUnlimitedRunTokenUsage),
    );
  const awaitingIssues = createAwaitingRunIssues(params.awaitingIssueCount);
  mockIssueRepository.getStoryObjectMap.mockResolvedValue(
    createMockStoryObjectMap(awaitingIssues),
  );
  await useCase.run({
    projectUrl: 'https://github.com/users/user/projects/1',
    defaultAgentName: 'agent1',
    defaultLlmModelName: 'claude-sonnet-4-6',
    defaultLlmAgentName: null,
    configFilePath: '/path/to/config.yml',
    maximumPreparingIssuesCount: params.maximumPreparingIssuesCount,
    allowedIssueAuthors: ['testuser'],
    manager: 'manager-user',
    codexHomeCandidates: null,
    labelsAsLlmAgentName: null,
  });
  const spawnedCountByToken: Record<string, number> = {};
  for (const name of params.tokenNames) {
    spawnedCountByToken[name] = 0;
  }
  for (const call of mockLocalCommandRunner.runCommand.mock.calls) {
    const spawnedToken = call[2]?.env?.CLAUDE_CODE_OAUTH_TOKEN;
    if (spawnedToken !== undefined && spawnedToken in spawnedCountByToken) {
      spawnedCountByToken[spawnedToken] += 1;
    }
  }
  return spawnedCountByToken;
};

describe('StartPreparationUseCase.run maximumPreparingIssuesCount fallback pinned at six', () => {
  it.each([
    { tokenNames: ['token-a'], awaitingIssueCount: 20 },
    { tokenNames: ['token-a', 'token-b'], awaitingIssueCount: 20 },
  ])(
    'caps total spawns at 6 when maximumPreparingIssuesCount is null and $tokenNames.length token(s) are available',
    async ({ tokenNames, awaitingIssueCount }) => {
      const spawnedCountByToken = await runAndCountSpawnsPerToken({
        tokenNames,
        awaitingIssueCount,
        maximumPreparingIssuesCount: null,
      });
      const totalSpawns = Object.values(spawnedCountByToken).reduce(
        (sum, count) => sum + count,
        0,
      );

      expect(totalSpawns).toBe(6);
    },
  );
});

describe('StartPreparationUseCase default per-token normal concurrent limit of 60', () => {
  const FULL_LIMIT_NORMAL_CONCURRENT_LIMIT = 60;

  it.each([
    {
      name: 'one token at low utilization gets 60 slots',
      tokenNames: ['token-a'],
      awaitingIssueCount: 70,
      expectedSpawnsPerToken: { 'token-a': FULL_LIMIT_NORMAL_CONCURRENT_LIMIT },
    },
    {
      name: 'two tokens at low utilization each get 60 slots',
      tokenNames: ['token-a', 'token-b'],
      awaitingIssueCount: 130,
      expectedSpawnsPerToken: {
        'token-a': FULL_LIMIT_NORMAL_CONCURRENT_LIMIT,
        'token-b': FULL_LIMIT_NORMAL_CONCURRENT_LIMIT,
      },
    },
  ])(
    'run without normalConcurrentLimit: $name',
    async ({ tokenNames, awaitingIssueCount, expectedSpawnsPerToken }) => {
      const spawnedCountByToken = await runAndCountSpawnsPerToken({
        tokenNames,
        awaitingIssueCount,
        maximumPreparingIssuesCount: awaitingIssueCount,
      });

      expect(spawnedCountByToken).toEqual(expectedSpawnsPerToken);
    },
  );

  it.each([
    { sevenDayUtilization: 0.1, expectedLimit: 60 },
    { sevenDayUtilization: 0.9, expectedLimit: 30 },
  ])(
    'getTokenConcurrentLimit with no normalConcurrentLimit gives $expectedLimit at 7-day utilization $sevenDayUtilization',
    ({ sevenDayUtilization, expectedLimit }) => {
      const { useCase } = createPreparationRunUseCase([]);

      expect(useCase.getTokenConcurrentLimit(sevenDayUtilization)).toBe(
        expectedLimit,
      );
    },
  );
});
