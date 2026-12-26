import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import { GitHubSearchPacer } from './GitHubSearchPacer';

const marker = 'Created from an inbound message by the inbound message ingest.';

describe('GhCliInboundTaskRepository inbound-created task search', () => {
  it('returns recent open inbound-created issues in descending creation order, limited to ten', async () => {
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
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/92',
        title: 'Old inbound task',
        body: marker,
        state: 'open',
        created_at: '2026-12-20T00:00:00Z',
      },
    ];
    const runCommand = jest.fn(async (_program: string, args: string[]) => ({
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
    ) as GhCliInboundTaskRepository & {
      searchOpenTasksCreatedFromInboundSince: (
        taskRepository: string,
        createdSinceIso: string,
      ) => Promise<unknown[]>;
    };

    const candidates = await repository.searchOpenTasksCreatedFromInboundSince(
      'example-org/example-tasks',
      '2026-12-24T00:00:00Z',
    );

    expect(candidates).toEqual(
      Array.from({ length: 10 }, (_, index) => ({
        issueUrl: `https://github.com/example-org/example-tasks/issues/${index + 1}`,
        title: `Inbound task ${index + 1}`,
        body: `${marker}\n\nMessage ${index + 1}`,
      })),
    );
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
});
