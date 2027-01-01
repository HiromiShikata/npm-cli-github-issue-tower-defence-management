import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { GhCliInboundTaskRepository } from '../../adapter/repositories/GhCliInboundTaskRepository';
import { GitHubSearchPacer } from '../../adapter/repositories/GitHubSearchPacer';

const isBoardRecentItemsCall = (args: string[]): boolean =>
  args.some(
    (arg) =>
      arg.startsWith('query=') && arg.includes('InboundBoardRecentItems'),
  );

const boardEmptyResult = {
  stdout: JSON.stringify({
    data: {
      user: {
        projectV2: {
          items: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        },
      },
      organization: {
        projectV2: {
          items: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        },
      },
    },
  }),
  stderr: '',
  exitCode: 0,
};

describe('ProcessInboundMessagesUseCase cycle task listing', () => {
  it('shows a task created by an earlier batch to a later batch search', async () => {
    let listingCalls = 0;
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues')) {
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (args.some((arg) => arg.includes('/issues?state=open'))) {
        listingCalls += 1;
        return {
          stdout: JSON.stringify(
            listingCalls === 1
              ? []
              : [
                  {
                    html_url: 'https://github.com/o/r/issues/9',
                    title: 'Matter alpha task',
                    body: 'Matter alpha and Matter beta',
                  },
                ],
          ),
          stderr: '',
          exitCode: 0,
        };
      }
      if (args[0] === 'api' && args[3] === 'repos/o/r/issues')
        return {
          stdout: JSON.stringify({
            html_url: 'https://github.com/o/r/issues/9',
          }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const repository = new GhCliInboundTaskRepository(
      {
        runCommand,
        spawnInteractive: () => undefined,
      } satisfies LocalCommandRunner,
      'test-login',
      () => new Date('2026-12-25T00:00:00Z'),
      new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
    );

    repository.beginSearchCycle();
    await repository.searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'Matter alpha',
    );
    await repository.createTask({
      taskRepository: 'o/r',
      title: 'Matter alpha task',
      body: 'Matter alpha',
      labelNames: [],
    });
    const laterBatchTasks = await repository.searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'Matter beta',
    );

    expect(laterBatchTasks).toEqual([
      expect.objectContaining({
        issueUrl: 'https://github.com/o/r/issues/9',
        title: 'Matter alpha task',
      }),
    ]);
  });
});
