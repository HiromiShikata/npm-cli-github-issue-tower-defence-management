import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { warmConsolePullRequestInfo } from './warmConsolePullRequestInfo';

const pullRequest = (url: string, updatedAt: string, isClosed = false) => ({
  url,
  isPr: true,
  isClosed,
  updatedAt: new Date(updatedAt),
});

const repositoryFor = () => {
  const repository = mock<IssueRepository>();
  repository.getPullRequestDetail.mockResolvedValue({
    title: 'pr',
    state: 'OPEN',
    merged: false,
    isDraft: false,
    additions: 2,
    deletions: 1,
    changedFiles: 1,
    headRefName: 'head',
    baseRefName: 'main',
    author: 'alice',
    files: [
      {
        filename: 'a.ts',
        additions: 2,
        deletions: 1,
        status: 'modified',
        patch: null,
        rawUrl: null,
      },
    ],
  });
  repository.getPullRequestCommits.mockResolvedValue([
    {
      sha: 'abc',
      message: 'fix',
      author: 'alice',
      authoredAt: new Date('2026-12-19T00:00:00Z'),
    },
  ]);
  repository.getOpenPullRequestCiStatus.mockResolvedValue({
    url: 'https://github.com/o/r/pull/1',
    branchName: 'head',
    createdAt: null,
    isDraft: false,
    isConflicted: false,
    mergeable: 'MERGEABLE',
    isPassedAllCiJob: true,
    isCiStateSuccess: true,
    isBranchOutOfDate: false,
    missingRequiredCheckNames: [],
  });
  return repository;
};

describe('warmConsolePullRequestInfo', () => {
  it('reads the files, commits and CI status of each open pull request in the shape the console API serves', async () => {
    const repository = repositoryFor();
    const result = await warmConsolePullRequestInfo(
      [
        pullRequest('https://github.com/o/r/pull/1', '2026-12-19T01:00:00Z'),
        pullRequest(
          'https://github.com/o/r/pull/2',
          '2026-12-19T01:00:00Z',
          true,
        ),
        {
          url: 'https://github.com/o/r/issues/3',
          isPr: false,
          isClosed: false,
        },
      ],
      repository,
    );
    expect(Object.keys(result)).toEqual(['https://github.com/o/r/pull/1']);
    const info = result['https://github.com/o/r/pull/1'];
    expect(info.files).toEqual({
      files: [
        {
          filename: 'a.ts',
          additions: 2,
          deletions: 1,
          status: 'modified',
          patch: null,
          rawUrl: null,
        },
      ],
    });
    expect(info.commits).toEqual({
      commits: [
        {
          sha: 'abc',
          message: 'fix',
          author: 'alice',
          authoredAt: '2026-12-19T00:00:00.000Z',
        },
      ],
    });
    expect(info.status).toMatchObject({
      found: true,
      status: { isPassedAllCiJob: true },
    });
  });

  it('does not read the files and commits again until the pull request is updated, and reads the status every time', async () => {
    const repository = repositoryFor();
    const url = 'https://github.com/o/r/pull/41';
    await warmConsolePullRequestInfo(
      [pullRequest(url, '2026-12-19T01:00:00Z')],
      repository,
    );
    await warmConsolePullRequestInfo(
      [pullRequest(url, '2026-12-19T01:00:00Z')],
      repository,
    );
    expect(repository.getPullRequestDetail).toHaveBeenCalledTimes(1);
    expect(repository.getPullRequestCommits).toHaveBeenCalledTimes(1);
    expect(repository.getOpenPullRequestCiStatus).toHaveBeenCalledTimes(2);
    await warmConsolePullRequestInfo(
      [pullRequest(url, '2026-12-19T02:00:00Z')],
      repository,
    );
    expect(repository.getPullRequestDetail).toHaveBeenCalledTimes(2);
  });

  it('uses supplied unchanged files and commits while still fetching fresh status', async () => {
    const repository = repositoryFor();
    const files = { files: [{ filename: 'cached.ts' }] };
    const commits = { commits: [{ sha: 'cached-sha' }] };
    const url = 'https://github.com/o/r/pull/61';

    const result = await warmConsolePullRequestInfo(
      [
        {
          ...pullRequest(url, '2026-12-19T01:00:00Z'),
          unchangedFilesAndCommits: { files, commits },
        },
      ],
      repository,
    );

    expect(repository.getPullRequestDetail).not.toHaveBeenCalled();
    expect(repository.getPullRequestCommits).not.toHaveBeenCalled();
    expect(repository.getOpenPullRequestCiStatus).toHaveBeenCalledTimes(1);
    expect(result[url]).toMatchObject({ files, commits });
    expect(result[url].status).toMatchObject({ found: true });
  });

  it('leaves out a pull request whose read throws and keeps the others', async () => {
    const repository = repositoryFor();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    repository.getPullRequestCommits.mockRejectedValueOnce(new Error('boom'));
    const result = await warmConsolePullRequestInfo(
      [
        pullRequest('https://github.com/o/r/pull/51', '2026-12-19T01:00:00Z'),
        pullRequest('https://github.com/o/r/pull/52', '2026-12-19T01:00:00Z'),
      ],
      repository,
    );
    expect(Object.keys(result)).toEqual(['https://github.com/o/r/pull/52']);
  });

  it('reports the pull request whose read throws', async () => {
    const repository = repositoryFor();
    repository.getPullRequestCommits.mockRejectedValueOnce(new Error('boom'));
    const reported: string[] = [];
    await warmConsolePullRequestInfo(
      [pullRequest('https://github.com/o/r/pull/53', '2026-12-19T01:00:00Z')],
      repository,
      (message) => reported.push(message),
    );
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('https://github.com/o/r/pull/53');
  });
});
