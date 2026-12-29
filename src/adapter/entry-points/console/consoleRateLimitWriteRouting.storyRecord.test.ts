import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project, StoryOption } from '../../../domain/entities/Project';
import {
  CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
  CONSOLE_RATE_LIMIT_WRITE_METHODS,
} from './consoleRateLimitWriteMethods';
import {
  createLiveIssueReplayGuard,
  createQueuedWriteTargetResolver,
  createSkippedWriteRecordPoster,
  type SkippedWriteRecord,
  SkippedWriteNotice,
  storyOptionsSnapshotOf,
  storyRecordIssueUrlOf,
} from './consoleRateLimitWriteRouting';
import type { RateLimitQueuedWrite } from '../../repositories/issue/rateLimitWriteQueue';

const storyOption = (id: string, name: string): StoryOption => ({
  id,
  name,
  color: 'GRAY',
  description: '',
});

const storyIssue = (number: number, title: string): Issue =>
  mock<Issue>({
    url: `https://github.com/acme/portal/issues/${number}`,
    title,
    labels: ['story'],
    isClosed: false,
    storyOptionId: null,
  });

const projectWith = (stories: StoryOption[]): Project =>
  mock<Project>({
    id: 'project-1',
    url: 'https://github.com/users/acme/projects/3',
    status: { name: 'Status', fieldId: 'status-field', statuses: [] },
    story: { name: 'Story', fieldId: 'story-field', stories },
  });

const alpha = storyOption('a', 'Alpha');
const beta = storyOption('b', 'Beta');
const gamma = storyOption('c', 'Gamma');

describe('storyRecordIssueUrlOf', () => {
  const issues = [storyIssue(1, 'Alpha'), storyIssue(3, 'Gamma')];

  it.each([
    {
      name: 'the operated Story has an issue',
      operatedStoryId: 'c',
      expected: 'https://github.com/acme/portal/issues/3',
    },
    {
      name: 'the operated Story has no issue, so the first Story in list order with one',
      operatedStoryId: 'b',
      expected: 'https://github.com/acme/portal/issues/1',
    },
    {
      name: 'no single Story is operated, such as a colour sort',
      operatedStoryId: null,
      expected: 'https://github.com/acme/portal/issues/1',
    },
  ])('picks the record issue when $name', ({ operatedStoryId, expected }) => {
    expect(
      storyRecordIssueUrlOf({
        project: projectWith([alpha, beta, gamma]),
        issues,
        operatedStoryId,
      }),
    ).toBe(expected);
  });

  it('returns null when no Story in the list has an issue', () => {
    expect(
      storyRecordIssueUrlOf({
        project: projectWith([beta]),
        issues,
        operatedStoryId: null,
      }),
    ).toBeNull();
  });
});

describe('a skipped Story-list write records on a Story issue', () => {
  const seenProject = projectWith([alpha, beta, gamma]);
  const issues = [storyIssue(1, 'Alpha'), storyIssue(3, 'Gamma')];
  const liveRenamed = [alpha, storyOption('b', 'Beta 2'), gamma];

  const runSkipped = async (
    item: RateLimitQueuedWrite,
    liveStories: StoryOption[],
  ): Promise<SkippedWriteRecord | null> => {
    const guard = createLiveIssueReplayGuard({
      readLiveIssue: async () => ({
        storyOptions: storyOptionsSnapshotOf(projectWith(liveStories)),
      }),
      readProjectIssues: async () => issues,
      log: () => undefined,
    });
    try {
      await guard(item);
      return null;
    } catch (error) {
      if (error instanceof SkippedWriteNotice) return error.record;
      throw error;
    }
  };

  it('names the operated Story issue when that Story is renamed meanwhile', async () => {
    const record = await runSkipped(
      {
        id: 'rename-1',
        tokenKey: 'https://github.com/users/acme/projects/3',
        method: 'updateStoryList',
        args: [seenProject, [alpha, storyOption('b', 'Beta 3'), gamma]],
        enqueuedAt: '2026-12-29T00:00:00.000Z',
        rateLimitResetAt: null,
        resendAttempts: 0,
        ownerSeen: {
          storyOptions: storyOptionsSnapshotOf(seenProject),
          storyRecordOptionId: 'b',
        },
      },
      liveRenamed,
    );
    expect(record?.issueUrl).toBe('https://github.com/acme/portal/issues/1');
    expect(record?.text).toContain('updateStoryList');
    expect(record?.text).toContain('2026-12-29T00:00:00.000Z');
  });

  it('names the colour-changed Story issue for updateStoryOptionColor', async () => {
    const record = await runSkipped(
      {
        id: 'color-1',
        tokenKey: 'https://github.com/acme/acme/issues/0',
        method: 'updateStoryOptionColor',
        args: [seenProject, 'c', 'RED'],
        enqueuedAt: '2026-12-29T00:00:00.000Z',
        rateLimitResetAt: null,
        resendAttempts: 0,
        ownerSeen: { storyOptions: storyOptionsSnapshotOf(seenProject) },
      },
      [alpha, beta, storyOption('c', 'Gamma 2')],
    );
    expect(record?.issueUrl).toBe('https://github.com/acme/portal/issues/3');
  });
});

describe('the record poster uses the production write-method resolver', () => {
  it('posts through the method set the queued-write resolver exposes for the issue repository', async () => {
    const createCommentByUrl = jest.fn().mockResolvedValue(undefined);
    const resolveTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget: () => ({}),
      resolveRepositoryTarget: () => ({ createCommentByUrl }),
      projectMethodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      repositoryMethodNames: [
        ...CONSOLE_RATE_LIMIT_WRITE_METHODS,
        ...CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      ],
    });
    const post = createSkippedWriteRecordPoster(resolveTarget);

    await post({
      issueUrl: 'https://github.com/acme/portal/issues/3',
      text: 'skipped',
    });

    expect(createCommentByUrl).toHaveBeenCalledWith(
      'https://github.com/acme/portal/issues/3',
      'skipped',
    );
  });

  it('rejects a record that has no issue to be posted on, so the item is kept', async () => {
    const post = createSkippedWriteRecordPoster(() => ({
      createCommentByUrl: jest.fn(),
    }));
    await expect(post({ issueUrl: null, text: 'skipped' })).rejects.toThrow(
      'skipped write has no issue to record on',
    );
  });
});

describe('a skipped project-field write records on the issue it carries', () => {
  it('uses the url of the issue-shaped argument, not the project URL the write is keyed by', async () => {
    const issueUrl = 'https://github.com/acme/portal/issues/12';
    const guard = createLiveIssueReplayGuard({
      readLiveIssue: async () => ({ agentOptionId: 'agent-changed' }),
      log: () => undefined,
    });
    const item: RateLimitQueuedWrite = {
      id: 'agent-1',
      tokenKey: 'https://github.com/users/acme/projects/3',
      method: 'setIssueAgentField',
      args: [
        projectWith([alpha]),
        { url: issueUrl, org: '', repo: '', number: 0, itemId: 'PVTI_1' },
        'agent-option',
      ],
      enqueuedAt: '2026-12-29T00:00:00.000Z',
      rateLimitResetAt: null,
      resendAttempts: 0,
      ownerSeen: { agentOptionId: 'agent-before' },
    };

    let record: SkippedWriteRecord | null = null;
    try {
      await guard(item);
    } catch (error) {
      if (error instanceof SkippedWriteNotice) record = error.record;
    }
    expect(record?.issueUrl).toBe(issueUrl);
  });
});
