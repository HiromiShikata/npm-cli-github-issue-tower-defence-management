import { GhCliInboundStallIssueRepository } from './GhCliInboundStallIssueRepository';

describe('GhCliInboundStallIssueRepository', () => {
  it('finds an exact open stall issue and creates a stall issue', async () => {
    const commandRunner = {
      spawnInteractive: jest.fn(),
      runCommand: jest
        .fn()
        .mockResolvedValueOnce({
          exitCode: 0,
          stdout: JSON.stringify({
            items: [{ html_url: 'https://github.com/example/tasks/issues/1' }],
          }),
        })
        .mockResolvedValueOnce({
          exitCode: 0,
          stdout: 'https://github.com/example/tasks/issues/2\n',
        }),
    };
    const repository = new GhCliInboundStallIssueRepository(commandRunner);
    await expect(
      repository.findOpenStallIssueUrl(
        'example/tasks',
        'inbound-message ingest stalled: gmail',
      ),
    ).resolves.toBe('https://github.com/example/tasks/issues/1');
    await expect(
      repository.createStallIssue({
        taskRepository: 'example/tasks',
        title: 'stall',
        body: 'error',
      }),
    ).resolves.toBe('https://github.com/example/tasks/issues/2');
  });
});
