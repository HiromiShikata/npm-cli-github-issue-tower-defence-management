import {
  buildConsoleSyncPayload,
  type BuildConsoleSyncPayloadInput,
} from './consoleSyncPayload';

const comment = {
  id: 1,
  author: 'alice',
  body: 'cached',
  createdAt: new Date('2026-12-19T06:00:00.000Z'),
  updatedAt: new Date('2026-12-19T06:00:00.000Z'),
};
const issue = {
  itemId: 'PVTI_1',
  url: 'https://github.com/acme/app/issues/1',
  isPr: false,
  body: 'body',
  commentCount: 1,
  lastCommentId: 1,
  lastCommentUpdatedAt: new Date('2026-12-19T06:00:00.000Z'),
};

describe('consoleSyncPayload local comment cache boundary', () => {
  it('reads stored comments without invoking the GitHub comment method', async () => {
    const getIssueOrPullRequestComments = jest.fn(() => {
      throw new Error('GitHub must not be called');
    });
    const getStoredIssueOrPullRequestComments = jest.fn(async () => ({
      comments: [comment],
      isCurrent: true,
    }));
    const input: BuildConsoleSyncPayloadInput & {
      issueRepository: NonNullable<
        BuildConsoleSyncPayloadInput['issueRepository']
      >;
    } = {
      pjcode: 'acme',
      syncedAt: '2026-12-19T06:04:00.000Z',
      lists: { awaiting: { items: [issue] } },
      issues: [issue],
      commentsByUrl: {},
      issueRepository: {
        getIssueOrPullRequestComments,
        getStoredIssueOrPullRequestComments,
      },
    };
    const payload = await Promise.resolve(buildConsoleSyncPayload(input));
    expect(getIssueOrPullRequestComments).not.toHaveBeenCalled();
    expect(getStoredIssueOrPullRequestComments).toHaveBeenCalledWith(
      issue.url,
      { issueUpdatedAt: issue.lastCommentUpdatedAt },
    );
    expect(payload.details[0]).toMatchObject({
      comments: [{ id: 1, body: 'cached' }],
      commentsComplete: true,
    });
  });
});
