import { mock } from 'jest-mock-extended';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';

const issueUrl = 'https://github.com/o/r/issues/123';
const pullRequestUrl = 'https://github.com/o/r/pull/456';

const response = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const makeRepository = (): ApiV3CheerioRestIssueRepository => {
  const cache = mock<LocalStorageCacheRepository>();
  cache.getSingle.mockResolvedValue(undefined);
  cache.withLock.mockImplementation((_key, fn) => fn());
  return new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    mock<GraphqlProjectItemRepository>(),
    cache,
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    mock<LocalStorageRepository>(),
    'dummy',
    jest.fn().mockResolvedValue(undefined),
  );
};

describe('ApiV3CheerioRestIssueRepository GitHub request budget', () => {
  afterEach(() => jest.restoreAllMocks());

  it('getIssueOrPullRequestBody makes exactly 1 request', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(response({ body: 'issue body' }));

    await expect(
      makeRepository().getIssueOrPullRequestBody(issueUrl),
    ).resolves.toBe('issue body');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('getIssueOrPullRequestState makes exactly 1 request for an issue', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        response({ state: 'OPEN', title: 'issue', state_reason: null }),
      );

    await expect(
      makeRepository().getIssueOrPullRequestState(issueUrl),
    ).resolves.toMatchObject({ state: 'OPEN', isPullRequest: false });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('getIssueOrPullRequestComments makes exactly 1 request for one short page', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      response([
        {
          id: 1,
          user: { login: 'commenter' },
          body: 'comment',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ]),
    );

    await expect(
      makeRepository().getIssueOrPullRequestComments(issueUrl),
    ).resolves.toHaveLength(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('getPullRequestSummary makes exactly 1 request', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      response({
        state: 'OPEN',
        merged: false,
        draft: false,
        title: 'pull request',
        body: 'summary',
        additions: 1,
        deletions: 2,
        changed_files: 3,
        head: { ref: 'feature', sha: 'head-sha' },
        base: { ref: 'main' },
        user: { login: 'author' },
      }),
    );

    await expect(
      makeRepository().getPullRequestSummary(pullRequestUrl),
    ).resolves.toMatchObject({ title: 'pull request', changedFiles: 3 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
