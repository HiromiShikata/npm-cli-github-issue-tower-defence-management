import { isRefusedLaunchAttempt } from './isRefusedLaunchAttempt';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';

const LOG_DIRECTORY = '/home/hiromi/logs-aw';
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

  it('is not a refused launch when the aw log directory cannot be listed', async () => {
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
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    expect(await isRefusedLaunchAttempt(ISSUE, runner, LOG_DIRECTORY)).toBe(
      false,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not list aw logs'),
    );
    warn.mockRestore();
  });

  it('is not a refused launch when the newest log cannot be read', async () => {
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
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    expect(await isRefusedLaunchAttempt(ISSUE, runner, LOG_DIRECTORY)).toBe(
      false,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not read the last line'),
    );
    warn.mockRestore();
  });
});
