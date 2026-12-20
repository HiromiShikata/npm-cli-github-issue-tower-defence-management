import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type {
  IssueRepository,
  RelatedPullRequest,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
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
        'https://github.com/o/r/issues/1': [
          'https://github.com/o/r/pull/9',
        ],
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
        'https://github.com/o/r/issues/1': [
          'https://github.com/o/r/pull/9',
        ],
        'https://github.com/o/r/issues/2': [
          'https://github.com/o/r/pull/9',
        ],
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
    expect(newRelatedPullRequestUrlsToWarm(current, previous)).toEqual(expected);
  });

  it('looks up only changed open tasks and carries unchanged related PR URLs forward', async () => {
    const taskUrl = 'https://github.com/o/r/issues/1';
    const changedUrl = 'https://github.com/o/r/issues/2';
    const closedUrl = 'https://github.com/o/r/issues/3';
    const pullRequestUrl = 'https://github.com/o/r/pull/9';
    const repository = mock<IssueRepository>();
    repository.findRelatedOpenPRs.mockImplementation(async (url) => [
      relatedPullRequest(`${url}/pull/changed`),
    ]);

    const result = await warmConsoleRelatedOpenPullRequests(
      [
        task(taskUrl, 'unchanged'),
        task(changedUrl, 'changed'),
        task(closedUrl, 'closed', { isPr: false, isClosed: true }),
      ],
      repository,
      {
        [taskUrl]: {
          body: 'unchanged',
          relatedOpenPullRequestUrls: [pullRequestUrl],
        },
        [changedUrl]: { body: 'old', relatedOpenPullRequestUrls: [] },
        [closedUrl]: { body: 'old', relatedOpenPullRequestUrls: [] },
      },
    );

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(1);
    expect(repository.findRelatedOpenPRs).toHaveBeenCalledWith(changedUrl);
    expect(result).toEqual({
      [taskUrl]: [pullRequestUrl],
      [changedUrl]: [`${changedUrl}/pull/changed`],
    });
  });

  it('looks up every open non-PR task on the first build and never looks up PR items', async () => {
    const firstTaskUrl = 'https://github.com/o/r/issues/11';
    const secondTaskUrl = 'https://github.com/o/r/issues/12';
    const pullRequestUrl = 'https://github.com/o/r/pull/13';
    const repository = mock<IssueRepository>();
    repository.findRelatedOpenPRs.mockImplementation(async (url) => [
      relatedPullRequest(`${url}/related`),
    ]);

    const result = await warmConsoleRelatedOpenPullRequests(
      [
        task(firstTaskUrl, 'one'),
        task(secondTaskUrl, 'two'),
        task(pullRequestUrl, 'PR', { isPr: true, isClosed: false }),
      ],
      repository,
    );

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(2);
    expect(repository.findRelatedOpenPRs).toHaveBeenNthCalledWith(
      1,
      firstTaskUrl,
    );
    expect(repository.findRelatedOpenPRs).toHaveBeenNthCalledWith(
      2,
      secondTaskUrl,
    );
    expect(result).toEqual({
      [firstTaskUrl]: [`${firstTaskUrl}/related`],
      [secondTaskUrl]: [`${secondTaskUrl}/related`],
    });
  });

  it('looks up remaining changed tasks and rejects with every lookup failure', async () => {
    const firstTaskUrl = 'https://github.com/o/r/issues/21';
    const secondTaskUrl = 'https://github.com/o/r/issues/22';
    const firstError = new Error('first lookup failed');
    const secondError = new Error('second lookup failed');
    const repository = mock<IssueRepository>();
    repository.findRelatedOpenPRs
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError);

    const lookup = warmConsoleRelatedOpenPullRequests(
      [task(firstTaskUrl, 'one'), task(secondTaskUrl, 'two')],
      repository,
    );

    await expect(lookup).rejects.toThrow(
      new RegExp(`${firstTaskUrl}|${secondTaskUrl}`),
    );
    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(2);
    expect(repository.findRelatedOpenPRs).toHaveBeenNthCalledWith(
      1,
      firstTaskUrl,
    );
    expect(repository.findRelatedOpenPRs).toHaveBeenNthCalledWith(
      2,
      secondTaskUrl,
    );
  });

  it('rejects with an AggregateError containing each lookup failure and task URL', async () => {
    const firstTaskUrl = 'https://github.com/o/r/issues/31';
    const secondTaskUrl = 'https://github.com/o/r/issues/32';
    const firstError = new Error('first lookup failed');
    const secondError = new Error('second lookup failed');
    const repository = mock<IssueRepository>();
    repository.findRelatedOpenPRs
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError);

    const lookup = warmConsoleRelatedOpenPullRequests(
      [task(firstTaskUrl, 'one'), task(secondTaskUrl, 'two')],
      repository,
    );

    try {
      await lookup;
      fail('Expected warmConsoleRelatedOpenPullRequests to reject');
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError);
      if (!(error instanceof AggregateError)) {
        return;
      }
      expect(error.errors).toEqual([firstError, secondError]);
      expect(error.errors[0]).toBe(firstError);
      expect(error.errors[1]).toBe(secondError);
      expect(error.message).toContain(firstTaskUrl);
      expect(error.message).toContain(secondTaskUrl);
    }
  });
});
