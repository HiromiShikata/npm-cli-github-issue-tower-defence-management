import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { RelatedPullRequest } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  RELATED_PULL_REQUEST_FULL_LOOKUP_INTERVAL_MS,
  RELATED_PULL_REQUEST_SEARCH_OVERLAP_MS,
  relatedPullRequestItemsToWarm,
  warmConsoleRelatedOpenPullRequests,
} from './warmConsoleRelatedOpenPullRequests';
import type {
  PreviousConsoleRelatedPullRequestRecord,
  RelatedPullRequestBuildState,
} from './warmConsoleRelatedOpenPullRequests';

type WarmIssue = Pick<Issue, 'url' | 'isPr' | 'isClosed' | 'body'> &
  Partial<Pick<Issue, 'commentCount' | 'lastCommentId'>>;

const now = new Date('2026-12-20T12:00:00.000Z');
const issueUrl = (number: number): string =>
  `https://github.com/owner/repo/issues/${number}`;
const pullRequestUrl = (number: number): string =>
  `https://github.com/owner/repo/pull/${number}`;
const task = (
  number: number,
  options: Partial<Omit<WarmIssue, 'url'>> = {},
): WarmIssue => ({
  url: issueUrl(number),
  isPr: false,
  isClosed: false,
  body: `body-${number}`,
  ...options,
});
const previous = (
  body: string,
  relatedOpenPullRequestUrls: string[] = [],
  options: Partial<
    Pick<
      PreviousConsoleRelatedPullRequestRecord,
      'commentCount' | 'lastCommentId'
    >
  > = {},
): PreviousConsoleRelatedPullRequestRecord => ({
  body,
  commentCount: 0,
  lastCommentId: null,
  relatedOpenPullRequestUrls,
  ...options,
});
const buildState = (
  lastFullLookupAt: Date,
  pendingIssueUrls: string[] = [],
): RelatedPullRequestBuildState => ({
  searchedAt: '2026-12-20T11:00:00.000Z',
  lastFullLookupAt: lastFullLookupAt.toISOString(),
  pendingIssueUrls,
});
const repositoryFor = () => {
  const repository =
    mock<
      Pick<
        IssueRepository,
        'findRelatedOpenPRs' | 'findPullRequestsUpdatedSince'
      >
    >();
  repository.findPullRequestsUpdatedSince.mockResolvedValue([]);
  return repository;
};

describe('warmConsoleRelatedOpenPullRequests', () => {
  it('looks up every open task on the first build and initializes both timestamps', async () => {
    const repository = repositoryFor();
    repository.findRelatedOpenPRs.mockResolvedValue([]);
    const result = await warmConsoleRelatedOpenPullRequests({
      issues: [task(1), task(2, { isClosed: true }), task(3, { isPr: true })],
      repository,
      previousBuild: {},
      previousState: null,
      now,
    });

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(1);
    expect(repository.findRelatedOpenPRs).toHaveBeenCalledWith(issueUrl(1), {
      bypassCache: true,
    });
    expect(repository.findPullRequestsUpdatedSince).not.toHaveBeenCalled();
    expect(result).toEqual({
      relatedOpenPullRequestUrlsByIssueUrl: { [issueUrl(1)]: [] },
      updatedOpenPullRequestUrls: [],
      lookupFailedIssueUrls: [],
      lookedUpIssueCount: 1,
      buildState: {
        searchedAt: now.toISOString(),
        lastFullLookupAt: now.toISOString(),
        pendingIssueUrls: [],
      },
    });
  });

  it('searches once and keeps all records when nothing changed during the incremental window', async () => {
    const repository = repositoryFor();
    const records = {
      [issueUrl(1)]: previous('body-1', [pullRequestUrl(7)]),
      [issueUrl(2)]: previous('body-2', [pullRequestUrl(8)]),
    };
    repository.findPullRequestsUpdatedSince.mockResolvedValue([]);
    const result = await warmConsoleRelatedOpenPullRequests({
      issues: [task(1), task(2)],
      repository,
      previousBuild: records,
      previousState: buildState(new Date('2026-12-20T01:00:00.000Z')),
      now,
    });

    expect(repository.findPullRequestsUpdatedSince).toHaveBeenCalledTimes(1);
    expect(repository.findPullRequestsUpdatedSince).toHaveBeenCalledWith(
      ['owner'],
      new Date(
        new Date('2026-12-20T11:00:00.000Z').getTime() -
          RELATED_PULL_REQUEST_SEARCH_OVERLAP_MS,
      ),
    );
    expect(repository.findRelatedOpenPRs).not.toHaveBeenCalled();
    expect(result).toEqual({
      relatedOpenPullRequestUrlsByIssueUrl: {
        [issueUrl(1)]: [pullRequestUrl(7)],
        [issueUrl(2)]: [pullRequestUrl(8)],
      },
      updatedOpenPullRequestUrls: [],
      lookupFailedIssueUrls: [],
      lookedUpIssueCount: 0,
      buildState: {
        searchedAt: now.toISOString(),
        lastFullLookupAt: '2026-12-20T01:00:00.000Z',
        pendingIssueUrls: [],
      },
    });
  });

  const changedTaskCases: {
    name: string;
    issue: WarmIssue;
    previousBuild: Record<string, PreviousConsoleRelatedPullRequestRecord>;
  }[] = [
    { name: 'missing record', issue: task(1), previousBuild: {} },
    {
      name: 'body change',
      issue: task(1, { body: 'new' }),
      previousBuild: { [issueUrl(1)]: previous('old') },
    },
    {
      name: 'comment count change',
      issue: task(1, { commentCount: 2 }),
      previousBuild: {
        [issueUrl(1)]: previous('body-1', [], { commentCount: 1 }),
      },
    },
    {
      name: 'last comment change',
      issue: task(1, { lastCommentId: 2 }),
      previousBuild: {
        [issueUrl(1)]: previous('body-1', [], { lastCommentId: 1 }),
      },
    },
  ];

  it.each(changedTaskCases)(
    'looks up a task again for $name',
    async ({ issue, previousBuild }) => {
      const repository = repositoryFor();
      repository.findRelatedOpenPRs.mockResolvedValue([]);
      const result = await warmConsoleRelatedOpenPullRequests({
        issues: [issue],
        repository,
        previousBuild,
        previousState: buildState(new Date('2026-12-20T01:00:00.000Z')),
        now,
      });

      expect(repository.findRelatedOpenPRs).toHaveBeenCalledWith(issueUrl(1), {
        bypassCache: true,
      });
      expect(result.lookedUpIssueCount).toBe(1);
    },
  );

  it('looks up only tasks mentioned by a newly updated pull request', async () => {
    const repository = repositoryFor();
    repository.findPullRequestsUpdatedSince.mockResolvedValue([
      {
        url: pullRequestUrl(10),
        isOpen: true,
        updatedAt: now,
        body: 'Ref https://github.com/owner/repo/issues/1',
      },
    ]);
    const relatedPullRequest = mock<RelatedPullRequest>();
    relatedPullRequest.url = pullRequestUrl(10);
    repository.findRelatedOpenPRs.mockResolvedValue([relatedPullRequest]);
    const result = await warmConsoleRelatedOpenPullRequests({
      issues: [task(1), task(2)],
      repository,
      previousBuild: {
        [issueUrl(1)]: previous('body-1'),
        [issueUrl(2)]: previous('body-2'),
      },
      previousState: buildState(new Date('2026-12-20T01:00:00.000Z')),
      now,
    });

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(1);
    expect(repository.findRelatedOpenPRs).toHaveBeenCalledWith(issueUrl(1), {
      bypassCache: true,
    });
    expect(result.relatedOpenPullRequestUrlsByIssueUrl[issueUrl(1)]).toEqual([
      pullRequestUrl(10),
    ]);
    expect(result.updatedOpenPullRequestUrls).toEqual([pullRequestUrl(10)]);
  });

  it('refreshes a task when a previous related pull request is closed and reports only open updated pull requests', async () => {
    const repository = repositoryFor();
    const closedUrl = pullRequestUrl(20);
    const openUrl = pullRequestUrl(21);
    repository.findPullRequestsUpdatedSince.mockResolvedValue([
      { url: closedUrl, isOpen: false, updatedAt: now, body: null },
      { url: openUrl, isOpen: true, updatedAt: now, body: null },
    ]);
    repository.findRelatedOpenPRs.mockResolvedValue([]);
    const result = await warmConsoleRelatedOpenPullRequests({
      issues: [task(1)],
      repository,
      previousBuild: { [issueUrl(1)]: previous('body-1', [closedUrl]) },
      previousState: buildState(new Date('2026-12-20T01:00:00.000Z')),
      now,
    });

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledWith(issueUrl(1), {
      bypassCache: true,
    });
    expect(result.relatedOpenPullRequestUrlsByIssueUrl[issueUrl(1)]).toEqual(
      [],
    );
    expect(result.updatedOpenPullRequestUrls).toEqual([openUrl]);
  });

  it('contains one lookup failure, preserves its record, and schedules it for the next build', async () => {
    const repository = repositoryFor();
    const failedUrl = issueUrl(1);
    repository.findRelatedOpenPRs.mockImplementation(async (url) => {
      if (url === failedUrl) throw new Error('GraphQL 502');
      return [];
    });
    const reportFailure = jest.fn<void, [string]>();
    const result = await warmConsoleRelatedOpenPullRequests({
      issues: [task(1), task(2)],
      repository,
      previousBuild: {
        [failedUrl]: previous('body-1', [pullRequestUrl(7)]),
        [issueUrl(2)]: previous('body-2'),
      },
      previousState: buildState(new Date('2026-12-20T01:00:00.000Z'), [
        failedUrl,
      ]),
      now,
      reportFailure,
    });

    expect(result.relatedOpenPullRequestUrlsByIssueUrl).toEqual({
      [failedUrl]: [pullRequestUrl(7)],
      [issueUrl(2)]: [],
    });
    expect(result.lookupFailedIssueUrls).toEqual([failedUrl]);
    expect(result.buildState.pendingIssueUrls).toEqual([failedUrl]);
    expect(reportFailure.mock.calls[0][0]).toEqual(
      expect.stringContaining(failedUrl),
    );
    expect(reportFailure.mock.calls[0][0]).toEqual(
      expect.stringContaining('GraphQL 502'),
    );
    repository.findRelatedOpenPRs.mockClear();
    repository.findRelatedOpenPRs.mockResolvedValue([]);
    await warmConsoleRelatedOpenPullRequests({
      issues: [task(1)],
      repository,
      previousBuild: { [failedUrl]: previous('body-1', [pullRequestUrl(7)]) },
      previousState: result.buildState,
      now,
    });
    expect(repository.findRelatedOpenPRs).toHaveBeenCalledWith(failedUrl, {
      bypassCache: true,
    });
  });

  it('falls back to a full lookup when the incremental search fails', async () => {
    const repository = repositoryFor();
    repository.findPullRequestsUpdatedSince.mockRejectedValue(
      new Error('search unavailable'),
    );
    repository.findRelatedOpenPRs.mockResolvedValue([]);
    const reportFailure = jest.fn<void, [string]>();
    const result = await warmConsoleRelatedOpenPullRequests({
      issues: [task(1), task(2)],
      repository,
      previousBuild: {
        [issueUrl(1)]: previous('body-1'),
        [issueUrl(2)]: previous('body-2'),
      },
      previousState: buildState(new Date('2026-12-20T01:00:00.000Z')),
      now,
      reportFailure,
    });

    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(2);
    expect(result.buildState.lastFullLookupAt).toBe(now.toISOString());
    expect(reportFailure.mock.calls[0][0]).toEqual(
      expect.stringContaining('search unavailable'),
    );
  });

  it('performs a full lookup without searching when the full lookup interval has elapsed', async () => {
    const repository = repositoryFor();
    repository.findRelatedOpenPRs.mockResolvedValue([]);
    await warmConsoleRelatedOpenPullRequests({
      issues: [task(1), task(2)],
      repository,
      previousBuild: {
        [issueUrl(1)]: previous('body-1'),
        [issueUrl(2)]: previous('body-2'),
      },
      previousState: buildState(
        new Date(now.getTime() - RELATED_PULL_REQUEST_FULL_LOOKUP_INTERVAL_MS),
      ),
      now,
    });

    expect(repository.findPullRequestsUpdatedSince).not.toHaveBeenCalled();
    expect(repository.findRelatedOpenPRs).toHaveBeenCalledTimes(2);
  });
});

describe('relatedPullRequestItemsToWarm', () => {
  const cases = [
    {
      name: 'reuses files and commits for a known unchanged pull request',
      input: {
        relatedOpenPullRequestUrlsByIssueUrl: {
          [issueUrl(1)]: [pullRequestUrl(7)],
        },
        previousBuild: {
          [issueUrl(1)]: previous('body-1', [pullRequestUrl(7)]),
        },
        updatedOpenPullRequestUrls: [],
        previousPullRequestInfoByUrl: {
          [pullRequestUrl(7)]: { files: ['file.ts'], commits: ['commit-1'] },
        },
      },
      expected: [
        {
          url: pullRequestUrl(7),
          isPr: true,
          isClosed: false,
          unchangedFilesAndCommits: {
            files: ['file.ts'],
            commits: ['commit-1'],
          },
        },
      ],
    },
    {
      name: 'does not reuse files and commits for a new pull request',
      input: {
        relatedOpenPullRequestUrlsByIssueUrl: {
          [issueUrl(1)]: [pullRequestUrl(7)],
        },
        previousBuild: {},
        updatedOpenPullRequestUrls: [],
        previousPullRequestInfoByUrl: {
          [pullRequestUrl(7)]: { files: ['file.ts'], commits: ['commit-1'] },
        },
      },
      expected: [{ url: pullRequestUrl(7), isPr: true, isClosed: false }],
    },
    {
      name: 'does not reuse files and commits for an updated pull request',
      input: {
        relatedOpenPullRequestUrlsByIssueUrl: {
          [issueUrl(1)]: [pullRequestUrl(7)],
        },
        previousBuild: {
          [issueUrl(1)]: previous('body-1', [pullRequestUrl(7)]),
        },
        updatedOpenPullRequestUrls: [pullRequestUrl(7)],
        previousPullRequestInfoByUrl: {
          [pullRequestUrl(7)]: { files: ['file.ts'], commits: ['commit-1'] },
        },
      },
      expected: [{ url: pullRequestUrl(7), isPr: true, isClosed: false }],
    },
    {
      name: 'does not reuse when previous files or commits are unavailable',
      input: {
        relatedOpenPullRequestUrlsByIssueUrl: {
          [issueUrl(1)]: [pullRequestUrl(7), pullRequestUrl(8)],
        },
        previousBuild: {
          [issueUrl(1)]: previous('body-1', [
            pullRequestUrl(7),
            pullRequestUrl(8),
          ]),
        },
        updatedOpenPullRequestUrls: [],
        previousPullRequestInfoByUrl: {
          [pullRequestUrl(7)]: { files: null, commits: ['commit-1'] },
          [pullRequestUrl(8)]: { files: ['file.ts'], commits: undefined },
        },
      },
      expected: [
        { url: pullRequestUrl(7), isPr: true, isClosed: false },
        { url: pullRequestUrl(8), isPr: true, isClosed: false },
      ],
      strict: true,
    },
    {
      name: 'deduplicates pull requests related to multiple tasks and returns none when absent',
      input: {
        relatedOpenPullRequestUrlsByIssueUrl: {
          [issueUrl(1)]: [pullRequestUrl(7)],
          [issueUrl(2)]: [pullRequestUrl(7)],
        },
        previousBuild: {},
        updatedOpenPullRequestUrls: [],
        previousPullRequestInfoByUrl: {},
      },
      expected: [{ url: pullRequestUrl(7), isPr: true, isClosed: false }],
    },
    {
      name: 'returns no items when no tasks have related pull requests',
      input: {
        relatedOpenPullRequestUrlsByIssueUrl: {
          [issueUrl(1)]: [],
          [issueUrl(2)]: undefined,
        },
        previousBuild: {},
        updatedOpenPullRequestUrls: [],
        previousPullRequestInfoByUrl: {},
      },
      expected: [],
    },
  ];

  it.each(cases)('$name', ({ input, expected, strict }) => {
    const result = relatedPullRequestItemsToWarm(input);

    if (strict) {
      expect(result).toStrictEqual(expected);
    } else {
      expect(result).toEqual(expected);
    }
  });
});
