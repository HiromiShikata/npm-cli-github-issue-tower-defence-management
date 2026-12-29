import {
  createLiveIssueReplayGuard,
  storyOptionsSnapshotOf,
} from './consoleRateLimitWriteRouting';
import type { RateLimitQueuedWrite } from '../../repositories/issue/rateLimitWriteQueue';

const queuedWrite = (
  overrides: Partial<RateLimitQueuedWrite>,
): RateLimitQueuedWrite => ({
  id: 'write-1',
  tokenKey: 'https://github.com/acme/portal/issues/1',
  method: 'updateIssue',
  args: [],
  enqueuedAt: '2026-10-25T00:00:00.000Z',
  rateLimitResetAt: null,
  resendAttempts: 0,
  ...overrides,
});

const seenStoryOptions = [
  JSON.stringify(['a', 'Alpha', 'RED']),
  JSON.stringify(['b', 'Beta', 'BLUE']),
];

const runGuard = async (
  item: RateLimitQueuedWrite,
  live: Record<string, unknown> | null,
) => {
  const createCommentByUrl = jest
    .fn<Promise<unknown>, unknown[]>()
    .mockResolvedValue(undefined);
  const guard = createLiveIssueReplayGuard({
    readLiveIssue: jest.fn().mockResolvedValue(
      live === null
        ? null
        : {
            status: 'Preparation',
            title: 'T1',
            body: 'B1',
            labels: ['bug', 'urgent'],
            state: 'OPEN',
            assignees: ['alice'],
            ...live,
          },
    ),
    resolveTarget: () => ({ createCommentByUrl }),
    log: () => undefined,
  });
  return {
    sent: await guard(item),
    commentCount: createCommentByUrl.mock.calls.length,
  };
};

describe('updateIssue replay compares every field the Story rename sends', () => {
  const seenIssue = {
    title: 'T1',
    body: 'B1',
    labels: ['bug', 'urgent'],
    assignees: ['alice'],
  };
  it.each([
    { name: 'the title', live: { title: 'T2' }, sent: false },
    { name: 'the body', live: { body: 'B2' }, sent: false },
    { name: 'the labels', live: { labels: ['bug'] }, sent: false },
    { name: 'the assignees', live: { assignees: ['bob'] }, sent: false },
    { name: 'the issue is gone', live: null, sent: false },
    {
      name: 'the labels only in another order',
      live: { labels: ['urgent', 'bug'] },
      sent: true,
    },
    { name: 'nothing', live: {}, sent: true },
  ])(
    'sends only when nothing changed, here $name changed',
    async ({ live, sent }) => {
      const result = await runGuard(
        queuedWrite({
          method: 'updateIssue',
          ownerSeen: seenIssue,
          args: [{ title: 'T2' }],
        }),
        live,
      );
      expect(result.sent).toBe(sent);
      expect(result.commentCount).toBe(sent ? 0 : 1);
    },
  );
});

describe('each queued write refuses to send over a change made meanwhile', () => {
  it.each([
    {
      method: 'updateAssigneeList',
      ownerSeen: { assignees: ['alice'] },
      changed: { assignees: ['alice', 'bob'] },
      unchanged: { assignees: ['alice'] },
    },
    {
      method: 'updateIssueCommentBody',
      ownerSeen: { commentBody: 'comment v1' },
      changed: { commentBody: 'comment v2' },
      unchanged: { commentBody: 'comment v1' },
    },
    {
      method: 'updateStoryList',
      ownerSeen: { storyOptions: seenStoryOptions },
      changed: { storyOptions: [...seenStoryOptions].reverse() },
      unchanged: { storyOptions: seenStoryOptions },
    },
    {
      method: 'updateStoryOptionColor',
      ownerSeen: { storyOptions: seenStoryOptions },
      changed: {
        storyOptions: [
          JSON.stringify(['a', 'Alpha', 'GREEN']),
          seenStoryOptions[1],
        ],
      },
      unchanged: { storyOptions: seenStoryOptions },
    },
  ])(
    '$method: skips and comments when the seen value changed, sends when it did not',
    async ({ method, ownerSeen, changed, unchanged }) => {
      const changedResult = await runGuard(
        queuedWrite({ method, ownerSeen }),
        changed,
      );
      expect(changedResult).toEqual({ sent: false, commentCount: 1 });
      const unchangedResult = await runGuard(
        queuedWrite({ method, ownerSeen }),
        unchanged,
      );
      expect(unchangedResult).toEqual({ sent: true, commentCount: 0 });
    },
  );
});

describe('storyOptionsSnapshotOf', () => {
  it.each([
    {
      name: 'a project with story options',
      project: {
        story: {
          stories: [{ id: 'a', name: 'Alpha', color: 'RED' }],
        },
      },
      expected: [JSON.stringify(['a', 'Alpha', 'RED'])],
    },
    {
      name: 'a project without a story field',
      project: { story: null },
      expected: null,
    },
    {
      name: 'a value that is not a project',
      project: 'issue-1',
      expected: null,
    },
  ])('reads the ordered options of $name', ({ project, expected }) => {
    expect(storyOptionsSnapshotOf(project)).toEqual(expected);
  });
});

describe('a skipped issue write names the issue it wrote to', () => {
  it('comments on the Story issue, not on the proxy key the write was routed by', async () => {
    const createCommentByUrl = jest
      .fn<Promise<unknown>, unknown[]>()
      .mockResolvedValue(undefined);
    const guard = createLiveIssueReplayGuard({
      readLiveIssue: jest.fn().mockResolvedValue({ title: 'T2' }),
      resolveTarget: () => ({ createCommentByUrl }),
      log: () => undefined,
    });

    const sent = await guard(
      queuedWrite({
        method: 'updateIssue',
        tokenKey: 'https://github.com/acme/acme/issues/0',
        ownerSeen: { title: 'T1', body: 'B1', labels: [], assignees: [] },
        args: [{ org: 'acme', repo: 'portal', number: 7, title: 'T3' }],
      }),
    );

    expect(sent).toBe(false);
    expect(createCommentByUrl).toHaveBeenCalledWith(
      'https://github.com/acme/portal/issues/7',
      expect.stringContaining('was not sent'),
    );
  });
});
