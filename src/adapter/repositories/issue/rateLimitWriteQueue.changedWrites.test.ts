import {
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from './rateLimitWriteQueue';
import { GitHubRateLimitError } from './githubRateLimitRetry';

const inMemoryQueue = (): RateLimitWriteQueue => {
  const items: RateLimitQueuedWrite[] = [];
  return {
    append: (item) => items.push(item),
    list: () => [...items],
    update: () => undefined,
    remove: (id) => {
      const index = items.findIndex((item) => item.id === id);
      if (index >= 0) items.splice(index, 1);
    },
    deadLetter: (id) => {
      const index = items.findIndex((item) => item.id === id);
      if (index >= 0) items.splice(index, 1);
    },
  };
};

const rateLimitError = new GitHubRateLimitError(
  'exhausted',
  '2026-10-25T01:00:00.000Z',
);

const wrapTarget = (
  methodName: string,
  queue: RateLimitWriteQueue,
  currentOwnerSeen: () => Record<string, unknown> | null = () => null,
) => {
  const target = { [methodName]: jest.fn().mockRejectedValue(rateLimitError) };
  const wrapped: Record<string, (...args: unknown[]) => Promise<unknown>> =
    wrapWithRateLimitWriteQueue({
      target,
      methodNames: [methodName],
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      currentOwnerSeen,
    });
  return wrapped;
};

describe('owner-seen values captured when a write is queued', () => {
  it.each([
    {
      methodName: 'closePullRequest',
      seen: { state: 'OPEN' },
    },
    {
      methodName: 'requestChangesWithInlineComment',
      seen: { headSha: 'owner-head' },
    },
  ])(
    'queues $methodName when its replay value is available from owner context',
    async ({ methodName, seen }) => {
      const queue = inMemoryQueue();
      const wrapped = wrapTarget(methodName, queue, () => seen);

      await expect(
        wrapped[methodName]('https://github.com/acme/portal/pull/1'),
      ).resolves.toEqual(expect.objectContaining({ queued: true }));

      expect(queue.list()[0]?.ownerSeen).toEqual(seen);
    },
  );

  it('queues updateIssue with every field the console read', async () => {
    const queue = inMemoryQueue();
    const seen = {
      title: 'T1',
      body: 'B1',
      labels: ['bug'],
      assignees: ['alice'],
    };
    const wrapped = wrapTarget('updateIssue', queue, () => seen);

    await expect(wrapped.updateIssue({ title: 'T2' })).resolves.toEqual(
      expect.objectContaining({ queued: true }),
    );
    expect(queue.list()[0]?.ownerSeen).toEqual(seen);
  });

  it('refuses to queue updateIssue when the console did not read every field, so nothing is overwritten blindly', async () => {
    const queue = inMemoryQueue();
    const wrapped = wrapTarget('updateIssue', queue, () => ({
      title: 'T1',
      body: 'B1',
      labels: ['bug'],
    }));

    await expect(wrapped.updateIssue({ title: 'T2' })).rejects.toBe(
      rateLimitError,
    );
    expect(queue.list()).toEqual([]);
  });

  it('refuses to queue updateAssigneeList without the assignees the owner saw', async () => {
    const queue = inMemoryQueue();
    const wrapped = wrapTarget('updateAssigneeList', queue);

    await expect(wrapped.updateAssigneeList({}, ['bob'])).rejects.toBe(
      rateLimitError,
    );
    expect(queue.list()).toEqual([]);
  });

  it('queues updateIssueCommentBody with the comment body the console read', async () => {
    const queue = inMemoryQueue();
    const wrapped = wrapTarget('updateIssueCommentBody', queue, () => ({
      commentBody: 'comment v1',
    }));

    await wrapped.updateIssueCommentBody({ commentId: 7 }, 'comment v2');
    expect(queue.list()[0]?.ownerSeen).toEqual({ commentBody: 'comment v1' });
  });

  it.each(['updateStoryList', 'updateStoryOptionColor'])(
    'takes the story options of the project argument for %s',
    async (methodName) => {
      const queue = inMemoryQueue();
      const wrapped = wrapTarget(methodName, queue);
      const project = {
        id: 'project-1',
        url: 'https://github.com/orgs/acme/projects/1',
        story: {
          stories: [
            { id: 'a', name: 'Alpha', color: 'RED' },
            { id: 'b', name: 'Beta', color: 'BLUE' },
          ],
        },
      };

      await wrapped[methodName](project, 'option');
      expect(queue.list()[0]?.ownerSeen).toEqual({
        storyOptions: [
          JSON.stringify(['a', 'Alpha', 'RED']),
          JSON.stringify(['b', 'Beta', 'BLUE']),
        ],
      });
    },
  );
});
