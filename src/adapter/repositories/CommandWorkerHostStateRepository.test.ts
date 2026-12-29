import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  buildWorkerHostStateScript,
  CommandWorkerHostStateRepository,
  parseWorkerHostStateOutput,
} from './CommandWorkerHostStateRepository';

const STATE_OUTPUT = [
  'memAvailableKib=37000000',
  'rootAvailableKib=6000000',
  'homeAvailableKib=2000000',
  'runQueueStateLine=1000 0 0 0 0 0 0 0 12 0 0 ok 0 0 0 0',
  'bootId=boot-a',
  'tdpmVersion=2.312.0',
].join('\n');

const runnerWith = (
  handler: (
    program: string,
    args: string[],
  ) => { stdout: string; stderr: string; exitCode: number } | Error,
): LocalCommandRunner & { calls: Array<[string, string[]]> } => {
  const calls: Array<[string, string[]]> = [];
  return {
    calls,
    runCommand: jest.fn(async (program: string, args: string[]) => {
      calls.push([program, args]);
      const result = handler(program, args);
      if (result instanceof Error) throw result;
      return result;
    }),
    spawnInteractive: jest.fn(),
  };
};

describe('parseWorkerHostStateOutput', () => {
  it('reads every fact from the one-connection output', () => {
    expect(parseWorkerHostStateOutput(STATE_OUTPUT)).toEqual({
      reachable: true,
      availableMemoryKib: 37000000,
      rootAvailableKib: 6000000,
      homeAvailableKib: 2000000,
      runQueueStateLine: '1000 0 0 0 0 0 0 0 12 0 0 ok 0 0 0 0',
      liveSessionCount: null,
      bootId: 'boot-a',
      tdpmVersion: '2.312.0',
    });
  });

  it('reads an empty fact as null', () => {
    expect(
      parseWorkerHostStateOutput('memAvailableKib=\nrunQueueStateLine=\n'),
    ).toMatchObject({
      availableMemoryKib: null,
      runQueueStateLine: null,
    });
  });
});

describe('buildWorkerHostStateScript', () => {
  it('quotes a configured run queue path as one shell word', () => {
    expect(buildWorkerHostStateScript("/run/it's/cpu.state")).toContain(
      "rq='/run/it'\\''s/cpu.state'",
    );
  });

  it('reads the host boot ID and installed version in the remote state script', () => {
    const script = buildWorkerHostStateScript(null);

    expect(script).toContain('bootId=');
    expect(script).toContain('tdpmVersion=');
    expect(script).toContain('.local/share/tdpm/current');
  });
});

describe('CommandWorkerHostStateRepository', () => {
  it('reads a remote host with one ssh connection and parses it', async () => {
    const runner = runnerWith(() => ({
      stdout: STATE_OUTPUT,
      stderr: '',
      exitCode: 0,
    }));
    const reading = await new CommandWorkerHostStateRepository(
      runner,
    ).readWorkerHostState({
      kind: 'remote',
      name: 'remote-a',
      address: 'remote-a.example.invalid',
      port: 2222,
      user: 'worker',
    });
    expect(runner.calls).toHaveLength(1);
    const [program, args] = runner.calls[0] ?? [];
    expect(program).toBe('ssh');
    expect(args).toEqual(
      expect.arrayContaining(['-p', '2222', 'worker@remote-a.example.invalid']),
    );
    expect(reading.reachable).toBe(true);
    expect(reading.rootAvailableKib).toBe(6000000);
  });

  it('reuses one ssh connection per host and allows a slow banner exchange', async () => {
    const runner = runnerWith(() => ({
      stdout: STATE_OUTPUT,
      stderr: '',
      exitCode: 0,
    }));
    await new CommandWorkerHostStateRepository(runner).readWorkerHostState({
      kind: 'remote',
      name: 'remote-a',
      address: 'remote-a.example.invalid',
      port: 2222,
      user: 'worker',
    });
    const [, args] = runner.calls[0] ?? [];
    expect(args).toEqual(
      expect.arrayContaining([
        'ControlMaster=auto',
        'ControlPersist=600',
        'ConnectTimeout=120',
      ]),
    );
    expect(args?.some((arg) => arg.startsWith('ControlPath='))).toBe(true);
  });

  it.each([
    {
      name: 'ssh exits non-zero',
      handler: () => ({ stdout: '', stderr: 'timed out', exitCode: 255 }),
    },
    { name: 'ssh cannot be started', handler: () => new Error('spawn failed') },
  ])('reports a remote host as unreachable when $name', async ({ handler }) => {
    const reading = await new CommandWorkerHostStateRepository(
      runnerWith(handler),
    ).readWorkerHostState({
      kind: 'remote',
      name: 'remote-a',
      address: 'remote-a.example.invalid',
      port: 22,
      user: 'worker',
    });
    expect(reading.reachable).toBe(false);
  });

  it('reads the main machine live session count from its command', async () => {
    const runner = runnerWith((program, args) =>
      args.includes('count-command')
        ? { stdout: '2\n', stderr: '', exitCode: 0 }
        : { stdout: STATE_OUTPUT, stderr: '', exitCode: 0 },
    );
    const reading = await new CommandWorkerHostStateRepository(
      runner,
    ).readWorkerHostState({
      kind: 'local',
      name: 'local',
      liveSessionCountCommand: 'count-command',
      runQueueStateFilePath: null,
    });
    expect(reading).toMatchObject({ reachable: true, liveSessionCount: 2 });
  });

  it('reports the main machine as unreachable when the live session count fails', async () => {
    const runner = runnerWith((_program, args) =>
      args.includes('count-command')
        ? { stdout: 'not a number', stderr: '', exitCode: 1 }
        : { stdout: STATE_OUTPUT, stderr: '', exitCode: 0 },
    );
    const reading = await new CommandWorkerHostStateRepository(
      runner,
    ).readWorkerHostState({
      kind: 'local',
      name: 'local',
      liveSessionCountCommand: 'count-command',
      runQueueStateFilePath: null,
    });
    expect(reading.reachable).toBe(false);
  });
});
