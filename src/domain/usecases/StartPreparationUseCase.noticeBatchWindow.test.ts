import { mock } from 'jest-mock-extended';
import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { IssueLatestSessionBranchRepository } from './adapter-interfaces/IssueLatestSessionBranchRepository';
import type { IssueRepository } from './adapter-interfaces/IssueRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import type { TakeOwnershipSpawnRepository } from './adapter-interfaces/TakeOwnershipSpawnRepository';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import {
  INBOUND_NOTICE_BATCH_LABEL,
  inboundNoticeBatchTitleOf,
  inboundNoticeBatchWindowEndOf,
} from '../services/inboundMessage/inboundNoticeBatchIssue';
import { StartPreparationUseCase } from './StartPreparationUseCase';

const batchTitle = inboundNoticeBatchTitleOf(new Date('2026-12-19T10:00:00Z'));
const batchWindowEnd = inboundNoticeBatchWindowEndOf(batchTitle);
if (batchWindowEnd === null) {
  throw new Error('The fixture batch title must have a window end.');
}

const project: Project = {
  id: 'project-1',
  url: 'https://github.com/users/user/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field',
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
};

const createUseCase = (): StartPreparationUseCase =>
  new StartPreparationUseCase(
    mock<ProjectRepository>(),
    mock<IssueRepository>(),
    mock<LocalCommandRunner>(),
    mock<ClaudeTokenUsageRepository>(),
    mock<TakeOwnershipSpawnRepository>(),
    mock<GitHubGraphqlRateLimitRepository>(),
    mock<IssueLatestSessionBranchRepository>(),
  );

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'user/repo',
  number: 1,
  title: 'Test issue',
  state: 'OPEN',
  status: 'Awaiting Workspace',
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

describe('notice batch dispatch window gate', () => {
  it.each<{
    title: string;
    labels: string[];
    now: Date;
    expectedReason: 'noticeBatchWindowOpen' | null;
  }>([
    {
      title: batchTitle,
      labels: [INBOUND_NOTICE_BATCH_LABEL],
      now: new Date('2026-12-19T10:59:59Z'),
      expectedReason: 'noticeBatchWindowOpen',
    },
    {
      title: batchTitle,
      labels: [INBOUND_NOTICE_BATCH_LABEL],
      now: batchWindowEnd,
      expectedReason: null,
    },
    {
      title: batchTitle,
      labels: [INBOUND_NOTICE_BATCH_LABEL],
      now: new Date('2026-12-19T11:00:01Z'),
      expectedReason: null,
    },
    {
      title: batchTitle,
      labels: [],
      now: new Date('2026-12-19T10:59:59Z'),
      expectedReason: null,
    },
    {
      title: '自動の通知の確認 2026-12-19 25:00 UTC',
      labels: [INBOUND_NOTICE_BATCH_LABEL],
      now: new Date('2026-12-19T10:59:59Z'),
      expectedReason: null,
    },
  ])(
    'returns $expectedReason when the title, label, and time are $title, $labels, and $now',
    ({ title, labels, now, expectedReason }) => {
      const result = createUseCase().spawnCandidateExclusionReasonOf(
        createIssue({ title, labels }),
        ['testuser'],
        'manager-user',
        now,
      );

      expect(result).toBe(expectedReason);
    },
  );

  it.each<{
    title: string;
    labels: string[];
    now: Date;
    expectedSummarySuffix: string;
  }>([
    {
      title: inboundNoticeBatchTitleOf(new Date('2026-12-19T10:00:00Z')),
      labels: [INBOUND_NOTICE_BATCH_LABEL],
      now: new Date('2026-12-19T10:59:59Z'),
      expectedSummarySuffix: ', noticeBatchWindowOpen=1',
    },
    {
      title: 'Regular issue',
      labels: [],
      now: new Date('2026-12-19T10:59:59Z'),
      expectedSummarySuffix: '',
    },
  ])(
    'includes the notice batch count in the exclusion summary only for an open batch window',
    async ({ title, labels, now, expectedSummarySuffix }) => {
      jest.useFakeTimers();
      jest.setSystemTime(now);
      const issue = createIssue({ title, labels });
      const projectRepository = mock<ProjectRepository>();
      const issueRepository = mock<IssueRepository>();
      const localCommandRunner = mock<LocalCommandRunner>();
      const tokenUsageRepository = mock<ClaudeTokenUsageRepository>();
      const takeOwnershipRepository = mock<TakeOwnershipSpawnRepository>();
      const rateLimitRepository = mock<GitHubGraphqlRateLimitRepository>();
      const branchRepository = mock<IssueLatestSessionBranchRepository>();
      projectRepository.getByUrl.mockResolvedValue(project);
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllOpened.mockResolvedValue([issue]);
      issueRepository.get.mockResolvedValue(issue);
      issueRepository.findRelatedOpenPRs.mockResolvedValue([]);
      issueRepository.getOpenPullRequest.mockResolvedValue(null);
      localCommandRunner.runCommand.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });
      tokenUsageRepository.getAvailableTokenUsages.mockResolvedValue([]);
      takeOwnershipRepository.listSpawns.mockReturnValue([]);
      takeOwnershipRepository.listRunningIssueUrls.mockReturnValue([]);
      const summaryLines: string[] = [];
      const consoleLogSpy = jest
        .spyOn(console, 'log')
        .mockImplementation((message: unknown) => {
          summaryLines.push(String(message));
        });
      const runnableUseCase = new StartPreparationUseCase(
        projectRepository,
        issueRepository,
        localCommandRunner,
        tokenUsageRepository,
        takeOwnershipRepository,
        rateLimitRepository,
        branchRepository,
      );

      try {
        await runnableUseCase.run({
          projectUrl: project.url,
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
      } finally {
        consoleLogSpy.mockRestore();
        jest.useRealTimers();
      }

      expect(summaryLines).toContain(
        `Spawn candidate exclusion summary for ${project.url}: dependedIssueUrls=0, recentlyCreated=0, futureNextActionDate=0, nextActionHourNotReached=0, authorNotAllowed=0, notAssignedToManager=0${expectedSummarySuffix}`,
      );
    },
  );
});
