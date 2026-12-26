import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import { GitHubSearchPacer } from './GitHubSearchPacer';

describe('GhCliInboundTaskRepository open-issue cycle snapshot', () => {
  it('lists recent open issues once while resolving multiple candidate searches in one cycle', async () => {
    const commands: string[][] = [];
    const runner: LocalCommandRunner = {
      runCommand: jest.fn(async (_program: string, args: string[]) => {
        commands.push(args);
        if (args.includes('search/issues'))
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        return { stdout: '[]', stderr: '', exitCode: 0 };
      }),
      spawnInteractive: () => undefined,
    };
    const repository = new GhCliInboundTaskRepository(
      runner,
      'test-login',
      () => new Date('2026-12-25T00:00:00Z'),
      new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
    );

    await Promise.all([
      repository.searchOpenTasksMentioning(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        'first',
      ),
      repository.searchOpenTasksMentioning(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        'second',
      ),
    ]);

    const openIssueListings = commands.filter((args) =>
      args.some((arg) => arg.includes('issues?state=open&since=')),
    );
    expect(openIssueListings).toHaveLength(1);
  });
});
