import { buildConsoleSyncPayload } from './consoleSyncPayload';

const relatedUrl = 'https://github.com/o/r/pull/9';
const missingInfoUrl = 'https://github.com/o/r/pull/10';
const taskUrl = 'https://github.com/o/r/issues/1';

describe('buildConsoleSyncPayload related pull requests', () => {
  it('keeps every related PR URL and includes only the available files, commits, and status', () => {
    const availableInfo = {
      files: { files: [{ filename: 'src/a.ts' }] },
      commits: { commits: [{ sha: 'abc' }] },
      status: { status: { isPassedAllCiJob: true } },
    };
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00Z',
      lists: {
        'todo-by-human': {
          items: [{ projectItemId: 'PVTI_issue', url: taskUrl, isPr: false }],
        },
      },
      issues: {
        [taskUrl]: {
          url: taskUrl,
          isPr: false,
          body: 'body',
          relatedOpenPullRequestUrls: [relatedUrl, missingInfoUrl],
        },
      },
      commentsByUrl: {},
      pullRequestInfoByUrl: { [relatedUrl]: availableInfo },
    });

    expect(payload.details[0]).toMatchObject({
      relatedOpenPullRequestUrls: [relatedUrl, missingInfoUrl],
      pullRequests: { [relatedUrl]: availableInfo },
    });
    expect(payload.details[0].pullRequests?.[missingInfoUrl]).toBeUndefined();
  });
});
