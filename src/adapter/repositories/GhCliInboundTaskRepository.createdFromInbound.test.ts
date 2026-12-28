import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import { GitHubSearchPacer } from './GitHubSearchPacer';
import { InboundSearchRateLimitError } from '../../domain/services/inboundMessage/inboundSearchRateLimit';

const marker = 'Created from an inbound message by the inbound message ingest.';

describe('GhCliInboundTaskRepository inbound-created task search', () => {
  it('returns every open inbound-created issue in the window, across result pages', async () => {
    const createdAt = (hoursAgo: number) =>
      new Date(
        Date.parse('2026-12-25T00:00:00Z') - hoursAgo * 3600000,
      ).toISOString();
    const items = [
      ...Array.from({ length: 11 }, (_, index) => ({
        html_url: `https://github.com/example-org/example-tasks/issues/${index + 1}`,
        title: `Inbound task ${index + 1}`,
        body: `${marker}\n\nMessage ${index + 1}`,
        state: 'open',
        created_at: createdAt(index),
      })),
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/90',
        title: 'Closed inbound task',
        body: marker,
        state: 'closed',
        created_at: createdAt(1),
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/91',
        title: 'Non inbound task',
        body: 'Unrelated body',
        state: 'open',
        created_at: createdAt(1),
      },
    ];
    const runCommand = jest.fn(async (_program: string, _args: string[]) => ({
      stdout: JSON.stringify({ total_count: items.length, items }),
      stderr: '',
      exitCode: 0,
    }));
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    const repository = new GhCliInboundTaskRepository(
      runner,
      'example-login',
      undefined,
      new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
    );

    const candidates = await repository.searchOpenTasksCreatedFromInboundSince(
      'example-org/example-tasks',
      '2026-12-24T00:00:00Z',
    );
    expect(candidates).toEqual({
      tasks: Array.from({ length: 11 }, (_, index) => ({
        issueUrl: `https://github.com/example-org/example-tasks/issues/${index + 1}`,
        title: `Inbound task ${index + 1}`,
        body: `${marker}\n\nMessage ${index + 1}`,
      })),
      commentLookupFailures: [],
    });
    const argumentsPassed = runCommand.mock.calls[0][1];
    const queryArguments = argumentsPassed.filter((argument) =>
      argument.startsWith('q='),
    );
    expect(queryArguments).toHaveLength(1);
    expect(queryArguments[0]).toContain('repo:example-org/example-tasks');
    expect(queryArguments[0]).toContain('is:issue');
    expect(queryArguments[0]).toContain('is:open');
    expect(queryArguments[0]).toContain(`"${marker}"`);
    expect(queryArguments[0]).toContain('in:body');
    expect(queryArguments[0]).toContain('created:>=2026-12-24T00:00:00Z');
    expect(argumentsPassed).toContain('sort=created');
    expect(argumentsPassed).toContain('order=desc');
  });

  it('appends comments for recent inbound tasks and skips tasks without comments', async () => {
    const items = [
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/1',
        title: 'Task with comments',
        body: `${marker}\n\nIssue body`,
        comments: 2,
        state: 'open',
        created_at: '2026-12-25T00:00:00Z',
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/2',
        title: 'Task without comments',
        body: `${marker}\n\nAnother issue body`,
        comments: 0,
        state: 'open',
        created_at: '2026-12-25T00:00:00Z',
      },
    ];
    const runCommand = jest.fn(async (_program: string, args: string[]) => ({
      stdout: args.includes('repos/example-org/example-tasks/issues/1/comments')
        ? JSON.stringify([
            { body: 'First comment', created_at: '2026-12-25T00:01:00Z' },
            { body: 'Second comment', created_at: '2026-12-25T00:02:00Z' },
          ])
        : JSON.stringify({ total_count: items.length, items }),
      stderr: '',
      exitCode: 0,
    }));
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'example-login',
      undefined,
      new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
    );
    const candidates = await repository.searchOpenTasksCreatedFromInboundSince(
      'example-org/example-tasks',
      '2026-12-24T00:00:00Z',
    );
    expect(candidates).toEqual({
      tasks: [
        {
          issueUrl: items[0].html_url,
          title: items[0].title,
          body: `${items[0].body}\n\nFirst comment\n\nSecond comment`,
        },
        {
          issueUrl: items[1].html_url,
          title: items[1].title,
          body: items[1].body,
        },
      ],
      commentLookupFailures: [],
    });
    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand.mock.calls[1][1]).toContain(
      'repos/example-org/example-tasks/issues/1/comments',
    );
  });

  it('returns a non-rate-limit comment lookup failure separately from successful tasks', async () => {
    const items = [
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/1',
        title: 'Task with comments',
        body: `${marker}\n\nFirst issue body`,
        comments: 1,
        state: 'open',
        created_at: '2026-12-25T00:00:00Z',
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/2',
        title: 'Task with a failed comment lookup',
        body: `${marker}\n\nSecond issue body`,
        comments: 1,
        state: 'open',
        created_at: '2026-12-25T00:00:00Z',
      },
    ];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('repos/example-org/example-tasks/issues/1/comments'))
        return {
          stdout: JSON.stringify([
            { body: 'First comment', created_at: '2026-12-25T00:01:00Z' },
          ]),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('repos/example-org/example-tasks/issues/2/comments'))
        return {
          stdout: '',
          stderr: 'comment lookup failed',
          exitCode: 1,
        };
      return {
        stdout: JSON.stringify({ total_count: items.length, items }),
        stderr: '',
        exitCode: 0,
      };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'example-login',
      undefined,
      new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
    );

    const candidates = await repository.searchOpenTasksCreatedFromInboundSince(
      'example-org/example-tasks',
      '2026-12-24T00:00:00Z',
    );
    expect(candidates.tasks).toEqual([
      {
        issueUrl: items[0].html_url,
        title: items[0].title,
        body: `${items[0].body}\n\nFirst comment`,
      },
    ]);
    expect(candidates.commentLookupFailures.map(({ task }) => task)).toEqual([
      {
        issueUrl: items[1].html_url,
        title: items[1].title,
        body: items[1].body,
      },
    ]);
    expect(
      candidates.commentLookupFailures.map(({ reason }) => reason),
    ).toEqual([
      expect.stringMatching(
        /^https:\/\/github\.com\/example-org\/example-tasks\/issues\/2: [\s\S]*comment lookup failed$/,
      ),
    ]);
    expect(runCommand).toHaveBeenCalledWith(
      'gh',
      expect.arrayContaining([
        'repos/example-org/example-tasks/issues/1/comments',
      ]),
    );
    expect(runCommand).toHaveBeenCalledWith(
      'gh',
      expect.arrayContaining([
        'repos/example-org/example-tasks/issues/2/comments',
      ]),
    );
  });

  it('propagates a comment lookup rate-limit error after all lookups settle', async () => {
    const items = [1, 2].map((number) => ({
      html_url: `https://github.com/example-org/example-tasks/issues/${number}`,
      title: `Inbound task ${number}`,
      body: `${marker}\n\nIssue body ${number}`,
      comments: 1,
      state: 'open',
      created_at: '2026-12-25T00:00:00Z',
    }));
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('repos/example-org/example-tasks/issues/1/comments'))
        return {
          stdout: '',
          stderr: 'HTTP 429 rate limit exceeded',
          exitCode: 1,
        };
      if (args.includes('repos/example-org/example-tasks/issues/2/comments'))
        return { stdout: JSON.stringify([]), stderr: '', exitCode: 0 };
      if (args.includes('rate_limit'))
        return { stdout: '1790000000\n', stderr: '', exitCode: 0 };
      return {
        stdout: JSON.stringify({ total_count: items.length, items }),
        stderr: '',
        exitCode: 0,
      };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'example-login',
      undefined,
      new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
    );

    await expect(
      repository.searchOpenTasksCreatedFromInboundSince(
        'example-org/example-tasks',
        '2026-12-24T00:00:00Z',
      ),
    ).rejects.toEqual(expect.any(InboundSearchRateLimitError));
    expect(runCommand).toHaveBeenCalledWith(
      'gh',
      expect.arrayContaining([
        'repos/example-org/example-tasks/issues/2/comments',
      ]),
    );
  });

  it('limits concurrent comment lookups to four', async () => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      html_url: `https://github.com/example-org/example-tasks/issues/${index + 1}`,
      title: `Inbound task ${index + 1}`,
      body: `${marker}\n\nIssue body ${index + 1}`,
      comments: 1,
      state: 'open',
      created_at: '2026-12-25T00:00:00Z',
    }));
    let pendingCommentCalls = 0;
    let maximumPendingCommentCalls = 0;
    let completedCommentCalls = 0;
    const pendingCommentResolvers: Array<() => void> = [];
    const releasePendingCommentCalls = () => {
      pendingCommentResolvers.splice(0).forEach((resolve) => resolve());
    };
    const runCommand = jest.fn(
      (
        _program: string,
        args: string[],
      ): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
        const commentIndex = args.findIndex((argument) =>
          argument.includes('repos/example-org/example-tasks/issues/'),
        );
        if (commentIndex !== -1) {
          pendingCommentCalls += 1;
          maximumPendingCommentCalls = Math.max(
            maximumPendingCommentCalls,
            pendingCommentCalls,
          );
          return new Promise((resolve) => {
            pendingCommentResolvers.push(() => {
              pendingCommentCalls -= 1;
              completedCommentCalls += 1;
              resolve({
                stdout: JSON.stringify([
                  {
                    body: `Comment ${args[commentIndex].split('/').at(-2)}`,
                    created_at: '2026-12-25T00:01:00Z',
                  },
                ]),
                stderr: '',
                exitCode: 0,
              });
            });
          });
        }
        return Promise.resolve({
          stdout: JSON.stringify({ total_count: items.length, items }),
          stderr: '',
          exitCode: 0,
        });
      },
    );
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'example-login',
      undefined,
      new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
    );

    const candidatesPromise = repository.searchOpenTasksCreatedFromInboundSince(
      'example-org/example-tasks',
      '2026-12-24T00:00:00Z',
    );
    while (completedCommentCalls < items.length) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      releasePendingCommentCalls();
    }

    const candidates = await candidatesPromise;
    expect(maximumPendingCommentCalls).toBeLessThanOrEqual(4);
    expect(candidates.tasks).toHaveLength(items.length);
    expect(candidates.tasks).toEqual(
      items.map((item, index) => ({
        issueUrl: item.html_url,
        title: item.title,
        body: `${item.body}\n\nComment ${index + 1}`,
      })),
    );
    expect(candidates.commentLookupFailures).toEqual([]);
  });
});
