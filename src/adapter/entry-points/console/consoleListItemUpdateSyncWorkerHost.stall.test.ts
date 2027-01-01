import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const url = 'https://github.com/example/project/issues/1';
const updatedAt = new Date('2026-01-01T00:00:00.000Z');
const hostPath = path.join(__dirname, 'consoleListItemUpdateSyncWorkerHost.ts');
const workerPath = path.join(__dirname, 'consoleListItemUpdateSyncWorker.ts');
const mainThreadProbePath = path.join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'scripts',
  'consoleListItemUpdateSyncWorkerHostMainThreadProbe.cjs',
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const setup = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-stall-'));
  const listPath = path.join(directory, 'board', 'prs', 'list.json');
  fs.mkdirSync(path.dirname(listPath), { recursive: true });
  fs.writeFileSync(
    listPath,
    JSON.stringify({
      items: [{ url, updatedAt: '2020-01-01T00:00:00.000Z', commentCount: 0 }],
    }),
  );
  return directory;
};

const measureLargestGapInProbe = (
  directory: string,
  mode: 'worker' | 'mainThread',
  timeoutMs: number,
): number => {
  const result = spawnSync(process.execPath, [mainThreadProbePath], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: timeoutMs,
    env: {
      ...process.env,
      CONSOLE_SYNC_PROBE_INPUT: JSON.stringify({
        hostModulePath: hostPath,
        workerFilePath: workerPath,
        consoleDataOutputDir: directory,
        url,
        updatedAt: updatedAt.toISOString(),
        mode,
      }),
    },
  });
  if (result.status !== 0) {
    throw new Error(`main-thread probe failed: ${result.stderr}`);
  }
  const lastLine = result.stdout.trim().split('\n').pop() ?? '{}';
  const parsed: unknown = JSON.parse(lastLine);
  return isRecord(parsed) && typeof parsed.largestGapMs === 'number'
    ? parsed.largestGapMs
    : Number.NaN;
};

describe('console update sync event loop', () => {
  it('keeps the main thread responsive during delayed worker file operations', () => {
    const directory = setup();
    try {
      const largestGapMs = measureLargestGapInProbe(
        directory,
        'worker',
        110000,
      );
      console.log(
        `worker main-thread largest gap: ${largestGapMs.toFixed(1)} ms`,
      );
      expect(largestGapMs).toBeLessThan(200);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 120000);

  it('shows the same bound is exceeded when the file operations run on the main thread', () => {
    const directory = setup();
    try {
      const largestGapMs = measureLargestGapInProbe(
        directory,
        'mainThread',
        230000,
      );
      console.log(
        `main-thread path largest gap: ${largestGapMs.toFixed(1)} ms`,
      );
      expect(largestGapMs).toBeGreaterThan(200);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 240000);
});
