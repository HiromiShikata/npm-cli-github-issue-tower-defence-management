import type {
  IssueComment,
  IssueCrossReference,
  IssueRepository,
  OpenPullRequestCiStatus,
  PullRequestCommit,
  PullRequestDetail,
  RelatedPullRequest,
} from '../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ConsoleProjectItemDetail } from '../domain/consoleProjectItemDetail';
import type {
  ConsoleProjectItemLocation,
  ConsoleProjectItemLocator,
} from './adapter-interface/consoleProjectItemLocator';
import {
  consoleProjectItemDetailRead,
  type ConsoleProjectItemContentRepository,
} from './consoleProjectItemDetailRead';

const location: ConsoleProjectItemLocation = {
  url: 'https://github.com/example/repository/issues/7',
  title: 'Cached title',
  labels: ['bug'],
  isPullRequest: false,
  updatedAt: new Date('2026-12-24T01:02:03.000Z'),
};

const issueState = {
  state: 'CLOSED',
  merged: false,
  isPullRequest: false,
  title: 'Read title',
  stateReason: 'NOT_PLANNED',
};

const pullRequestDetail: PullRequestDetail = {
  title: 'PR title',
  state: 'OPEN',
  merged: false,
  isDraft: false,
  additions: 3,
  deletions: 1,
  changedFiles: 1,
  headRefName: 'feature/detail',
  baseRefName: 'main',
  author: 'author',
  files: [
    {
      filename: 'src/example.ts',
      status: 'modified',
      additions: 3,
      deletions: 1,
      patch: '@@',
      rawUrl: 'https://github.com/example/repository/raw/main/src/example.ts',
    },
  ],
};

const pullRequestCommits: PullRequestCommit[] = [
  {
    sha: 'abc123',
    message: 'Commit message',
    author: 'commit-author',
    authoredAt: new Date('2026-12-23T00:00:00.000Z'),
  },
];

const pullRequestCiStatus: OpenPullRequestCiStatus = {
  url: 'https://github.com/example/repository/pull/8',
  branchName: 'feature/detail',
  createdAt: '2026-12-22T00:00:00.000Z',
  isDraft: false,
  isConflicted: false,
  mergeable: 'MERGEABLE',
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
};

const contentRepositoryOf = (
  overrides: Partial<ConsoleProjectItemContentRepository> = {},
): ConsoleProjectItemContentRepository => ({
  getIssueOrPullRequestBody: jest.fn().mockResolvedValue('Body'),
  getIssueOrPullRequestComments: jest.fn().mockResolvedValue([
    {
      id: 12,
      author: 'comment-author',
      body: 'Comment body',
      createdAt: new Date('2026-12-22T00:00:00.000Z'),
    } satisfies IssueComment,
  ]),
  getIssueOrPullRequestCrossReferences: jest.fn().mockResolvedValue([
    {
      referencedAt: new Date('2026-12-21T00:00:00.000Z'),
      source: {
        kind: 'pull_request',
        repositoryNameWithOwner: 'example/other',
        number: 9,
        title: 'Referenced PR',
        state: 'merged',
        stateReason: 'completed',
        url: 'https://github.com/example/other/pull/9',
      },
    } satisfies IssueCrossReference,
  ]),
  getIssueOrPullRequestState: jest.fn().mockResolvedValue(issueState),
  getPullRequestDetail: jest.fn().mockResolvedValue(pullRequestDetail),
  getPullRequestCommits: jest.fn().mockResolvedValue(pullRequestCommits),
  getPullRequestSummary: jest.fn().mockResolvedValue({
    title: 'PR title',
    body: 'PR body',
    additions: 3,
    deletions: 1,
    changedFiles: 1,
  }),
  findRelatedOpenPRs: jest.fn().mockResolvedValue([]),
  getOpenPullRequestCiStatus: jest.fn().mockResolvedValue(pullRequestCiStatus),
  ...overrides,
});

const locatorOf = (
  result: Awaited<ReturnType<ConsoleProjectItemLocator['locate']>>,
): ConsoleProjectItemLocator => ({
  locate: jest.fn().mockResolvedValue(result),
});

describe('consoleProjectItemDetailRead', () => {
  it('reads issue detail through the core repository and maps every field', async () => {
    const relatedPullRequest: RelatedPullRequest = {
      url: 'https://github.com/example/repository/pull/8',
      branchName: 'feature/detail',
      createdAt: new Date('2026-12-22T00:00:00.000Z'),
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
    };
    const findRelatedOpenPRs = jest
      .fn()
      .mockResolvedValue([relatedPullRequest]);
    const contentRepository = contentRepositoryOf({ findRelatedOpenPRs });
    const read = consoleProjectItemDetailRead({
      projectItemLocator: locatorOf({ kind: 'found', location }),
      resolveContentRepository: jest.fn().mockReturnValue(contentRepository),
    });

    const result = await read('example', 'item-7');

    const expected: ConsoleProjectItemDetail = {
      projectItemId: 'item-7',
      url: location.url,
      title: 'Read title',
      body: 'Body',
      labels: ['bug'],
      state: 'closed',
      stateReason: 'not_planned',
      comments: [
        {
          commentId: '12',
          author: 'comment-author',
          body: 'Comment body',
          createdAt: new Date('2026-12-22T00:00:00.000Z'),
        },
      ],
      crossReferences: [
        {
          referencedAt: new Date('2026-12-21T00:00:00.000Z'),
          source: {
            kind: 'PullRequest',
            repositoryNameWithOwner: 'example/other',
            number: 9,
            title: 'Referenced PR',
            state: 'merged',
            stateReason: 'completed',
            url: 'https://github.com/example/other/pull/9',
          },
        },
      ],
      pullRequest: null,
      relatedPullRequests: [
        {
          url: relatedPullRequest.url,
          branchName: 'feature/detail',
          createdAt: relatedPullRequest.createdAt,
          isDraft: false,
          isResolvedAllReviewComments: true,
          isCiStatusAvailable: true,
          mergeStatus: {
            isConflicted: false,
            mergeableStatus: 'MERGEABLE',
            isPassedAllCiJob: true,
            isCiStateSuccess: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
          },
          summary: {
            title: 'PR title',
            body: 'PR body',
            additions: 3,
            deletions: 1,
            changedFiles: 1,
          },
          files: [
            {
              path: 'src/example.ts',
              additions: 3,
              deletions: 1,
              status: 'modified',
              patch: '@@',
              rawUrl:
                'https://github.com/example/repository/raw/main/src/example.ts',
            },
          ],
          commits: pullRequestCommits,
        },
      ],
      updatedAt: location.updatedAt,
    };

    await expect(result).resolves.toEqual({ kind: 'found', detail: expected });
    expect(findRelatedOpenPRs).toHaveBeenCalledWith(location.url, {
      includeCiStatusUnavailable: true,
    });
  });

  it('reads pull request content, uses CI status, and skips related PR lookup', async () => {
    const getIssueOrPullRequestState = jest.fn().mockResolvedValue({
      ...issueState,
      state: 'OPEN',
      merged: true,
      isPullRequest: true,
      title: 'Merged PR',
      stateReason: 'REOPENED',
    });
    const findRelatedOpenPRs = jest.fn();
    const getOpenPullRequestCiStatus = jest.fn().mockResolvedValue(null);
    const contentRepository = contentRepositoryOf({
      getIssueOrPullRequestState,
      findRelatedOpenPRs,
      getOpenPullRequestCiStatus,
    });
    const pullRequestLocation: ConsoleProjectItemLocation = {
      ...location,
      isPullRequest: true,
    };
    const read = consoleProjectItemDetailRead({
      projectItemLocator: locatorOf({
        kind: 'found',
        location: pullRequestLocation,
      }),
      resolveContentRepository: jest.fn().mockReturnValue(contentRepository),
    });

    await expect(read('example', 'item-7')).resolves.toMatchObject({
      kind: 'found',
      detail: {
        projectItemId: 'item-7',
        title: 'Merged PR',
        state: 'merged',
        stateReason: null,
        pullRequest: {
          mergeStatus: null,
          files: [
            {
              path: 'src/example.ts',
              additions: 3,
              deletions: 1,
              status: 'modified',
              patch: '@@',
              rawUrl:
                'https://github.com/example/repository/raw/main/src/example.ts',
            },
          ],
          commits: pullRequestCommits,
        },
        relatedPullRequests: [],
      },
    });
    expect(findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(getOpenPullRequestCiStatus).toHaveBeenCalledWith(location.url);
  });

  it('returns locator outcomes and propagates missing pull request detail errors', async () => {
    const outcomes: Array<
      { kind: 'unknownProject' } | { kind: 'unknownItem' }
    > = [{ kind: 'unknownProject' }, { kind: 'unknownItem' }];
    for (const outcome of outcomes) {
      await expect(
        consoleProjectItemDetailRead({
          projectItemLocator: locatorOf(outcome),
          resolveContentRepository: jest.fn(),
        })('example', 'item-7'),
      ).resolves.toEqual(outcome);
    }

    const contentRepository = contentRepositoryOf({
      getPullRequestDetail: jest.fn().mockResolvedValue(null),
    });
    const read = consoleProjectItemDetailRead({
      projectItemLocator: locatorOf({
        kind: 'found',
        location: { ...location, isPullRequest: true },
      }),
      resolveContentRepository: jest.fn().mockReturnValue(contentRepository),
    });

    await expect(read('example', 'item-7')).rejects.toThrow(location.url);
  });
});
