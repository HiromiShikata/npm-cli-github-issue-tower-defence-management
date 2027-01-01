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

const probe = async (operation: () => Promise<void>): Promise<number> => {
  let last = performance.now();
  let largest = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    largest = Math.max(largest, now - last);
    last = now;
  }, 20);
  try {
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    await operation();
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    return largest;
  } finally {
    clearInterval(timer);
  }
};

describe('console update sync event loop', () => {
  it('keeps the main thread responsive during delayed worker file operations', () => {
    const directory = setup();
    try {
      const result = spawnSync(process.execPath, [mainThreadProbePath], {
        cwd: process.cwd(),
        encoding: 'utf8',
        timeout: 110000,
        env: {
          ...process.env,
          CONSOLE_SYNC_PROBE_INPUT: JSON.stringify({
            hostModulePath: hostPath,
            workerFilePath: workerPath,
            consoleDataOutputDir: directory,
            url,
            updatedAt: updatedAt.toISOString(),
          }),
        },
      });
      if (result.status !== 0) {
        throw new Error(`main-thread probe failed: ${result.stderr}`);
      }
      const lastLine = result.stdout.trim().split('\n').pop() ?? '{}';
      const parsed: unknown = JSON.parse(lastLine);
      const largestGapMs =
        isRecord(parsed) && typeof parsed.largestGapMs === 'number'
          ? parsed.largestGapMs
          : Number.NaN;
      console.log(
        `worker main-thread largest gap: ${largestGapMs.toFixed(1)} ms`,
      );
      expect(largestGapMs).toBeLessThan(200);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 120000);

  it('detects a one second synchronous block of the main thread', async () => {
    const gap = await probe(async () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    });
    console.log(`control main-thread largest gap: ${gap.toFixed(1)} ms`);
    expect(gap).toBeGreaterThanOrEqual(1000);
  }, 120000);
});
