import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { LocalCommandDispatchHostLoadRepository } from './LocalCommandDispatchHostLoadRepository';

const createRunner = () => {
  const runCommand = jest.fn<
    ReturnType<LocalCommandRunner['runCommand']>,
    Parameters<LocalCommandRunner['runCommand']>
  >();
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: jest.fn(),
  };
  return { runner, runCommand };
};

describe('LocalCommandDispatchHostLoadRepository', () => {
  it.each([
    {
      localOnly: false,
      output: 'remote 2.5 4\nlocal 12 4\n',
      env: {},
      expected: [
        { hostName: 'remote', load1: 2.5, cpuCount: 4 },
        { hostName: 'local', load1: 12, cpuCount: 4 },
      ],
    },
    {
      localOnly: true,
      output: 'local 1 8\n',
      env: { AW_RUN_LOCAL_ONLY: '1' },
      expected: [{ hostName: 'local', load1: 1, cpuCount: 8 }],
    },
  ])(
    'runs aw and parses host readings',
    async ({ localOnly, output, env, expected }) => {
      const { runner, runCommand } = createRunner();
      runCommand.mockResolvedValue({
        stdout: output,
        stderr: '',
        exitCode: 0,
      });

      await expect(
        new LocalCommandDispatchHostLoadRepository(runner).getDispatchHostLoads(
          { localOnly },
        ),
      ).resolves.toEqual(expected);
      expect(runCommand).toHaveBeenCalledWith(
        'aw',
        ['--print-dispatch-host-load'],
        { env, timeout: 60000 },
      );
    },
  );

  it('ignores malformed and invalid readings', async () => {
    const { runner, runCommand } = createRunner();
    runCommand.mockResolvedValue({
      stdout: 'bad\nremote NaN 4\nremote -1 4\nremote 1 0\nremote 1.5 4\n',
      stderr: '',
      exitCode: 0,
    });

    await expect(
      new LocalCommandDispatchHostLoadRepository(runner).getDispatchHostLoads({
        localOnly: false,
      }),
    ).resolves.toEqual([{ hostName: 'remote', load1: 1.5, cpuCount: 4 }]);
  });

  it('reports a non-zero command result', async () => {
    const { runner, runCommand } = createRunner();
    runCommand.mockResolvedValue({
      stdout: 'partial',
      stderr: ' ssh failed \n',
      exitCode: 7,
    });

    await expect(
      new LocalCommandDispatchHostLoadRepository(runner).getDispatchHostLoads({
        localOnly: false,
      }),
    ).rejects.toThrow('exit code 7: ssh failed');
  });

  it('reports output with no parsable host reading', async () => {
    const { runner, runCommand } = createRunner();
    runCommand.mockResolvedValue({
      stdout: 'garbage\n',
      stderr: '',
      exitCode: 0,
    });

    await expect(
      new LocalCommandDispatchHostLoadRepository(runner).getDispatchHostLoads({
        localOnly: false,
      }),
    ).rejects.toThrow('no parsable host load line: garbage');
  });

  it('propagates runner rejection', async () => {
    const { runner, runCommand } = createRunner();
    const error = new Error('runner unavailable');
    runCommand.mockRejectedValue(error);

    await expect(
      new LocalCommandDispatchHostLoadRepository(runner).getDispatchHostLoads({
        localOnly: false,
      }),
    ).rejects.toBe(error);
  });
});
