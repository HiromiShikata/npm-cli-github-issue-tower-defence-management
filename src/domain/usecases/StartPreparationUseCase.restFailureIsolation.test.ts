import type { Project } from '../entities/Project';
import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';
import type { DispatchCycleFailure } from './StartPreparationUseCase';
import { ICEBOX_STATUS_NAME } from '../entities/WorkflowStatus';
import { DISABLED_STORY_OPTION_COLOR } from './storyGate/storyValueClassify';

const rateLimitError = (url: string): Error =>
  new Error(
    `Failed to fetch comments for ${url}: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2024-01-01T00:59:00.000Z)`,
  );

describe('StartPreparationUseCase.run isolates per-issue REST failures', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('keeps dispatching the other issue and surfaces the failure with its URL when creating the decision task for an author-not-allowed issue hits a rate limit', async () => {
    const harness = createHarness([0]);
    const project: Project = await harness.projectRepository.getByUrl(
      parameters.projectUrl,
    );
    const storyObjectMap =
      await harness.issueRepository.getStoryObjectMap(project);
    const [strangerIssue, allowedIssue] = Array.from(storyObjectMap.values())[0]
      .issues;
    strangerIssue.author = 'stranger';
    harness.issueRepository.searchIssues.mockResolvedValue([]);
    harness.issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'testuser',
    );
    harness.issueRepository.getIssueBodyByUrl.mockResolvedValue(null);
    harness.issueRepository.createNewIssue.mockImplementation(async () => {
      throw rateLimitError(strangerIssue.url);
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase
      .run({
        ...parameters,
        defaultTaskNameWithOwner: 'example-org/example-tasks',
      })
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      strangerIssue.url,
    );
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue]) => issue.url,
      ),
    ).toContain(allowedIssue.url);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(strangerIssue.url),
      expect.any(Error),
    );
  });

  it('keeps the other candidates and records the failure with its URL when fetching related open pull requests hits a rate limit for one candidate', async () => {
    const harness = createHarness([]);
    const failedUrl = 'https://github.com/user/repo/issues/1';
    const okUrl = 'https://github.com/user/repo/issues/2';
    harness.issueRepository.findRelatedOpenPRs.mockImplementation(
      async (url: string) => {
        if (url === failedUrl) {
          throw rateLimitError(url);
        }
        return [];
      },
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const failures: DispatchCycleFailure[] = [];

    const sources = await harness.useCase.fetchSpawnCandidateBranchSources(
      [failedUrl, okUrl],
      new Set([failedUrl, okUrl]),
      failures,
    );

    expect(Array.from(sources.keys())).toEqual([okUrl]);
    expect(failures).toHaveLength(1);
    expect(failures[0].description).toContain(failedUrl);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedUrl),
      expect.any(Error),
    );
  });
});

describe('StartPreparationUseCase.run isolates per-issue status writes and blocked candidates', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('keeps dispatching the other issue and surfaces the failure with its URL when writing the Preparation status of one issue hits a rate limit', async () => {
    const harness = createHarness([0]);
    const project: Project = await harness.projectRepository.getByUrl(
      parameters.projectUrl,
    );
    const storyObjectMap =
      await harness.issueRepository.getStoryObjectMap(project);
    const [failedIssue, allowedIssue] = Array.from(storyObjectMap.values())[0]
      .issues;
    harness.issueRepository.updateStatus.mockImplementation(
      async (_project, issue, statusId) => {
        if (issue.url === failedIssue.url && statusId === '2') {
          throw rateLimitError(issue.url);
        }
      },
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase.run(parameters).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue]) => issue.url,
      ),
    ).toContain(allowedIssue.url);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedIssue.url),
      expect.any(Error),
    );
  });

  it('does not dispatch a candidate whose depended issue URL restore failed in the same cycle, and still dispatches the other candidate', async () => {
    const harness = createHarness([0]);
    const project: Project = await harness.projectRepository.getByUrl(
      parameters.projectUrl,
    );
    const storyObjectMap =
      await harness.issueRepository.getStoryObjectMap(project);
    const [blockedIssue, allowedIssue] = Array.from(storyObjectMap.values())[0]
      .issues;

    const thrown = await harness.useCase
      .run({
        ...parameters,
        blockedIssueUrls: new Set([blockedIssue.url]),
      })
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(thrown).toBeNull();
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue, statusId]) => [issue.url, statusId],
      ),
    ).toEqual([[allowedIssue.url, '2']]);
  });
});

describe('StartPreparationUseCase.run isolates the remaining per-issue writes and re-fetches', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  const loadCandidates = async (harness: ReturnType<typeof createHarness>) => {
    const project: Project = await harness.projectRepository.getByUrl(
      parameters.projectUrl,
    );
    const storyObjectMap =
      await harness.issueRepository.getStoryObjectMap(project);
    return Array.from(storyObjectMap.values())[0].issues;
  };

  it('keeps dispatching the other issue and surfaces the failure with its URL when reverting a failed spawn to Awaiting Workspace hits a rate limit', async () => {
    const harness = createHarness([1, 0]);
    const [failedIssue] = await loadCandidates(harness);
    harness.issueRepository.updateStatus.mockImplementation(
      async (_project, issue, statusId) => {
        if (issue.url === failedIssue.url && statusId === '1') {
          throw rateLimitError(issue.url);
        }
      },
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase.run(parameters).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(2);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedIssue.url),
      expect.any(Error),
    );
  });

  it('keeps dispatching the other issue and surfaces the failure with its URL when the default Agent field re-fetch hits a rate limit', async () => {
    const harness = createHarness([0]);
    const [failedIssue, allowedIssue] = await loadCandidates(harness);
    const candidates = [failedIssue, allowedIssue];
    harness.issueRepository.get.mockImplementation(async (url: string) => {
      if (url === failedIssue.url) {
        throw rateLimitError(url);
      }
      return candidates.find((candidate) => candidate.url === url) ?? null;
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase.run(parameters).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue]) => issue.url,
      ),
    ).toContain(allowedIssue.url);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedIssue.url),
      expect.any(Error),
    );
  });

  it('keeps dispatching the other issue and surfaces the failure with its URL when the status re-fetch before dispatch hits a rate limit', async () => {
    const harness = createHarness([0]);
    const [failedIssue, allowedIssue] = await loadCandidates(harness);
    failedIssue.agent = 'agent1';
    const candidates = [failedIssue, allowedIssue];
    harness.issueRepository.get.mockImplementation(async (url: string) => {
      if (url === failedIssue.url) {
        throw rateLimitError(url);
      }
      return candidates.find((candidate) => candidate.url === url) ?? null;
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase.run(parameters).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedIssue.url),
      expect.any(Error),
    );
  });
});

describe('StartPreparationUseCase.run isolates duplicate-PR, Icebox and label-adoption failures', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  const loadCandidates = async (harness: ReturnType<typeof createHarness>) => {
    const project: Project = await harness.projectRepository.getByUrl(
      parameters.projectUrl,
    );
    const storyObjectMap =
      await harness.issueRepository.getStoryObjectMap(project);
    return {
      project,
      storyObject: Array.from(storyObjectMap.values())[0],
      candidates: Array.from(storyObjectMap.values())[0].issues,
    };
  };

  it('keeps the other candidate and surfaces the failure with its URL when closing a duplicate open pull request hits a rate limit', async () => {
    const harness = createHarness([0]);
    const { candidates } = await loadCandidates(harness);
    const [failedIssue, allowedIssue] = candidates;
    const openPullRequestIssue = {
      ...failedIssue,
      isPr: true,
      url: 'https://github.com/user/repo/pull/900',
      closingIssueReferenceUrls: [failedIssue.url],
    };
    harness.issueRepository.getAllOpened.mockResolvedValue([
      openPullRequestIssue,
    ]);
    const relatedPullRequest = (number: number) => ({
      url: `https://github.com/user/repo/pull/${number}`,
      branchName: `branch-${number}`,
      createdAt: new Date('2020-01-01T00:00:00Z'),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      reviewDecision: null,
      ciStatusAvailability: 'AVAILABLE' as const,
    });
    harness.issueRepository.findRelatedOpenPRs.mockResolvedValue([
      relatedPullRequest(901),
      relatedPullRequest(902),
    ]);
    harness.issueRepository.closePullRequest.mockRejectedValue(
      rateLimitError('https://github.com/user/repo/pull/901'),
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase.run(parameters).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
    expect(harness.issueRepository.closePullRequest).toHaveBeenCalled();
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue]) => issue.url,
      ),
    ).toContain(allowedIssue.url);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedIssue.url),
      expect.any(Error),
    );
  });

  it('keeps moving the other disabled-story candidate to Icebox and surfaces the failure with its URL when one Icebox write hits a rate limit', async () => {
    const harness = createHarness([]);
    const { project, storyObject, candidates } = await loadCandidates(harness);
    const [failedIssue, otherIssue] = candidates;
    project.status.statuses.push({
      id: '3',
      name: ICEBOX_STATUS_NAME,
      color: 'GRAY',
      description: '',
    });
    storyObject.story.color = DISABLED_STORY_OPTION_COLOR;
    harness.issueRepository.updateStatus.mockImplementation(
      async (_project, issue, statusId) => {
        if (issue.url === failedIssue.url && statusId === '3') {
          throw rateLimitError(issue.url);
        }
      },
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase.run(parameters).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue, statusId]) => [issue.url, statusId],
      ),
    ).toContainEqual([otherIssue.url, '3']);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedIssue.url),
      expect.any(Error),
    );
  });

  it('keeps dispatching the other candidate and surfaces the failure with its URL when writing the agent designation label of one issue hits a rate limit', async () => {
    const harness = createHarness([0]);
    const { project, candidates } = await loadCandidates(harness);
    const [failedIssue, allowedIssue] = candidates;
    failedIssue.labels = [...failedIssue.labels, 'agent-x'];
    project.agent = {
      name: 'Agent',
      fieldId: 'agent-field',
      options: [
        {
          id: 'option-agent-x',
          name: 'agent-x',
          color: 'GRAY',
          description: '',
        },
      ],
    };
    harness.issueRepository.setIssueAgentField.mockImplementation(
      async (issueUrl: string) => {
        if (issueUrl === failedIssue.url) {
          throw rateLimitError(issueUrl);
        }
        return 'applied';
      },
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase
      .run({ ...parameters, agents: ['agent-x'] })
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      failedIssue.url,
    );
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue]) => issue.url,
      ),
    ).toContain(allowedIssue.url);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedIssue.url),
      expect.any(Error),
    );
  });
});
