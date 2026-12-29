import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync, ChildProcess } from 'node:child_process';
import {
  createWorkerProcessSnapshot,
  WorkerProcessListingResult,
} from './workerProcessSnapshot';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';

const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/17';
const SECOND_ISSUE_URL =
  'https://github.com/example-org/example-repo/issues/18';
const SSH_OPTIONS = [
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=30',
  '-o',
  'ServerAliveInterval=5',
  '-o',
  'ServerAliveCountMax=2',
  '-p',
  '9922',
];

type MockRunner = LocalCommandRunner & {
  runCommand: jest.MockedFunction<LocalCommandRunner['runCommand']>;
};

const createRunner = (
  responses: Record<string, { stdout: string; exitCode: number }>,
): MockRunner => ({
  runCommand: jest.fn(async (program: string, args: string[]) => {
    const key = [program, ...args].join('\u0000');
    const response = responses[key] ?? { stdout: '', exitCode: 0 };
    return { ...response, stderr: '' };
  }),
  spawnInteractive: jest.fn(),
});

const localPsKey = ['ps', '-ww', '-eo', 'args='].join('\u0000');

describe('createWorkerProcessSnapshot', () => {
  it.each<[string, string, string, WorkerProcessListingResult]>([
    [
      'shape A',
      'pgrep -fa "[c]laude-agent.*{URL}"',
      `claude-agent ${ISSUE_URL}\n`,
      'checkCommandMatched',
    ],
    [
      'shape B',
      'pgrep -fa "Take ownership of {URL}"',
      `Take ownership of ${ISSUE_URL}\n`,
      'checkCommandMatched',
    ],
    [
      'shape C',
      'u="{URL}"; pgrep -fa "Take ownership of $u" || pgrep -fa "/aw $u "',
      `/aw ${ISSUE_URL} general\n`,
      'checkCommandMatched',
    ],
  ])(
    'matches %s from one local process listing',
    async (_name, template, processTable, expected) => {
      const runner = createRunner({
        [localPsKey]: { stdout: processTable, exitCode: 0 },
      });
      const snapshot = createWorkerProcessSnapshot(template, runner);

      await expect(snapshot.findWorker(ISSUE_URL)).resolves.toBe(expected);
      await expect(snapshot.findWorker(SECOND_ISSUE_URL)).resolves.toBe(
        'notListed',
      );
      expect(runner.runCommand.mock.calls).toHaveLength(1);
      expect(runner.runCommand.mock.calls[0]).toEqual([
        'ps',
        ['-ww', '-eo', 'args='],
      ]);
    },
  );

  it('shares one local listing when concurrent issues are checked', async () => {
    const runner = createRunner({
      [localPsKey]: {
        stdout: `claude-agent ${ISSUE_URL}\nclaude-agent ${SECOND_ISSUE_URL}\n`,
        exitCode: 0,
      },
    });
    const snapshot = createWorkerProcessSnapshot(
      'pgrep -fa "[c]laude-agent.*{URL}"',
      runner,
    );

    await expect(
      Promise.all([
        snapshot.findWorker(ISSUE_URL),
        snapshot.findWorker(SECOND_ISSUE_URL),
      ]),
    ).resolves.toEqual(['checkCommandMatched', 'checkCommandMatched']);
    expect(runner.runCommand.mock.calls).toHaveLength(1);
  });

  it('uses one remote listing for shape D after the local alternatives miss', async () => {
    const template = String.raw`u="{URL}"; pgrep -fa "Take ownership of $u" || ssh -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -p 9922 worker@worker-host.example "pgrep -fa \"[T]ake ownership of $u([^0-9]|\\\$)\""`;
    const remotePsKey = [
      'ssh',
      ...SSH_OPTIONS,
      'worker@worker-host.example',
      'ps -ww -eo args=',
    ].join('\u0000');
    const runner = createRunner({
      [localPsKey]: { stdout: '', exitCode: 0 },
      [remotePsKey]: {
        stdout: `Take ownership of ${ISSUE_URL}\n`,
        exitCode: 0,
      },
    });
    const snapshot = createWorkerProcessSnapshot(template, runner);

    await expect(snapshot.findWorker(ISSUE_URL)).resolves.toBe(
      'checkCommandMatched',
    );
    await expect(snapshot.findWorker(`${ISSUE_URL}7`)).resolves.toBe(
      'notListed',
    );
    expect(runner.runCommand.mock.calls).toHaveLength(2);
    expect(runner.runCommand.mock.calls[1]).toEqual([
      'ssh',
      [...SSH_OPTIONS, 'worker@worker-host.example', 'ps -ww -eo args='],
    ]);
  });

  it('does not emulate an unbracketed pattern that matches its own wrapper', async () => {
    const runner = createRunner({
      [localPsKey]: { stdout: `claude-agent ${ISSUE_URL}\n`, exitCode: 0 },
    });
    const snapshot = createWorkerProcessSnapshot(
      'pgrep -fa "claude-agent.*{URL}"',
      runner,
    );

    await expect(snapshot.findWorker(ISSUE_URL)).resolves.toBe('notEmulated');
    expect(runner.runCommand.mock.calls).toHaveLength(0);
  });

  it('warns and treats a failed listing as unavailable', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const runner = createRunner({
      [localPsKey]: { stdout: '', exitCode: 1 },
    });
    const snapshot = createWorkerProcessSnapshot(
      'pgrep -fa "[c]laude-agent.*{URL}"',
      runner,
    );

    await expect(snapshot.findWorker(ISSUE_URL)).resolves.toBe('notEmulated');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('returns notEmulated when the remote listing fails despite a local aw launcher', async () => {
    const runner = createRunner({
      [localPsKey]: {
        stdout: `/bin/bash /opt/aw ${ISSUE_URL} general\n`,
        exitCode: 0,
      },
      [[
        'ssh',
        ...SSH_OPTIONS,
        'worker@worker-host.example',
        'ps -ww -eo args=',
      ].join('\u0000')]: { stdout: '', exitCode: 1 },
    });
    const snapshot = createWorkerProcessSnapshot(
      String.raw`u="{URL}"; pgrep -fa "Take ownership of $u" || ssh -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -p 9922 worker@worker-host.example "pgrep -fa \"[T]ake ownership of $u([^0-9]|\\\$)\""`,
      runner,
    );

    await expect(snapshot.findWorker(ISSUE_URL)).resolves.toBe('notEmulated');
  });

  it.each([
    'echo {URL}',
    'pgrep -f "[c]laude-agent.*{URL}"',
    'pgrep -fa "[c]laude-agent.*{URL}"; echo unsafe',
    'pgrep -fa "Take ownership of $(hostname) {URL}"',
    'pgrep -fa "Take ownership of $HOME {URL}"',
  ])('does not run an unrecognized template: %s', async (template) => {
    const runner = createRunner({});
    const snapshot = createWorkerProcessSnapshot(template, runner);

    await expect(snapshot.findWorker(ISSUE_URL)).resolves.toBe('notEmulated');
    expect(runner.runCommand.mock.calls).toHaveLength(0);
  });

  it('does not run a recognized template for an unsafe issue URL', async () => {
    const runner = createRunner({});
    const snapshot = createWorkerProcessSnapshot(
      'pgrep -fa "[c]laude-agent.*{URL}"',
      runner,
    );

    await expect(
      snapshot.findWorker(
        'https://github.com/example-org/example-repo/issues/1?x=1',
      ),
    ).resolves.toBe('notEmulated');
    expect(runner.runCommand.mock.calls).toHaveLength(0);
  });

  it('agrees with the real shape D command for a spawned worker', async () => {
    const temporaryDirectory = mkdtempSync(join(tmpdir(), 'worker-snapshot-'));
    const fakeSshPath = join(temporaryDirectory, 'ssh');
    writeFileSync(
      fakeSshPath,
      '#!/bin/sh\nlast=\nfor argument do last="$argument"; done\nsh -c "$last"\n',
      'utf8',
    );
    chmodSync(fakeSshPath, 0o755);
    const environment = {
      ...process.env,
      PATH: `${temporaryDirectory}:${process.env.PATH ?? ''}`,
    };
    const runner: LocalCommandRunner = {
      runCommand: async (program, args) => {
        const result = spawnSync(program, args, {
          encoding: 'utf8',
          env: environment,
        });
        return {
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.status ?? 1,
        };
      },
      spawnInteractive: () => undefined,
    };
    const template = String.raw`u="{URL}"; pgrep -fa "Take ownership of $u" || ssh -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -p 9922 worker@worker-host.example "pgrep -fa \"[T]ake ownership of $u([^0-9]|\\\$)\""`;
    const child: ChildProcess = spawn(
      'sh',
      ['-c', 'sleep 30', 'Take ownership of', ISSUE_URL],
      { env: environment, stdio: 'ignore' },
    );

    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const commandResult = spawnSync(
        'sh',
        ['-c', template.replace('{URL}', '$1'), '--', ISSUE_URL],
        { encoding: 'utf8', env: environment },
      );
      const snapshot = createWorkerProcessSnapshot(template, runner);

      expect(commandResult.status).toBe(0);
      await expect(snapshot.findWorker(ISSUE_URL)).resolves.toBe(
        'checkCommandMatched',
      );
      await expect(snapshot.findWorker(`${ISSUE_URL}7`)).resolves.toBe(
        'notListed',
      );
    } finally {
      child.kill();
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
