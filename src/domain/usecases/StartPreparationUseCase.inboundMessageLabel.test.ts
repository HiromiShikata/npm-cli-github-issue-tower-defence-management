import { StartPreparationUseCase } from './StartPreparationUseCase';
import { INBOUND_MESSAGE_TASK_LABEL } from '../services/inboundMessage/inboundTaskLabel';
import type { Issue } from '../entities/Issue';
import type { IssueRepository } from './adapter-interfaces/IssueRepository';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type { TakeOwnershipSpawnRepository } from './adapter-interfaces/TakeOwnershipSpawnRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { IssueLatestSessionBranchRepository } from './adapter-interfaces/IssueLatestSessionBranchRepository';
describe('StartPreparationUseCase inbound-message label exception', () => {
  it('does not exclude a recently-created inbound-message issue', () => {
    const projectRepository: Pick<
      ProjectRepository,
      'getByUrl' | 'createField' | 'updateAgentList'
    > = {
      getByUrl: jest.fn(),
      createField: jest.fn(),
      updateAgentList: jest.fn(),
    };
    const issueRepository: Pick<
      IssueRepository,
      | 'getStoryObjectMap'
      | 'getAllOpened'
      | 'updateStatus'
      | 'findRelatedOpenPRs'
      | 'getOpenPullRequest'
      | 'closePullRequest'
      | 'deletePullRequestBranch'
      | 'createCommentByUrl'
      | 'getIssueOrPullRequestComments'
      | 'setIssueAgentField'
      | 'removeLabel'
      | 'get'
      | 'removeIssueFromProjectCache'
      | 'appendIssueToProjectCache'
      | 'createNewIssue'
      | 'addIssueToProject'
      | 'removeIssueFromProject'
      | 'searchIssues'
      | 'getAuthenticatedUserLogin'
      | 'closeIssueByUrl'
      | 'getIssueBodyByUrl'
    > = {
      getStoryObjectMap: jest.fn(),
      getAllOpened: jest.fn(),
      updateStatus: jest.fn(),
      findRelatedOpenPRs: jest.fn(),
      getOpenPullRequest: jest.fn(),
      closePullRequest: jest.fn(),
      deletePullRequestBranch: jest.fn(),
      createCommentByUrl: jest.fn(),
      getIssueOrPullRequestComments: jest.fn(),
      setIssueAgentField: jest.fn(),
      removeLabel: jest.fn(),
      get: jest.fn(),
      removeIssueFromProjectCache: jest.fn(),
      appendIssueToProjectCache: jest.fn(),
      createNewIssue: jest.fn(),
      addIssueToProject: jest.fn(),
      removeIssueFromProject: jest.fn(),
      searchIssues: jest.fn(),
      getAuthenticatedUserLogin: jest.fn(),
      closeIssueByUrl: jest.fn(),
      getIssueBodyByUrl: jest.fn().mockResolvedValue(null),
    };
    const localCommandRunner: LocalCommandRunner = {
      runCommand: jest.fn(),
      spawnInteractive: jest.fn(),
    };
    const claudeTokenUsageRepository: ClaudeTokenUsageRepository = {
      ensureObservable: jest.fn(),
      getAvailableTokenUsages: jest.fn(),
      getTokenInFlightCounts: jest.fn(),
      reserveTokenLaunchSlot: jest.fn(),
      proxyBaseUrl: jest.fn(),
    };
    const takeOwnershipSpawnRepository: TakeOwnershipSpawnRepository = {
      listSpawns: jest.fn(),
      listRunningIssueUrls: jest.fn(),
    };
    const gitHubGraphqlRateLimitRepository: GitHubGraphqlRateLimitRepository = {
      getRemainingRequestCount: jest.fn(),
    };
    const issueLatestSessionBranchRepository: IssueLatestSessionBranchRepository =
      { findBranchNameByIssue: jest.fn() };
    const useCase = new StartPreparationUseCase(
      projectRepository,
      issueRepository,
      localCommandRunner,
      claudeTokenUsageRepository,
      takeOwnershipSpawnRepository,
      gitHubGraphqlRateLimitRepository,
      issueLatestSessionBranchRepository,
    );
    const issue: Issue = {
      nameWithOwner: 'example/repo',
      number: 1,
      title: 'Inbound',
      state: 'OPEN',
      status: 'Awaiting Workspace',
      story: null,
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      dependedIssueUrls: [],
      completionDate50PercentConfidence: null,
      url: 'https://github.com/example/repo/issues/1',
      assignees: ['manager'],
      labels: [INBOUND_MESSAGE_TASK_LABEL],
      org: 'example',
      repo: 'repo',
      body: '',
      itemId: 'item-1',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-12-13T00:00:00.000Z'),
      author: 'owner',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
    };
    expect(
      useCase.spawnCandidateExclusionReasonOf(
        issue,
        null,
        'manager',
        new Date('2026-12-13T00:01:00.000Z'),
      ),
    ).not.toBe('recentlyCreated');
  });
});
