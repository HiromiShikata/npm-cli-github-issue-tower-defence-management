import { GhCliInboundIssueRepository } from './GhCliInboundIssueRepository';

describe('GhCliInboundIssueRepository', () => {
  it('returns an open title and memoizes by issue URL', async () => {
    const runCommand = jest.fn().mockResolvedValue({
      stdout: JSON.stringify({ title: 'Open task', state: 'OPEN' }),
      stderr: '',
      exitCode: 0,
    });
    const repository = new GhCliInboundIssueRepository({
      runCommand,
      spawnInteractive: jest.fn(),
    });
    await expect(
      repository.readOpenIssueTitle('https://github.com/o/r/issues/1'),
    ).resolves.toBe('Open task');
    await expect(
      repository.readOpenIssueTitle('https://github.com/o/r/issues/1'),
    ).resolves.toBe('Open task');
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand).toHaveBeenCalledWith('gh', [
      'issue',
      'view',
      'https://github.com/o/r/issues/1',
      '--json',
      'title,state',
    ]);
  });

  it('returns null for a closed issue', async () => {
    const runCommand = jest.fn().mockResolvedValue({
      stdout: JSON.stringify({ title: 'Closed task', state: 'CLOSED' }),
      stderr: '',
      exitCode: 0,
    });
    const repository = new GhCliInboundIssueRepository({
      runCommand,
      spawnInteractive: jest.fn(),
    });
    await expect(
      repository.readOpenIssueTitle('https://github.com/o/r/issues/2'),
    ).resolves.toBeNull();
  });

  it.each([
    { result: { stdout: '', stderr: 'failed', exitCode: 1 } },
    { result: { stdout: 'not json', stderr: '', exitCode: 0 } },
  ])('throws for invalid command output', async (result) => {
    const repository = new GhCliInboundIssueRepository({
      runCommand: jest.fn().mockResolvedValue(result),
      spawnInteractive: jest.fn(),
    });
    await expect(
      repository.readOpenIssueTitle('https://github.com/o/r/issues/3'),
    ).rejects.toThrow();
  });
});
