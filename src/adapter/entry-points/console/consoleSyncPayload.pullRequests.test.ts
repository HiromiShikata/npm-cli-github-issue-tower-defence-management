import { buildConsoleSyncPayload } from './consoleSyncPayload';

const prInfo = (label: string) => ({
  files: { files: [{ path: `${label}.ts`, additions: 1, deletions: 0 }] },
  commits: { commits: [{ sha: label }] },
  status: { status: { isPassedAllCiJob: true } },
});

describe('buildConsoleSyncPayload pull request information', () => {
  const lists = {
    prs: {
      items: [
        {
          projectItemId: 'PVTI_pr',
          url: 'https://github.com/o/r/pull/2',
          isPr: true,
        },
      ],
    },
    'todo-by-human': {
      items: [
        {
          projectItemId: 'PVTI_issue',
          url: 'https://github.com/o/r/issues/1',
          isPr: false,
        },
        {
          projectItemId: 'PVTI_plain',
          url: 'https://github.com/o/r/issues/5',
          isPr: false,
        },
      ],
    },
  };
  const issue = (url: string, isPr: boolean, related: string[]) => ({
    url,
    isPr,
    body: 'body',
    relatedOpenPullRequestUrls: related,
  });
  const issues = {
    'https://github.com/o/r/pull/2': issue(
      'https://github.com/o/r/pull/2',
      true,
      [],
    ),
    'https://github.com/o/r/issues/1': issue(
      'https://github.com/o/r/issues/1',
      false,
      ['https://github.com/o/r/pull/9'],
    ),
    'https://github.com/o/r/issues/5': issue(
      'https://github.com/o/r/issues/5',
      false,
      [],
    ),
  };

  it('carries the files, commits and status of an item that is a pull request and of the pull requests related to an issue', () => {
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00Z',
      lists,
      issues,
      commentsByUrl: {},
      pullRequestInfoByUrl: {
        'https://github.com/o/r/pull/2': prInfo('own'),
        'https://github.com/o/r/pull/9': prInfo('related'),
        'https://github.com/o/r/pull/77': prInfo('unrelated'),
      },
    });
    const byId = Object.fromEntries(
      payload.details.map((detail) => [detail.projectItemId, detail]),
    );
    expect(byId.PVTI_pr.pullRequests).toEqual({
      'https://github.com/o/r/pull/2': prInfo('own'),
    });
    expect(byId.PVTI_issue.pullRequests).toEqual({
      'https://github.com/o/r/pull/9': prInfo('related'),
    });
    expect(byId.PVTI_plain.pullRequests).toBeUndefined();
  });

  it('leaves the pull request section out when no information was read', () => {
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00Z',
      lists,
      issues,
      commentsByUrl: {},
    });
    expect(
      payload.details.every((detail) => detail.pullRequests === undefined),
    ).toBe(true);
  });

  it('keeps related pull request information for a task in the Stories tab', () => {
    const storyUrl = 'https://github.com/o/r/issues/12';
    const relatedUrl = 'https://github.com/o/r/pull/12';
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-19T00:00:00Z',
      lists: {
        stories: {
          items: [
            { projectItemId: 'PVTI_story', url: storyUrl, isPr: false },
          ],
        },
      },
      issues: {
        [storyUrl]: {
          url: storyUrl,
          isPr: false,
          body: `Ref ${relatedUrl}`,
          relatedOpenPullRequestUrls: [relatedUrl],
        },
      },
      commentsByUrl: {},
      pullRequestInfoByUrl: { [relatedUrl]: prInfo('story-related') },
    });

    expect(payload.details[0]).toMatchObject({
      projectItemId: 'PVTI_story',
      relatedOpenPullRequestUrls: [relatedUrl],
      pullRequests: { [relatedUrl]: prInfo('story-related') },
    });
  });
});
