import { execFileSync } from 'child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import os from 'os';
import path from 'path';
import { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  WorkerHost,
  WorkerHostLivenessReading,
} from '../../domain/usecases/adapter-interfaces/WorkerLaunchLivenessRepository';
import {
  parseLaunchLivenessOutput,
  SshWorkerLaunchLivenessRepository,
  WORKER_HOST_STATE_SCRIPT,
} from './SshWorkerLaunchLivenessRepository';

const HOST: WorkerHost = {
  name: 'worker-a',
  address: '192.0.2.10',
  port: 2222,
  user: 'tdpm',
  tdpmBin: 'tdpm',
};

const createRunner = (
  result: { stdout: string; stderr: string; exitCode: number } | Error,
): LocalCommandRunner & {
  calls: Array<{ program: string; args: string[] }>;
} => {
  const calls: Array<{ program: string; args: string[] }> = [];
  return {
    calls,
    runCommand: async (program, args) => {
      calls.push({ program, args });
      if (result instanceof Error) throw result;
      return result;
    },
    spawnInteractive: () => undefined,
  };
};

const readStartTimeOfProcess = (pid: number): string => {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fieldsAfterCommand = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return fieldsAfterCommand[19];
};

describe('SshWorkerLaunchLivenessRepository', () => {
  it('opens one ssh connection per host read and passes the host address, user, and port', async () => {
    const runner = createRunner({ stdout: '', stderr: '', exitCode: 255 });
    const repository = new SshWorkerLaunchLivenessRepository(runner);

    await repository.readLaunchLiveness(HOST);

    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0].program).toBe('ssh');
    expect(runner.calls[0].args).toEqual(
      expect.arrayContaining(['-p', '2222', 'tdpm@192.0.2.10']),
    );
  });

  it('reports every failure to connect as unknown, so the host is never judged stopped', async () => {
    const cases: Array<{ name: string; runner: LocalCommandRunner }> = [
      {
        name: 'ssh exits with a connection failure',
        runner: createRunner({
          stdout: '',
          stderr: 'timed out',
          exitCode: 255,
        }),
      },
      {
        name: 'ssh cannot be started at all',
        runner: createRunner(new Error('spawn ssh ENOENT')),
      },
    ];
    for (const testCase of cases) {
      const state = await new SshWorkerLaunchLivenessRepository(
        testCase.runner,
      ).readLaunchLiveness(HOST);
      expect({ name: testCase.name, kind: state.kind }).toEqual({
        name: testCase.name,
        kind: 'unknown',
      });
    }
  });

  it('parses boot ID, clock, launch records, and running owners from the host output', () => {
    const record = JSON.stringify({
      launchId: 'launch-1',
      issueUrl: 'https://github.com/user/repo/issues/10',
      bootId: 'boot-1',
      pid: 4321,
      pidStartTime: 900001,
      endedAt: null,
      endReason: null,
      exitCode: null,
    });
    const state = parseLaunchLivenessOutput(
      [
        'BOOT\tboot-1',
        'NOW\t1800000000',
        `LAUNCH\t${record}\t900001\t1799999940`,
        'OWNER\thttps://github.com/user/repo/issues/10',
      ].join('\n'),
    );
    expect(state).toEqual<WorkerHostLivenessReading>({
      kind: 'reachable',
      bootId: 'boot-1',
      nowEpochSeconds: 1800000000,
      launches: [
        {
          launchId: 'launch-1',
          issueUrl: 'https://github.com/user/repo/issues/10',
          bootId: 'boot-1',
          pid: 4321,
          pidStartTime: '900001',
          liveProcessStartTime: '900001',
          endedAt: null,
          endReason: null,
          exitCode: null,
          logLastModifiedEpochSeconds: 1799999940,
        },
      ],
      runningIssueUrls: ['https://github.com/user/repo/issues/10'],
    });
  });

  it('treats output without a boot ID as unknown', () => {
    expect(parseLaunchLivenessOutput('NOW\t1800000000').kind).toBe('unknown');
  });

  it('runs the host script against real launch records and reports a live process as live', () => {
    const stateHome = mkdtempSync(path.join(os.tmpdir(), 'tdpm-host-state-'));
    try {
      const launchDirectory = path.join(stateHome, 'aw-launches');
      mkdirSync(launchDirectory, { recursive: true });
      const logFilePath = path.join(stateHome, 'worker.log');
      writeFileSync(logFilePath, 'running\n');
      const bootId = readFileSync(
        '/proc/sys/kernel/random/boot_id',
        'utf8',
      ).trim();
      const liveStart = readStartTimeOfProcess(process.pid);
      writeFileSync(
        path.join(launchDirectory, 'live-launch.json'),
        JSON.stringify({
          launchId: 'live-launch',
          issueUrl: 'https://github.com/user/repo/issues/10',
          bootId,
          pid: process.pid,
          pidStartTime: Number(liveStart),
          logFilePath,
          endedAt: null,
          endReason: null,
          exitCode: null,
        }),
      );
      const stdout = execFileSync('sh', ['-c', WORKER_HOST_STATE_SCRIPT], {
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          XDG_STATE_HOME: stateHome,
        },
        encoding: 'utf8',
      });

      const state = parseLaunchLivenessOutput(stdout);

      expect(state.kind).toBe('reachable');
      if (state.kind !== 'reachable') return;
      expect(state.bootId).toBe(bootId);
      expect(state.launches).toHaveLength(1);
      expect(state.launches[0].launchId).toBe('live-launch');
      expect(state.launches[0].liveProcessStartTime).toBe(liveStart);
      expect(state.launches[0].pidStartTime).toBe(liveStart);
      expect(state.launches[0].logLastModifiedEpochSeconds).not.toBeNull();
    } finally {
      rmSync(stateHome, { recursive: true, force: true });
    }
  });
});
