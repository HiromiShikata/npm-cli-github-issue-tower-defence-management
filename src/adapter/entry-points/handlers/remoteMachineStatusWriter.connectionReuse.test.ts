import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import {
  buildSshInvocation,
  defaultRemoteCommandRunner,
  REMOTE_SUBAGENT_FACTS_COMMAND,
  writeRemoteMachineStatus,
} from './remoteMachineStatusWriter';

const temporaryPaths: string[] = [];

const makeTempDirectory = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 's-'));
  temporaryPaths.push(directory);
  return directory;
};

const makeHostFile = (hosts: string): string => {
  const directory = makeTempDirectory();
  const filePath = path.join(directory, 'worker-hosts.yml');
  fs.writeFileSync(filePath, hosts);
  return filePath;
};

const host = {
  name: 'worker-a',
  address: '192.0.2.10',
  port: 2222,
  user: 'worker-user',
};

const metricsOutput = [
  'MemTotal: 1000 kB',
  'MemAvailable: 750 kB',
  'SwapTotal: 1000 kB',
  'SwapFree: 750 kB',
  '#TDPM-SEP',
  'cpu  100 0 100 800 0 0 0 0 0 0',
  'cpu  130 0 130 840 0 0 0 0 0 0',
  '#TDPM-SEP',
  '3.5 2.5 1.5 1/100 200',
  '#TDPM-SEP',
  '1000 200 200',
  '#TDPM-SEP',
  'procs_blocked 7',
  '#TDPM-SEP',
  '1798455643 12 0 30.41 1156 3 0 0 24.13 21 1798455622 1 33681776640 1000000 0.40 78',
  '#TDPM-SEP',
  'some avg10=41.73 avg60=32.95 avg300=33.76 total=17568765422',
  '#TDPM-SEP',
  '202603.example.com',
  '#TDPM-SEP',
  'user_usec 1000',
  '#TDPM-SEP',
  '8',
].join('\n');

const factsOutput = '';

const isFactsCommand = (invocation: { args: string[] }): boolean =>
  invocation.args.includes(REMOTE_SUBAGENT_FACTS_COMMAND);

const runMeasurement = async (
  controlSocketDirectory: string,
  runRemoteCommand: (
    invocation: { file: string; args: string[] },
    timeoutMs: number,
  ) => Promise<string>,
  reportError?: (message: string) => void,
  workerHostsPath = makeHostFile(
    'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
  ),
): Promise<void> => {
  const dashboardDataDir = makeTempDirectory();
  await writeRemoteMachineStatus({
    dashboardDataDir,
    workerHostsPath,
    workerLogDirectory: makeTempDirectory(),
    sshControlSocketDirectory: controlSocketDirectory,
    runRemoteCommand,
    reportError,
    now: new Date('2026-11-25T00:00:00.000Z'),
  });
};

afterEach(() => {
  jest.restoreAllMocks();
  for (const temporaryPath of temporaryPaths.splice(0)) {
    fs.rmSync(temporaryPath, { recursive: true, force: true });
  }
});

describe('SSH connection reuse', () => {
  it.each([
    ['reports trimmed stderr', '  warning text  ', 'warning text'],
    ['does not report empty stderr', '', undefined],
  ])(
    'defaultRemoteCommandRunner %s on a successful command',
    async (_label, stderr, expectedWarning) => {
      const reportWarning = jest.fn<void, [string]>();
      const invocation = {
        file: '/bin/sh',
        args: ['-c', `printf output; printf '%s' '${stderr}' >&2`],
      };

      await expect(
        defaultRemoteCommandRunner(invocation, 2000, reportWarning),
      ).resolves.toBe('output');

      if (expectedWarning === undefined)
        expect(reportWarning).not.toHaveBeenCalled();
      else expect(reportWarning).toHaveBeenCalledWith(expectedWarning);
    },
  );

  it('builds the documented multiplexed invocation', () => {
    const controlSocketPath = path.join('/tmp', 's-1234567890abcdef');
    expect(buildSshInvocation(host, 'printf test', controlSocketPath)).toEqual({
      file: 'ssh',
      args: [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=5',
        '-o',
        'ControlMaster=auto',
        '-o',
        'ControlPersist=600',
        '-o',
        `ControlPath=${controlSocketPath}`,
        '-o',
        'ServerAliveInterval=4',
        '-o',
        'ServerAliveCountMax=2',
        '-p',
        '2222',
        'worker-user@192.0.2.10',
        'printf test',
      ],
    });
  });

  it('uses one stable per-host control path for both commands and separates hosts', async () => {
    const controlSocketDirectory = makeTempDirectory();
    const secondHostFile = makeHostFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n  - name: worker-b\n    address: 192.0.2.11\n    port: 2222\n    user: worker-user\n',
    );
    const invocations: Array<{ file: string; args: string[] }> = [];
    const runner = jest.fn(
      async (invocation: { file: string; args: string[] }) => {
        invocations.push(invocation);
        return isFactsCommand(invocation) ? factsOutput : metricsOutput;
      },
    );

    await runMeasurement(
      controlSocketDirectory,
      runner,
      undefined,
      secondHostFile,
    );

    const controlPaths = invocations.map((invocation) =>
      invocation.args.find((argument) => argument.startsWith('ControlPath=')),
    );
    expect(controlPaths).toHaveLength(4);
    expect(controlPaths[0]).toBe(controlPaths[1]);
    expect(controlPaths[2]).toBe(controlPaths[3]);
    expect(controlPaths[0]).not.toBe(controlPaths[2]);
    expect(controlPaths[0]).toBe(
      `ControlPath=${path.join(
        controlSocketDirectory,
        crypto
          .createHash('sha256')
          .update('worker-user@192.0.2.10:2222')
          .digest('hex')
          .slice(0, 16),
      )}`,
    );
  });

  it.each([
    ['directory cannot be created', 'not-a-directory'],
    ['path is a symlink', 'symlink'],
    ['directory is owned by another user', 'owned-by-another-user'],
    ['socket path is too long', 'too-long'],
    ['a non-socket entry occupies the socket path', 'non-socket-entry'],
  ])('falls back to a new connection for %s', async (_label, reason) => {
    const parent = makeTempDirectory();
    let controlSocketDirectory = path.join(parent, 'control');
    if (reason === 'not-a-directory') {
      fs.writeFileSync(controlSocketDirectory, 'file');
    } else if (reason === 'symlink') {
      fs.mkdirSync(controlSocketDirectory);
      const link = path.join(parent, 'link');
      fs.symlinkSync(controlSocketDirectory, link);
      controlSocketDirectory = link;
    } else if (reason === 'owned-by-another-user') {
      fs.mkdirSync(controlSocketDirectory);
      const getuid = process.getuid;
      if (getuid === undefined)
        throw new Error('process.getuid is unavailable');
      jest.spyOn(process, 'getuid').mockReturnValue(getuid() + 1);
    } else {
      fs.mkdirSync(controlSocketDirectory);
      if (reason === 'too-long') {
        controlSocketDirectory = path.join(
          controlSocketDirectory,
          'x'.repeat(80),
        );
        fs.mkdirSync(controlSocketDirectory);
      } else {
        const socketPath = path.join(
          controlSocketDirectory,
          crypto
            .createHash('sha256')
            .update('worker-user@192.0.2.10:2222')
            .digest('hex')
            .slice(0, 16),
        );
        fs.writeFileSync(socketPath, 'not a socket');
      }
    }
    const reportError = jest.fn<void, [string]>();
    const invocations: Array<{ file: string; args: string[] }> = [];
    const runner = jest.fn(
      async (invocation: { file: string; args: string[] }) => {
        invocations.push(invocation);
        return isFactsCommand(invocation) ? factsOutput : metricsOutput;
      },
    );

    await runMeasurement(controlSocketDirectory, runner, reportError);

    expect(
      invocations.every(
        (invocation) => !invocation.args.includes('ControlMaster=auto'),
      ),
    ).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][0]).toMatch(
      /^ssh connection reuse is unavailable: /,
    );
  });

  it('retries once without multiplexing after a listener error', async () => {
    const controlSocketDirectory = makeTempDirectory();
    const reportError = jest.fn<void, [string]>();
    const invocations: Array<{ file: string; args: string[] }> = [];
    let metricsAttempts = 0;
    const runner = jest.fn(
      async (invocation: { file: string; args: string[] }) => {
        invocations.push(invocation);
        if (!isFactsCommand(invocation)) {
          metricsAttempts += 1;
          if (metricsAttempts === 1)
            throw new Error('unix_listener: too long for Unix domain socket');
          return metricsOutput;
        }
        return factsOutput;
      },
    );

    await runMeasurement(controlSocketDirectory, runner, reportError);

    expect(invocations).toHaveLength(3);
    expect(invocations[0].args).toContain('ControlMaster=auto');
    expect(invocations[1].args).not.toContain('ControlMaster=auto');
    expect(invocations[2].args).not.toContain('ControlMaster=auto');
    expect(reportError).toHaveBeenCalledWith(
      expect.stringMatching(
        /^ssh connection reuse is unavailable: .*unix_listener/,
      ),
    );
  });

  it.each([
    ['check succeeds', true],
    ['check fails and removes the socket', false],
  ])(
    'checks an existing socket when a multiplexed command fails and %s',
    async (_label, checkSucceeds) => {
      const controlSocketDirectory = makeTempDirectory();
      const socketPath = path.join(
        controlSocketDirectory,
        crypto
          .createHash('sha256')
          .update('worker-user@192.0.2.10:2222')
          .digest('hex')
          .slice(0, 16),
      );
      const server = net.createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
      const reportError = jest.fn<void, [string]>();
      const invocations: Array<{ file: string; args: string[] }> = [];
      const runner = jest.fn(
        async (
          invocation: { file: string; args: string[] },
          timeoutMs: number,
        ) => {
          invocations.push(invocation);
          if (invocations.length === 1)
            throw new Error('remote command failed');
          if (invocation.args.includes('-O')) {
            expect(timeoutMs).toBe(2000);
            if (!checkSucceeds) throw new Error('check failed');
          }
          return factsOutput;
        },
      );

      await runMeasurement(controlSocketDirectory, runner, reportError);
      const socketExists = fs.existsSync(socketPath);
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );

      expect(invocations[1].args).toEqual([
        '-o',
        `ControlPath=${socketPath}`,
        '-O',
        'check',
        '-p',
        '2222',
        'worker-user@192.0.2.10',
      ]);
      expect(socketExists).toBe(checkSucceeds);
      expect(reportError).toHaveBeenCalledWith(
        'remote machine worker-a could not be measured: remote command failed',
      );
    },
  );

  it.each([
    'muxclient: master hello exchange failed',
    'mux_client: master hello exchange failed',
  ])(
    'removes the reusable socket and reports a hung master warning: %s',
    async (warning) => {
      const controlSocketDirectory = makeTempDirectory();
      const socketPath = path.join(
        controlSocketDirectory,
        crypto
          .createHash('sha256')
          .update('worker-user@192.0.2.10:2222')
          .digest('hex')
          .slice(0, 16),
      );
      const server = net.createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
      const reportError = jest.fn<void, [string]>();
      const runner = jest.fn(
        async (
          invocation: { file: string; args: string[] },
          _timeoutMs: number,
          reportWarning?: (stderr: string) => void,
        ) => {
          if (!isFactsCommand(invocation)) reportWarning?.(warning);
          return isFactsCommand(invocation) ? factsOutput : metricsOutput;
        },
      );

      await runMeasurement(controlSocketDirectory, runner, reportError);
      const socketExists = fs.existsSync(socketPath);
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );

      expect(socketExists).toBe(false);
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledWith(
        `ssh connection reuse is unavailable: ${warning}`,
      );
      expect(runner).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps the socket and reports nothing for an unrelated warning', async () => {
    const controlSocketDirectory = makeTempDirectory();
    const socketPath = path.join(
      controlSocketDirectory,
      crypto
        .createHash('sha256')
        .update('worker-user@192.0.2.10:2222')
        .digest('hex')
        .slice(0, 16),
    );
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, resolve);
    });
    const reportError = jest.fn<void, [string]>();
    const runner = jest.fn(
      async (
        invocation: { file: string; args: string[] },
        _timeoutMs: number,
        reportWarning?: (stderr: string) => void,
      ) => {
        if (!isFactsCommand(invocation))
          reportWarning?.(
            'ControlSocket x already exists, disabling multiplexing',
          );
        return isFactsCommand(invocation) ? factsOutput : metricsOutput;
      },
    );

    await runMeasurement(controlSocketDirectory, runner, reportError);
    const socketExists = fs.existsSync(socketPath);
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );

    expect(socketExists).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('lets two concurrent writer calls both complete with the same reusable connection', async () => {
    const controlSocketDirectory = makeTempDirectory();
    const runner = jest.fn(
      async (invocation: { file: string; args: string[] }) =>
        isFactsCommand(invocation) ? factsOutput : metricsOutput,
    );

    await Promise.all([
      runMeasurement(controlSocketDirectory, runner),
      runMeasurement(controlSocketDirectory, runner),
    ]);

    expect(runner).toHaveBeenCalledTimes(4);
  });
});
