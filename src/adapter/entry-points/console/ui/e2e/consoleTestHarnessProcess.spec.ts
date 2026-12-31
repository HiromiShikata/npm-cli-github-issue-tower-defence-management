import { type ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { startConsoleE2eReorderHarness } from './consoleTestHarnessProcess';

const TYPESCRIPT_LOADER_PATH = path.join(
  __dirname,
  'consoleTestHarnessTypeScriptLoader.js',
);
const PROCESS_MODULE_PATH = path.join(
  __dirname,
  'consoleTestHarnessProcess.ts',
);

const isChildRunning = (pid: number): boolean => {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(
      stat.lastIndexOf(')') + 2,
      stat.lastIndexOf(')') + 3,
    );
    return state !== 'Z';
  } catch {
    return false;
  }
};

const readStartedChildPid = (parent: ChildProcess): Promise<number> =>
  new Promise((resolve, reject) => {
    let output = '';
    parent.stdout?.on('data', (chunk: Buffer) => {
      output = `${output}${chunk.toString()}`;
      const match = output.match(/CHILD_PID=(\d+)/);
      if (match?.[1] !== undefined) resolve(Number(match[1]));
    });
    parent.once('exit', (code) => {
      reject(
        new Error(`parent exited with code ${code} before its child started`),
      );
    });
  });

test('the harness child process ends when the process that started it is killed', async () => {
  const parentScript = `const { startConsoleE2eReorderHarness } = require(${JSON.stringify(PROCESS_MODULE_PATH)});
startConsoleE2eReorderHarness({}).then((harness) => {
  console.log('CHILD_PID=' + harness.processId);
  setInterval(() => {}, 1000);
}, (error) => {
  console.error(error);
  process.exit(1);
});`;
  const parent = spawn(
    process.execPath,
    ['--require', TYPESCRIPT_LOADER_PATH, '-e', parentScript],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  parent.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));
  const childPid = await readStartedChildPid(parent);
  expect(isChildRunning(childPid)).toBe(true);

  parent.kill('SIGKILL');

  await expect
    .poll(() => isChildRunning(childPid), { timeout: 10_000 })
    .toBe(false);
});

test('the harness child process ends when the test body fails before stopping the harness', async () => {
  let childPid = -1;
  const failingTestBody = async (): Promise<void> => {
    const harness = await startConsoleE2eReorderHarness({});
    childPid = harness.processId;
    try {
      throw new Error('forced test failure');
    } finally {
      await harness.stop();
    }
  };

  await expect(failingTestBody()).rejects.toThrow('forced test failure');

  expect(childPid).toBeGreaterThan(0);
  await expect
    .poll(() => isChildRunning(childPid), { timeout: 10_000 })
    .toBe(false);
});

test('a harness child that cannot start rejects the start with its error output', async () => {
  const missingEntryPath = path.join(
    __dirname,
    'missing-entry',
    'consoleTestHarnessProcessEntry.ts',
  );

  await expect(
    startConsoleE2eReorderHarness({}, { entryPath: missingEntryPath }),
  ).rejects.toThrow(/Cannot find module[\s\S]*missing-entry/);
});
