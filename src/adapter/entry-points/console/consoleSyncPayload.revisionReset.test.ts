import {
  buildConsoleSyncPayload,
  selectConsoleSyncDelta,
} from './consoleSyncPayload';

const taskUrl = 'https://github.com/o/r/issues/1';
const issue = (body: string) => ({
  projectItemId: 'PVTI_1',
  url: taskUrl,
  isPr: false,
  body,
  commentCount: 0,
  lastCommentId: null,
  lastCommentUpdatedAt: null,
  relatedOpenPullRequestUrls: [],
});
const lists = {
  tasks: { items: [{ projectItemId: 'PVTI_1', url: taskUrl, isPr: false }] },
};

describe('buildConsoleSyncPayload revision after the sync file was lost', () => {
  it('gives a changed detail a revision above a client revision even when the counter restarts', () => {
    const syncedAtMs = Date.parse('2026-12-20T01:00:00.000Z');
    const previous = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-20T00:00:00.000Z',
      lists,
      issues: { [taskUrl]: issue('v1') },
      commentsByUrl: {},
      previousRevision: 4,
      previousDetails: [],
    });
    expect(previous.revision).toBe(5);

    const afterReset = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-20T01:00:00.000Z',
      lists,
      issues: { [taskUrl]: issue('v2') },
      commentsByUrl: {},
      previousRevision: 4,
      previousDetails: [],
      revisionFloor: syncedAtMs,
    });

    expect(afterReset.revision).toBe(syncedAtMs);
    expect(afterReset.details[0].revision).toBe(syncedAtMs);
    expect(
      selectConsoleSyncDelta(afterReset, previous.revision).details.map(
        (detail) => detail.url,
      ),
    ).toEqual([taskUrl]);
  });

  it('keeps the plus-one step when the floor is below the previous revision', () => {
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-20T00:00:00.000Z',
      lists,
      issues: { [taskUrl]: issue('v1') },
      commentsByUrl: {},
      previousRevision: 9,
      previousDetails: [],
      revisionFloor: 3,
    });
    expect(payload.revision).toBe(10);
  });
});

describe('buildConsoleSyncPayload completeness of related pull request lookups', () => {
  it('reports how many tasks kept stale related pull request data', () => {
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-20T00:00:00.000Z',
      lists,
      issues: { [taskUrl]: issue('v1') },
      commentsByUrl: {},
      relatedPullRequestLookupFailedCount: 2,
    });
    expect(payload.completeness.relatedPullRequestLookupFailedCount).toBe(2);
  });

  it('reports zero when no lookup failed', () => {
    const payload = buildConsoleSyncPayload({
      pjcode: 'acme',
      syncedAt: '2026-12-20T00:00:00.000Z',
      lists,
      issues: { [taskUrl]: issue('v1') },
      commentsByUrl: {},
    });
    expect(payload.completeness.relatedPullRequestLookupFailedCount).toBe(0);
  });
});
