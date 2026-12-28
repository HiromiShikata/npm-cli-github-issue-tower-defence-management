import { isSignalTerminatedSession } from './isSignalTerminatedSession';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeLocalCommandRunner } from '../../adapter/repositories/NodeLocalCommandRunner';

const ISSUE = { org: 'o', repo: 'r', number: 919 };
const LOG_DIRECTORY = '/home/user/logs-aw';

const logPath = (timestamp: string): string =>
  `${LOG_DIRECTORY}/o_r_919_${timestamp}`;

const runnerWithLogs = (logs: Record<string, string>): LocalCommandRunner => ({
  runCommand: jest.fn((program: string, args: string[]) => {
    if (program === 'sh') {
      return Promise.resolve({
        stdout: Object.keys(logs).join('\n'),
        stderr: '',
        exitCode: 0,
      });
    }
    if (program === 'tail') {
      const path = args[args.length - 1];
      const lineCount = Number(args[args.indexOf('-n') + 1]);
      const log = logs[path];
      const hasTrailingNewline = log.endsWith('\n');
      const lines = log.split(/\r?\n/);
      if (hasTrailingNewline) lines.pop();
      const tailedLines = lines.slice(-lineCount);
      return Promise.resolve({
        stdout: `${tailedLines.join('\n')}${hasTrailingNewline ? '\n' : ''}`,
        stderr: '',
        exitCode: 0,
      });
    }
    if (program === 'grep') {
      const path = args[args.length - 1];
      const log = logs[path];
      const pattern = args[args.length - 2];
      const matchingLines = log
        .split(/\r?\n/)
        .filter((line) => line.length > 0 && new RegExp(pattern).test(line));
      return Promise.resolve({
        stdout: matchingLines.join('\n'),
        stderr: '',
        exitCode: matchingLines.length > 0 ? 0 : 1,
      });
    }
    return Promise.resolve({ stdout: '', stderr: '', exitCode: 1 });
  }),
  spawnInteractive: jest.fn(),
});

describe('isSignalTerminatedSession', () => {
  it.each([
    ['Worker scope unit ended with exit code 129', true],
    ['Worker scope unit ended with exit code 130', true],
    ['Worker scope unit ended with exit code 137', true],
    ['Worker scope unit ended with exit code 143', true],
    ['Claude command finished with exit code: 129', true],
    ['Codex command finished with exit code: 143', true],
    ['Worker scope unit ended with exit code 0', false],
    ['Claude command finished with exit code: 1', false],
    [
      'ordinary output containing Worker scope unit ended with exit code 143',
      false,
    ],
  ])(
    'classifies the newest log ending %s as %s',
    async (lastLine, expected) => {
      const runner = runnerWithLogs({
        [logPath('20261227_101814')]: `earlier\n${lastLine}\n`,
      });

      await expect(
        isSignalTerminatedSession(ISSUE, runner, LOG_DIRECTORY),
      ).resolves.toBe(expected);
    },
  );

  it.each([
    {
      name: 'ignores a later scope signal after a command exit 0 beyond 20 lines',
      lines: [
        'Claude command finished with exit code: 0',
        ...Array.from({ length: 20 }, (_, index) => `line ${index}`),
        'Worker scope general ended with exit code 143',
      ],
      expected: false,
    },
    {
      name: 'ignores a later scope signal after a command exit 0 within 20 lines',
      lines: [
        'Claude command finished with exit code: 0',
        'line 0',
        'Worker scope general ended with exit code 143',
      ],
      expected: false,
    },
    {
      name: 'uses a command signal even when a later scope exit is beyond 20 lines',
      lines: [
        'Codex command finished with exit code: 143',
        ...Array.from({ length: 20 }, (_, index) => `line ${index}`),
        'Worker scope general ended with exit code 1',
      ],
      expected: true,
    },
    {
      name: 'uses a command signal even when a later scope exit is within 20 lines',
      lines: [
        'Codex command finished with exit code: 143',
        'line 0',
        'Worker scope general ended with exit code 0',
      ],
      expected: true,
    },
    {
      name: 'uses a scope signal when no command finish line exists',
      lines: [
        'earlier output',
        'Worker scope general ended with exit code 143',
      ],
      expected: true,
    },
  ])('$name', async ({ lines, expected }) => {
    await expect(
      isSignalTerminatedSession(
        ISSUE,
        runnerWithLogs({
          [logPath('20261227_101814')]: `${lines.join('\n')}\n`,
        }),
        LOG_DIRECTORY,
      ),
    ).resolves.toBe(expected);
  });

  it.each([
    ['no launch log', {}],
    ['no configured directory', { [logPath('20261227_101814')]: 'x\n' }],
  ])('returns false for %s', async (_label, logs) => {
    await expect(
      isSignalTerminatedSession(
        ISSUE,
        runnerWithLogs(logs),
        _label === 'no configured directory' ? null : LOG_DIRECTORY,
      ),
    ).resolves.toBe(false);
  });

  it('uses the newest log by name', async () => {
    await expect(
      isSignalTerminatedSession(
        ISSUE,
        runnerWithLogs({
          [logPath('20261227_101814')]:
            'Claude command finished with exit code: 143\n',
          [logPath('20261227_102354')]: 'finished with exit code 0\n',
        }),
        LOG_DIRECTORY,
      ),
    ).resolves.toBe(false);
  });

  it('throws when logs cannot be listed or the newest log cannot be read', async () => {
    const listingFailure = runnerWithLogs({});
    listingFailure.runCommand = jest.fn().mockResolvedValue({
      stdout: '',
      stderr: 'permission denied',
      exitCode: 1,
    });
    await expect(
      isSignalTerminatedSession(ISSUE, listingFailure, LOG_DIRECTORY),
    ).rejects.toThrow();

    const readFailure = runnerWithLogs({
      [logPath('20261227_101814')]: 'unused',
    });
    readFailure.runCommand = jest.fn((program: string) =>
      Promise.resolve(
        program === 'sh'
          ? { stdout: logPath('20261227_101814'), stderr: '', exitCode: 0 }
          : { stdout: '', stderr: 'no such file', exitCode: 1 },
      ),
    );
    await expect(
      isSignalTerminatedSession(ISSUE, readFailure, LOG_DIRECTORY),
    ).rejects.toThrow();
  });

  it('reads logs through a symbolic-link directory with the real command runner', async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'tdpm-signal-'));
    const logDirectory = join(rootDirectory, 'logs');
    const linkedDirectory = join(rootDirectory, 'logs-link');
    const logFile = join(logDirectory, 'o_r_919_20261227_101814');
    try {
      await mkdir(logDirectory);
      await writeFile(logFile, 'Claude command finished with exit code: 130\n');
      await symlink(logDirectory, linkedDirectory, 'dir');

      await expect(
        isSignalTerminatedSession(
          ISSUE,
          new NodeLocalCommandRunner(),
          linkedDirectory,
        ),
      ).resolves.toBe(true);
    } finally {
      await rm(rootDirectory, { recursive: true, force: true });
    }
  });
});
