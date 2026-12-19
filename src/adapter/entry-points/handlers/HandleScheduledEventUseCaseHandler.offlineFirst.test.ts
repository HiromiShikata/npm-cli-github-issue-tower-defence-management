import { warmConsoleIssueComments } from './HandleScheduledEventUseCaseHandler';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

describe('HandleScheduledEventUseCaseHandler comment warming', () => {
  it('passes each issue updatedAt, tolerates one failure, and keeps the failed item incomplete', async () => {
    const first = {
      url: 'https://github.com/acme/app/issues/1',
      updatedAt: new Date('2026-12-19T06:00:00.000Z'),
    };
    const second = {
      url: 'https://github.com/acme/app/issues/2',
      updatedAt: new Date('2026-12-19T06:01:00.000Z'),
    };
    const getIssueOrPullRequestComments = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 1,
          author: 'alice',
          body: 'cached',
          createdAt: new Date('2026-12-19T06:00:00.000Z'),
          updatedAt: new Date('2026-12-19T06:00:00.000Z'),
        },
      ])
      .mockRejectedValueOnce(new Error('offline'));
    const repository: Pick<IssueRepository, 'getIssueOrPullRequestComments'> = {
      getIssueOrPullRequestComments,
    };
    const reported: string[] = [];
    const result = await warmConsoleIssueComments(
      [first, second],
      repository,
      (message) => reported.push(message),
    );
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain(second.url);
    expect(reported[0]).toContain('offline');
    expect(getIssueOrPullRequestComments).toHaveBeenNthCalledWith(
      1,
      first.url,
      { issueUpdatedAt: first.updatedAt },
    );
    expect(getIssueOrPullRequestComments).toHaveBeenNthCalledWith(
      2,
      second.url,
      { issueUpdatedAt: second.updatedAt },
    );
    expect(result[first.url]?.commentsComplete).toBe(true);
    expect(result[second.url]?.comments).toEqual([]);
    expect(result[second.url]?.commentsComplete).toBe(false);
  });
});
