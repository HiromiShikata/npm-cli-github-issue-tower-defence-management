import { CommandInboundActivityRepository } from './CommandInboundActivityRepository';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

const runnerOf = (
  result: Awaited<ReturnType<LocalCommandRunner['runCommand']>>,
) => ({
  runCommand: jest
    .fn<
      ReturnType<LocalCommandRunner['runCommand']>,
      Parameters<LocalCommandRunner['runCommand']>
    >()
    .mockResolvedValue(result),
  spawnInteractive: jest.fn(),
});

describe('CommandInboundActivityRepository', () => {
  it('runs the configured command with the requested window', async () => {
    const runner = runnerOf({ stdout: '', stderr: '', exitCode: 0 });
    await new CommandInboundActivityRepository(
      runner,
      'activity-tool',
    ).readActivity({ sinceIso: 'from', untilIso: 'to' });
    expect(runner.runCommand).toHaveBeenCalledWith(
      'sh',
      ['-c', 'activity-tool --since "$1" --until "$2"', 'sh', 'from', 'to'],
      { timeout: 60000 },
    );
  });

  it.each([
    { result: { stdout: '', stderr: 'failed', exitCode: 7 }, expected: '7' },
    { result: new Error('runner failed'), expected: 'runner failed' },
  ])('reports command failures: $expected', async ({ result, expected }) => {
    const runner =
      result instanceof Error
        ? {
            runCommand: jest.fn().mockRejectedValue(result),
            spawnInteractive: jest.fn(),
          }
        : runnerOf(result);
    const output = await new CommandInboundActivityRepository(
      runner,
      'activity-tool',
    ).readActivity({ sinceIso: 'from', untilIso: 'to' });
    expect(output.records).toEqual([]);
    expect(output.problems).toHaveLength(1);
    expect(output.problems[0]).toContain(expected);
  });
});
