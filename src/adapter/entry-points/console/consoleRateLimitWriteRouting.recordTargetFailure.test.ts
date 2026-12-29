import type { Issue } from '../../../domain/entities/Issue';
import type { Project, StoryOption } from '../../../domain/entities/Project';
import { mock } from 'jest-mock-extended';
import {
  createLiveIssueReplayGuard,
  createQueuedWriteTargetResolver,
  createSkippedWriteRecordPoster,
  createSkippedWriteRecordTargetResolver,
  storyOptionsSnapshotOf,
} from './consoleRateLimitWriteRouting';
import {
  CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
  CONSOLE_RATE_LIMIT_WRITE_METHODS,
} from './consoleRateLimitWriteMethods';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  resendQueuedRateLimitWrites,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';

const alpha: StoryOption = {
  id: 'alpha',
  name: 'Alpha',
  color: 'GRAY',
  description: '',
};

const project = mock<Project>({
  id: 'project-1',
  url: 'https://github.com/users/acme/projects/3',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  story: { name: 'Story', fieldId: 'story-field', stories: [alpha] },
});

const storyIssue = mock<Issue>({
  url: 'https://github.com/acme/portal/issues/1',
  number: 1,
  title: 'Alpha',
  body: '',
  labels: ['story'],
  state: 'OPEN',
  isClosed: false,
  status: null,
  assignees: [],
  storyOptionId: 'alpha',
});

const storyItem = (): RateLimitQueuedWrite => ({
  id: 'story-1',
  tokenKey: project.url,
  method: 'updateStoryList',
  args: [project, [alpha]],
  enqueuedAt: '2026-12-29T00:00:00.000Z',
  rateLimitResetAt: null,
  resendAttempts: 0,
  ownerSeen: {
    storyOptions: storyOptionsSnapshotOf(project),
    storyRecordOptionId: 'alpha',
  },
});

const memoryQueue = (initial: RateLimitQueuedWrite[]) => {
  let items = [...initial];
  const deadLetter = jest.fn((id: string) => {
    items = items.filter((item) => item.id !== id);
  });
  const queue: RateLimitWriteQueue = {
    append: (item) => items.push(item),
    list: () => [...items],
    update: (item) => {
      items = items.map((current) => (current.id === item.id ? item : current));
    },
    remove: (id) => {
      items = items.filter((item) => item.id !== id);
    },
    deadLetter,
  };
  return { queue, snapshot: () => items, deadLetter };
};

describe('failed Story skip-record target reads', () => {
  it.each([
    ['HTTP 502', new Error('HTTP 502')],
    ['rate limit', new GitHubRateLimitError('rate limit')],
  ])(
    'keeps the skipped write and sends later writes when the project read fails with %s',
    async (_name, readError) => {
      const { queue, snapshot, deadLetter } = memoryQueue([
        storyItem(),
        {
          id: 'after-1',
          tokenKey: 'https://github.com/acme/portal/issues/9',
          method: 'updateIssueTitle',
          args: [{}, 'new title'],
          enqueuedAt: '2026-12-29T00:01:00.000Z',
          rateLimitResetAt: null,
          resendAttempts: 0,
        },
      ]);
      const updateStoryList = jest.fn().mockResolvedValue(undefined);
      const updateIssueTitle = jest.fn().mockResolvedValue(undefined);
      const createCommentByUrl = jest
        .fn<Promise<void>, [string, string]>()
        .mockResolvedValue(undefined);
      const resolveTarget = createQueuedWriteTargetResolver({
        resolveProjectTarget: () => ({ updateStoryList }),
        resolveRepositoryTarget: () => ({
          updateIssueTitle,
          createCommentByUrl,
        }),
        projectMethodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
        repositoryMethodNames: [
          ...CONSOLE_RATE_LIMIT_WRITE_METHODS,
          ...CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
        ],
      });
      let projectReadFails = true;
      const readProjectIssues = jest.fn(async () => {
        if (projectReadFails) throw readError;
        return [storyIssue];
      });
      const guard = createLiveIssueReplayGuard({
        readLiveIssue: async () => ({
          storyOptions: storyOptionsSnapshotOf(
            mock<Project>({
              story: {
                name: 'Story',
                fieldId: 'story-field',
                stories: [{ ...alpha, name: 'Alpha changed' }],
              },
            }),
          ),
        }),
        readProjectIssues,
        log: () => undefined,
      });
      const postSkippedWriteRecord =
        createSkippedWriteRecordPoster(resolveTarget);
      const resolveSkippedWriteRecordTarget =
        createSkippedWriteRecordTargetResolver({
          readProjectIssues,
          log: () => undefined,
        });

      await resendQueuedRateLimitWrites({
        queue,
        resolveTarget,
        shouldSend: guard,
        postSkippedWriteRecord,
        resolveSkippedWriteRecordTarget,
        now: () => new Date('2026-12-29T01:00:00.000Z'),
        log: () => undefined,
      });

      expect(updateStoryList).not.toHaveBeenCalled();
      expect(updateIssueTitle).toHaveBeenCalledTimes(1);
      expect(snapshot()[0]?.skipRecord?.issueUrl).toBeNull();
      expect(snapshot()[0]?.resendAttempts).toBe(0);

      for (let pass = 0; pass < 6; pass += 1) {
        await resendQueuedRateLimitWrites({
          queue,
          resolveTarget,
          postSkippedWriteRecord,
          resolveSkippedWriteRecordTarget,
          now: () => new Date('2026-12-29T01:00:00.000Z'),
          log: () => undefined,
        });
      }

      expect(snapshot()).toHaveLength(1);
      expect(snapshot()[0]?.skipRecord?.issueUrl).toBeNull();
      expect(snapshot()[0]?.resendAttempts).toBe(0);
      expect(deadLetter).not.toHaveBeenCalled();
      expect(updateIssueTitle).toHaveBeenCalledTimes(1);

      projectReadFails = false;
      await resendQueuedRateLimitWrites({
        queue,
        resolveTarget,
        postSkippedWriteRecord,
        resolveSkippedWriteRecordTarget,
        now: () => new Date('2026-12-29T01:00:00.000Z'),
        log: () => undefined,
      });

      expect(createCommentByUrl).toHaveBeenCalledTimes(1);
      const call: unknown[] = createCommentByUrl.mock.calls[0] ?? [];
      const issueUrl = call[0];
      const commentBody = call[1];
      expect(issueUrl).toBe(storyIssue.url);
      expect(commentBody).toContain('updateStoryList');
      expect(commentBody).toContain(storyItem().enqueuedAt);
      expect(snapshot()).toEqual([]);
    },
  );
});
