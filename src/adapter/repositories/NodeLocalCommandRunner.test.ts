const mockExecFileAsync = jest.fn();
type MockSpawnSyncResult = Pick<
  ReturnType<typeof import('child_process').spawnSync>,
  'error' | 'status'
> &
  Partial<Pick<ReturnType<typeof import('child_process').spawnSync>, 'signal'>>;
const mockSpawnSync = jest.fn<
  MockSpawnSyncResult,
  Parameters<typeof import('child_process').spawnSync>
>();

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('child_process', () => ({
  execFile: jest.fn(),
  spawn: (...args: Parameters<typeof import('child_process').spawn>) =>
    jest
      .requireActual<typeof import('child_process')>('child_process')
      .spawn(...args),
  spawnSync: jest.fn(
    (...args: Parameters<typeof import('child_process').spawnSync>) => {
      return mockSpawnSync(...args);
    },
  ),
}));

jest.mock('util', () => ({
  promisify: jest.fn(() => mockExecFileAsync),
}));

import { NodeLocalCommandRunner } from './NodeLocalCommandRunner';

describe('NodeLocalCommandRunner', () => {
  let runner: NodeLocalCommandRunner;

  beforeEach(() => {
    jest.clearAllMocks();
    runner = new NodeLocalCommandRunner();
  });

  describe('runCommand', () => {
    it('runs a child process in the requested working directory', async () => {
      const temporaryDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'command-runner-cwd-'),
      );
      const actualChildProcess =
        jest.requireActual<typeof import('child_process')>('child_process');
      const actualUtil = jest.requireActual<typeof import('util')>('util');
      const realExecFile = actualUtil.promisify(actualChildProcess.execFile);
      mockExecFileAsync.mockImplementation(
        (
          program: string,
          args: string[],
          options: Parameters<typeof actualChildProcess.execFile>[2],
        ) => realExecFile(program, args, options),
      );
      try {
        const result = await Reflect.apply(runner.runCommand, runner, [
          process.execPath,
          ['-e', 'process.stdout.write(process.cwd())'],
          { cwd: temporaryDirectory },
        ]);
        expect(result.stdout).toBe(temporaryDirectory);
      } finally {
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
      }
    });

    it('unsets requested inherited environment names before spawning a child', async () => {
      const originalApiKey = process.env.ANTHROPIC_API_KEY;
      process.env.ANTHROPIC_API_KEY = 'dummy';
      const actualChildProcess =
        jest.requireActual<typeof import('child_process')>('child_process');
      const actualUtil = jest.requireActual<typeof import('util')>('util');
      const realExecFile = actualUtil.promisify(actualChildProcess.execFile);
      mockExecFileAsync.mockImplementation(
        (
          program: string,
          args: string[],
          options: Parameters<typeof actualChildProcess.execFile>[2],
        ) => realExecFile(program, args, options),
      );
      try {
        const absent = await runner.runCommand(
          process.execPath,
          [
            '-e',
            'process.stdout.write(process.env.ANTHROPIC_API_KEY === undefined ? "absent" : "present")',
          ],
          { unsetEnvNames: ['ANTHROPIC_API_KEY'] },
        );
        const present = await runner.runCommand(
          process.execPath,
          [
            '-e',
            'process.stdout.write(process.env.ANTHROPIC_API_KEY === undefined ? "absent" : "present")',
          ],
          { env: { ANTHROPIC_API_KEY: 'dummy' } },
        );
        expect(absent.stdout).toBe('absent');
        expect(present.stdout).toBe('present');
      } finally {
        if (originalApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
        else process.env.ANTHROPIC_API_KEY = originalApiKey;
      }
    });

    it('returns at the backstop timeout when a detached child holds stdout open', async () => {
      const resultPromise = runner.runCommand(
        'sh',
        ['-c', 'setsid sleep 20 & sleep 20'],
        { killProcessGroup: true, timeout: 300 },
      );
      const result = await Promise.race([
        resultPromise,
        new Promise<never>((_, reject) =>
          globalThis.setTimeout(
            () => reject(new Error('command runner did not return')),
            5000,
          ),
        ),
      ]);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toBe('upload timed out');
    }, 15000);

    it('should execute command successfully', async () => {
      mockExecFileAsync.mockResolvedValue({
        stdout: 'command output',
        stderr: '',
      });

      const result = await runner.runCommand('echo', ['"test"']);

      expect(result).toEqual({
        stdout: 'command output',
        stderr: '',
        exitCode: 0,
      });
      expect(mockExecFileAsync).toHaveBeenCalledWith('echo', ['"test"'], {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 256,
      });
    });

    it('kills a long-running command after five minutes and reports a timeout', async () => {
      const timeoutError = Object.assign(new Error('Command timed out'), {
        code: 1,
        killed: true,
        signal: 'SIGTERM',
        stdout: '',
        stderr: '',
      });
      mockExecFileAsync.mockRejectedValue(timeoutError);

      const result = await runner.runCommand('upload-file-to-gh-issue', [
        '--output-format=jsonl',
        '/tmp/attachment.png',
        'https://github.com/o/r/issues/1',
      ]);

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'upload-file-to-gh-issue',
        [
          '--output-format=jsonl',
          '/tmp/attachment.png',
          'https://github.com/o/r/issues/1',
        ],
        expect.objectContaining({
          timeout: 300000,
          killSignal: 'SIGTERM',
        }),
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/timed out/i);
    });

    it('should handle command errors with exit code', async () => {
      const error = Object.assign(new Error('Command failed'), {
        code: 2,
        stdout: 'partial output',
        stderr: 'error message',
      });
      mockExecFileAsync.mockRejectedValue(error);

      const result = await runner.runCommand('invalid-command', []);

      expect(result).toEqual({
        stdout: 'partial output',
        stderr: 'error message',
        exitCode: 2,
      });
    });

    it('preserves a numeric scanner exit code of 1', async () => {
      const error = Object.assign(new Error('Vulnerabilities found'), {
        code: 1,
        stdout: '',
        stderr: '',
      });
      mockExecFileAsync.mockRejectedValue(error);

      const result = await runner.runCommand('osv-scanner', []);

      expect(result).toEqual({
        stdout: '',
        stderr: '',
        exitCode: 1,
      });
    });

    it('rejects when the command could not start', async () => {
      const error = Object.assign(new Error('Command failed'), {
        code: 'ENOENT',
        stdout: '',
        stderr: 'command not found',
      });
      mockExecFileAsync.mockRejectedValue(error);

      await expect(runner.runCommand('nonexistent', [])).rejects.toBe(error);
    });

    it('should report the reason when the command did not exit with a numeric status', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const error = Object.assign(new Error('Command failed'), {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        stdout: 'truncated output',
        stderr: '',
      });
      mockExecFileAsync.mockRejectedValue(error);

      await expect(runner.runCommand('osv-scanner', [])).rejects.toBe(error);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'osv-scanner did not exit with a numeric status: ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      );
      consoleErrorSpy.mockRestore();
    });

    it('rejects when the command was killed by a signal', async () => {
      const error = Object.assign(new Error('Command failed: SIGKILL'), {
        code: null,
        signal: 'SIGKILL',
        killed: false,
        stdout: '',
        stderr: '',
      });
      mockExecFileAsync.mockRejectedValue(error);

      await expect(runner.runCommand('osv-scanner', [])).rejects.toBe(error);
    });

    it('should throw error if error format is unexpected', async () => {
      mockExecFileAsync.mockRejectedValue(new Error('Unexpected error'));

      await expect(runner.runCommand('command', [])).rejects.toThrow(
        'Unexpected error',
      );
    });
  });

  describe('spawnInteractive', () => {
    it('calls spawnSync with stdio inherit', () => {
      runner.spawnInteractive('tmux', ['attach-session', '-t', '=wq7x3mk']);

      expect(mockSpawnSync).toHaveBeenCalledWith(
        'tmux',
        ['attach-session', '-t', '=wq7x3mk'],
        { stdio: 'inherit' },
      );
    });
  });

  it('reports spawnInteractive errors and non-zero statuses to the caller', () => {
    mockSpawnSync.mockReturnValueOnce({
      error: new Error('spawn denied'),
      status: null,
    });
    expect(() => runner.spawnInteractive('tmux', ['attach-session'])).toThrow(
      'spawn denied',
    );

    mockSpawnSync.mockReturnValueOnce({ error: undefined, status: 1 });
    expect(() => runner.spawnInteractive('tmux', ['attach-session'])).toThrow(
      /exit code 1/,
    );
  });
});
