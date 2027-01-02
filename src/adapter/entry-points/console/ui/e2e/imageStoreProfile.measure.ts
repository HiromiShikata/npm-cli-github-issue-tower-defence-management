import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

// Measurement-only helper. Never merged.

const CLOCK_TICKS_PER_SECOND = 100;
// Resolved from this file, not from process.cwd(): the CI worker's cwd is not
// the repository root in every run, which left the profile folder unwritten.
const REPORT_DIR = join(__dirname, 'report', 'image-store-profile');

type ProcessSample = {
  pid: number;
  ppid: number;
  type: string;
  ticks: number;
};

const readProcessSample = (pid: number): ProcessSample | null => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number(after[1]);
    const ticks = Number(after[11]) + Number(after[12]);
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const typeArg = cmdline
      .split('\0')
      .find((arg) => arg.startsWith('--type='));
    return {
      pid,
      ppid,
      type: typeArg ? typeArg.slice('--type='.length) : 'browser-or-node',
      ticks,
    };
  } catch {
    return null;
  }
};

export const sampleProcessTree = (rootPid: number): ProcessSample[] => {
  const samples = readdirSync('/proc')
    .filter((entry) => /^\d+$/.test(entry))
    .map((entry) => readProcessSample(Number(entry)))
    .filter((sample): sample is ProcessSample => sample !== null);
  const childrenByParent = new Map<number, ProcessSample[]>();
  for (const sample of samples) {
    const siblings = childrenByParent.get(sample.ppid) ?? [];
    siblings.push(sample);
    childrenByParent.set(sample.ppid, siblings);
  }
  const tree: ProcessSample[] = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    const parentPid = queue.shift() as number;
    for (const child of childrenByParent.get(parentPid) ?? []) {
      tree.push(child);
      queue.push(child.pid);
    }
  }
  return tree;
};

export type ProcessCpuWindow = {
  pid: number;
  type: string;
  cpuSeconds: number;
};

export const cpuSecondsBetween = (
  before: ProcessSample[],
  after: ProcessSample[],
): ProcessCpuWindow[] => {
  const beforeTicks = new Map(before.map((sample) => [sample.pid, sample]));
  return after.map((sample) => ({
    pid: sample.pid,
    type: sample.type,
    cpuSeconds:
      (sample.ticks - (beforeTicks.get(sample.pid)?.ticks ?? sample.ticks)) /
      CLOCK_TICKS_PER_SECOND,
  }));
};

export const startPageProfile = async (page: Page) => {
  const session = await page.context().newCDPSession(page);
  await session.send('Profiler.enable');
  await session.send('Profiler.setSamplingInterval', { interval: 500 });
  await session.send('Profiler.start');
  return session;
};

export const stopPageProfile = async (
  session: Awaited<ReturnType<typeof startPageProfile>>,
  name: string,
) => {
  const { profile } = (await session.send('Profiler.stop')) as {
    profile: unknown;
  };
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    join(REPORT_DIR, `${name}.cpuprofile`),
    JSON.stringify(profile),
  );
};

export const writeCpuWindow = (name: string, windows: ProcessCpuWindow[]) => {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    join(REPORT_DIR, `${name}.json`),
    JSON.stringify(windows, null, 2),
  );
};
