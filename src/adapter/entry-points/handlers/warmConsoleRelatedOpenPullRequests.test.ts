import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type {
  IssueRepository,
  RelatedPullRequest,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  emptyRelatedPullRequestProbeState,
  newRelatedPullRequestUrlsToWarm,
  warmConsoleRelatedOpenPullRequests,
} from './warmConsoleRelatedOpenPullRequests';

type WarmIssue = Pick<Issue, 'url' | 'isPr' | 'isClosed' | 'body'>;

const task = (
  url: string,
  body: string,
  options: Pick<WarmIssue, 'isPr' | 'isClosed'> = {
    isPr: false,
    isClosed: false,
  },
): WarmIssue => ({ url, body, ...options });

const relatedPullRequest = (url: string): RelatedPullRequest => ({
  url,
  branchName: 'feature',
  createdAt: new Date('2026-12-19T00:00:00Z'),
  isDraft: false,
  isConflicted: false,
  mergeable: 'MERGEABLE',
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isResolvedAllReviewComments: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
  reviewDecision: null,
  ciStatusAvailability: 'AVAILABLE',
});

describe('warmConsoleRelatedOpenPullRequests', () => {
  it.each([
    {
      name: 'returns no URLs for an empty current map',
      current: {},
      previous: {},
      expected: [],
    },
    {
      name: 'excludes a URL present in the previous build',
      current: {
        'https://github.com/o/r/issues/1': ['https://github.com/o/r/pull/9'],
      },
      previous: {
        'https://github.com/o/r/issues/1': {
          body: 'unchanged',
          relatedOpenPullRequestUrls: ['https://github.com/o/r/pull/9'],
        },
      },
      expected: [],
    },
    {
      name: 'includes a current URL only once when two tasks list it',
      current: {
        'https://github.com/o/r/issues/1': ['https://github.com/o/r/pull/9'],
        'https://github.com/o/r/issues/2': ['https://github.com/o/r/pull/9'],
      },
      previous: {},
      expected: ['https://github.com/o/r/pull/9'],
    },
    {
      name: 'returns all distinct current URLs in first-seen order',
      current: {
        'https://github.com/o/r/issues/1': [
          'https://github.com/o/r/pull/9',
          'https://github.com/o/r/pull/10',
        ],
        'https://github.com/o/r/issues/2': [
          'https://github.com/o/r/pull/10',
          'https://github.com/o/r/pull/11',
        ],
      },
      previous: {},
      expected: [
        'https://github.com/o/r/pull/9',
        'https://github.com/o/r/pull/10',
        'https://github.com/o/r/pull/11',
      ],
    },
  ])('$name', ({ current, previous, expected }) => {
    expect(newRelatedPullRequestUrlsToWarm(current, previous)).toEqual(
      expected,
    );
  });

  const timelineProbe = (etag: string) => ({
    etag,
    lastPage: 1,
    lastPageEtag: etag,
    lastPageItemCount: 2,
  });
  const pullRequestProbe = (state = 'open', headSha = 'abc') => ({
    pullsEtag: '"pulls"',
    state,
    headSha,
    checksEtag: '"checks"',
    statusEtag: '"status"',
  });
  const warm = (
    repository: ReturnType<typeof mock<IssueRepository>>,
    input: Partial<Parameters<typeof warmConsoleRelatedOpenPullRequests>[0]> & {
      issues: WarmIssue[];
    },
    reportFailure: jest.Mock<void, [string]> = jest.fn<void, [string]>(),
  ) =>
    warmConsoleRelatedOpenPullRequests({
      repository,
      previousBuild: {},
      previousProbeState: emptyRelatedPullRequestProbeState(),
      reportFailure,
      ...input,
    });

  it('keeps one failing task from aborting the run and reports it with its URL and error', async () => {
    const failingUrl = 'https://github.com/o/r/issues/1';
    const healthyUrl = 'https://github.com/o/r/issues/2';
    const previousUrl = 'https://github.com/o/r/pull/7';
    const repository = mock<IssueRepository>();
    repository.probeIssueTimeline.mockResolvedValue({
      changed: true,
      probe: timelineProbe('"new"'),
    });
    repository.probePullRequest.mockResolvedValue({
      changed: false,
      probe: pullRequestProbe(),
    });
    repository.findRelatedOpenPRs.mockImplementation(async (url) => {
      if (url === failingUrl) throw new Error('GraphQL 502');
      return [relatedPullRequest('https://github.com/o/r/pull/9')];
    });
    const reportFailure = jest.fn<void, [string]>();

    const result = await warm(
      repository,
      {
        issues: [task(failingUrl, 'a'), task(healthyUrl, 'b')],
        previousBuild: {
          [failingUrl]: {
            body: 'old',
            relatedOpenPullRequestUrls: [previousUrl],
          },
        },
      },
      reportFailure,
    );

    expect(result.relatedOpenPullRequestUrlsByIssueUrl).toEqual({
      [failingUrl]: [previousUrl],
      [healthyUrl]: ['https://github.com/o/r/pull/9'],
    });
    expect(result.lookupFailureCount).toBe(1);
    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect(reportFailure.mock.calls[0][0]).toContain(failingUrl);
    expect(reportFailure.mock.calls[0][0]).toContain('GraphQL 502');
    expect(Object.keys(result.probeState.timelineByIssueUrl)).toEqual([
      healthyUrl,
    ]);
  });

  it('does not look up a task whose timeline probe reports no change', async () => {
    const taskUrl = 'https://github.com/o/r/issues/1';
    const pullRequestUrl = 'https://github.com/o/r/pull/9';
    const repository = mock<IssueRepository>();
    repository.probeIssueTimeline.mockResolvedValue({
      changed: false,
      probe: timelineProbe('"same"'),
    });
    repository.probePullRequest.mockResolvedValue({
      changed: false,
      probe: pullRequestProbe(),
    });

    const result = await warm(repository, {
      issues: [task(taskUrl, 'same')],
      previousBuild: {
        [taskUrl]: {
          body: 'same',
          relatedOpenPullRequestUrls: [pullRequestUrl],
        },
      },
      previousProbeState: {
        timelineByIssueUrl: { [taskUrl]: timelineProbe('"same"') },
        pullRequestByUrl: { [pullRequestUrl]: pullRequestProbe() },
      },
    });

    expect(repository.findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(result.relatedOpenPullRequestUrlsByIssueUrl).toEqual({
      [taskUrl]: [pullRequestUrl],
    });
    expect(result.changedPullRequestUrls).toEqual([]);
  });

  it('refreshes an unchanged-body task whose timeline probe reports a new cross-reference, bypassing the lookup cache', async () => {
    const taskUrl = 'https://github.com/o/r/issues/1';
    const repository = mock<IssueRepository>();
    repository.probeIssueTimeline.mockResolvedValue({
      changed: true,
      probe: timelineProbe('"new"'),
    });
    repository.findRelatedOpenPRs.mockResolvedValue([
      relatedPullRequest('https://github.com/o/r/pull/10'),
    ]);

    const result = await warm(repository, {
      issues: [task(taskUrl, 'same')],
      previousBuild: {
        [taskUrl]: { body: 'same', relatedOpenPullRequestUrls: [] },
      },
      previousProbeState: {
        timelineByIssueUrl: { [taskUrl]: timelineProbe('"old"') },
        pullRequestByUrl: {},
      },
    });

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledWith(taskUrl, {
      bypassCache: true,
    });
    expect(result.relatedOpenPullRequestUrlsByIssueUrl).toEqual({
      [taskUrl]: ['https://github.com/o/r/pull/10'],
    });
    expect(result.probeState.timelineByIssueUrl[taskUrl]).toEqual(
      timelineProbe('"new"'),
    );
  });

  it('looks up a task again when a known related pull request is merged, and drops it', async () => {
    const taskUrl = 'https://github.com/o/r/issues/1';
    const pullRequestUrl = 'https://github.com/o/r/pull/9';
    const repository = mock<IssueRepository>();
    repository.probeIssueTimeline.mockResolvedValue({
      changed: false,
      probe: timelineProbe('"same"'),
    });
    repository.probePullRequest.mockResolvedValue({
      changed: true,
      probe: pullRequestProbe('closed'),
    });
    repository.findRelatedOpenPRs.mockResolvedValue([]);

    const result = await warm(repository, {
      issues: [task(taskUrl, 'same')],
      previousBuild: {
        [taskUrl]: {
          body: 'same',
          relatedOpenPullRequestUrls: [pullRequestUrl],
        },
      },
      previousProbeState: {
        timelineByIssueUrl: { [taskUrl]: timelineProbe('"same"') },
        pullRequestByUrl: { [pullRequestUrl]: pullRequestProbe() },
      },
    });

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(1);
    expect(result.relatedOpenPullRequestUrlsByIssueUrl).toEqual({
      [taskUrl]: [],
    });
    expect(result.changedPullRequestUrls).toEqual([]);
  });

  it('reports a changed related pull request that stays listed, so its files, commits and checks are fetched again', async () => {
    const taskUrl = 'https://github.com/o/r/issues/1';
    const pullRequestUrl = 'https://github.com/o/r/pull/9';
    const repository = mock<IssueRepository>();
    repository.probeIssueTimeline.mockResolvedValue({
      changed: false,
      probe: timelineProbe('"same"'),
    });
    repository.probePullRequest.mockResolvedValue({
      changed: true,
      probe: pullRequestProbe('open', 'def'),
    });
    repository.findRelatedOpenPRs.mockResolvedValue([
      relatedPullRequest(pullRequestUrl),
    ]);

    const result = await warm(repository, {
      issues: [task(taskUrl, 'same')],
      previousBuild: {
        [taskUrl]: {
          body: 'same',
          relatedOpenPullRequestUrls: [pullRequestUrl],
        },
      },
      previousProbeState: {
        timelineByIssueUrl: { [taskUrl]: timelineProbe('"same"') },
        pullRequestByUrl: { [pullRequestUrl]: pullRequestProbe() },
      },
    });

    expect(result.changedPullRequestUrls).toEqual([pullRequestUrl]);
  });

  it('treats a failing probe as a change so the lookup still runs', async () => {
    const taskUrl = 'https://github.com/o/r/issues/1';
    const repository = mock<IssueRepository>();
    repository.probeIssueTimeline.mockRejectedValue(new Error('network'));
    repository.findRelatedOpenPRs.mockResolvedValue([
      relatedPullRequest('https://github.com/o/r/pull/11'),
    ]);
    const reportFailure = jest.fn<void, [string]>();

    const result = await warm(
      repository,
      {
        issues: [task(taskUrl, 'same')],
        previousBuild: {
          [taskUrl]: { body: 'same', relatedOpenPullRequestUrls: [] },
        },
        previousProbeState: {
          timelineByIssueUrl: { [taskUrl]: timelineProbe('"old"') },
          pullRequestByUrl: {},
        },
      },
      reportFailure,
    );

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(1);
    expect(result.relatedOpenPullRequestUrlsByIssueUrl).toEqual({
      [taskUrl]: ['https://github.com/o/r/pull/11'],
    });
    expect(reportFailure).toHaveBeenCalledWith(
      expect.stringContaining(taskUrl),
    );
  });

  it('stores no probe for a task whose lookup failed, so the next build looks it up again', async () => {
    const taskUrl = 'https://github.com/o/r/issues/1';
    const repository = mock<IssueRepository>();
    repository.probeIssueTimeline.mockResolvedValue({
      changed: true,
      probe: timelineProbe('"new"'),
    });
    repository.findRelatedOpenPRs.mockRejectedValue(new Error('timeout'));

    const result = await warm(repository, {
      issues: [task(taskUrl, 'same')],
      previousBuild: {},
    });

    expect(result.lookupFailureCount).toBe(1);
    expect(result.relatedOpenPullRequestUrlsByIssueUrl).toEqual({
      [taskUrl]: [],
    });
    expect(result.probeState.timelineByIssueUrl).toEqual({});
  });
});
