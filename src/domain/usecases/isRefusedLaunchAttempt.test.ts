import { isRefusedLaunchAttempt } from './isRefusedLaunchAttempt';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeLocalCommandRunner } from '../../adapter/repositories/NodeLocalCommandRunner';

const LOG_DIRECTORY = '/home/user/logs-aw';
const ISSUE = { org: 'o', repo: 'r', number: 919 };
const REFUSED_LINE =
  'CPU load average (58.74) above ceiling (nproc=12 x threshold=3); retry after 30 s; exiting without starting a worker';
const FINISHED_LINE = 'Claude command finished with exit code: 143';

const runnerWithLogs = (logs: Record<string, string>): LocalCommandRunner => ({
  runCommand: jest.fn((program: string, args: string[]) => {
    if (program === 'sh') {
      const listing = Object.keys(logs).join('\n');
      return Promise.resolve({ stdout: listing, stderr: '', exitCode: 0 });
    }
    if (program === 'tail') {
      const path = args[args.length - 1];
      const lines = logs[path].split('\n').filter((line) => line !== '');
      return Promise.resolve({
        stdout: `${lines[lines.length - 1]}\n`,
        stderr: '',
        exitCode: 0,
      });
    }
    return Promise.resolve({ stdout: '', stderr: '', exitCode: 1 });
  }),
  spawnInteractive: jest.fn(),
});

const logPath = (timestamp: string): string =>
  `${LOG_DIRECTORY}/o_r_919_${timestamp}.log`;

describe('isRefusedLaunchAttempt', () => {
  it.each<[string, Record<string, string>, boolean]>([
    [
      'the newest launch log ends with a spawn-gate refusal, so the launch was refused',
      {
        [logPath('20261227_101814')]: `Dispatch started\n${REFUSED_LINE}\n`,
      },
      true,
    ],
    [
      'the newest launch log ends with a finished worker, so the launch was not refused',
      {
        [logPath('20261227_101814')]: `Dispatch started\n${REFUSED_LINE}\n`,
        [logPath('20261227_102354')]: `Dispatch started\n${FINISHED_LINE}\n`,
      },
      false,
    ],
    [
      'an older refused log does not make a newer finished launch refused',
      {
        [logPath('20261227_083111')]: `Dispatch started\n${REFUSED_LINE}\n`,
        [logPath('20261227_110000')]: `Dispatch started\n${FINISHED_LINE}\n`,
      },
      false,
    ],
    ['no launch log at all is not a refused launch', {}, false],
    [
      'the newest launch log ends with a local refusal that exits immediately, so the launch was refused',
      {
        [logPath('20261227_101814')]:
          `Dispatch started\nCPU load average (58.74) above ceiling; exiting immediately\n`,
      },
      true,
    ],
    [
      'any retry-after refusal message is a refused launch',
      {
        [logPath('20261227_101814')]:
          'Launcher is busy; retry after 9 s; exiting without starting a worker\n',
      },
      true,
    ],
    ...[
      'This host takes no new worker: maintenance; exiting immediately',
      'CPU load average (58.74) above ceiling; exiting immediately',
      'Available memory (512 MB) below floor; exiting immediately',
      'GraphQL rate limit low (remaining=4); exiting immediately',
      'Host is swapping or I/O bound (swap=16 KB/s, procs_blocked=7.00; limits=500 KB/s/1); exiting immediately',
    ].map((line): [string, Record<string, string>, boolean] => [
      `${line} is a spawn-gate refusal`,
      { [logPath('20261227_101814')]: `${line}\n` },
      true,
    ]),
    [
      'an API credential failure is not a refused launch',
      {
        [logPath('20261227_101814')]:
          'gh api rate_limit failed ({"message":"Bad credentials"}); exiting immediately\n',
      },
      false,
    ],
    [
      'a multiline API credential failure is not a refused launch',
      {
        [logPath('20261227_101814')]:
          'gh api rate_limit failed ({\n  "message": "Bad credentials"\n}gh: Bad credentials (HTTP 401)); exiting immediately\n',
      },
      false,
    ],
  ])('%s', async (_label, logs, expectedRefused) => {
    const runner = runnerWithLogs(logs);

    expect(await isRefusedLaunchAttempt(ISSUE, runner, LOG_DIRECTORY)).toBe(
      expectedRefused,
    );
  });

  it('is not a refused launch when no log directory is configured', async () => {
    const runner = runnerWithLogs({
      [logPath('20261227_101814')]: `${REFUSED_LINE}\n`,
    });

    expect(await isRefusedLaunchAttempt(ISSUE, runner, null)).toBe(false);
  });

  it('throws instead of judging the launch when the aw log directory cannot be listed', async () => {
    const runner: LocalCommandRunner = {
      runCommand: jest.fn(() =>
        Promise.resolve({
          stdout: '',
          stderr: 'permission denied',
          exitCode: 1,
        }),
      ),
      spawnInteractive: jest.fn(),
    };

    await expect(
      isRefusedLaunchAttempt(ISSUE, runner, LOG_DIRECTORY),
    ).rejects.toThrow('could not list aw logs');
  });

  it('throws instead of judging the launch when the newest log cannot be read', async () => {
    const runner: LocalCommandRunner = {
      runCommand: jest.fn((program: string) =>
        Promise.resolve(
          program === 'sh'
            ? { stdout: logPath('20261227_101814'), stderr: '', exitCode: 0 }
            : { stdout: '', stderr: 'no such file', exitCode: 1 },
        ),
      ),
      spawnInteractive: jest.fn(),
    };

    await expect(
      isRefusedLaunchAttempt(ISSUE, runner, LOG_DIRECTORY),
    ).rejects.toThrow('could not read the last line');
  });

  it('finds a launch log through a symbolic-link log directory with the real command runner', async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'tdpm-refused-'));
    const logDirectory = join(rootDirectory, 'logs');
    const linkedDirectory = join(rootDirectory, 'logs-link');
    const logFile = join(logDirectory, 'o_r_919_20261227_101814');
    try {
      await mkdir(logDirectory);
      await writeFile(logFile, `${REFUSED_LINE}\n`);
      await symlink(logDirectory, linkedDirectory, 'dir');

      expect(
        await isRefusedLaunchAttempt(
          ISSUE,
          new NodeLocalCommandRunner(),
          linkedDirectory,
        ),
      ).toBe(true);
    } finally {
      await rm(rootDirectory, { recursive: true, force: true });
    }
  });
});
