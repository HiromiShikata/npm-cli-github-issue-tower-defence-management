import { spawn, spawnSync, ChildProcess } from 'node:child_process';
import { isOrphanedWorkerProcess } from './isOrphanedWorkerProcess';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { createWorkerProcessSnapshot } from './workerProcessSnapshot';

const DOCUMENTED_TEMPLATE = 'pgrep -fa "[c]laude-agent.*{URL}"';
const UNBRACKETED_TEMPLATE = 'pgrep -fa "claude-agent.*{URL}"';

const shellRunner: LocalCommandRunner = {
  runCommand: async (program, args) => {
    const result = spawnSync(program, args, { encoding: 'utf-8' });
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.status ?? 1,
    };
  },
  spawnInteractive: () => undefined,
};

const issueWithUrl = (url: string) => ({
  url,
  org: 'o',
  repo: 'r',
  number: 1,
});

describe('isOrphanedWorkerProcess with the documented process check template', () => {
  const children: ChildProcess[] = [];

  afterEach(() => {
    for (const child of children.splice(0)) child.kill();
  });

  const uniqueUrl = (): string =>
    `https://github.com/o/r/issues/${process.pid}${Date.now()}`;

  it('counts the sh -c wrapper alone as no worker for the documented template', async () => {
    const url = uniqueUrl();

    expect(
      await isOrphanedWorkerProcess(issueWithUrl(url), shellRunner, {
        preparationProcessCheckCommand: DOCUMENTED_TEMPLATE,
      }),
    ).toBe(true);
  });

  it('would count the wrapper as alive for a template without the bracket', async () => {
    const url = uniqueUrl();

    expect(
      await isOrphanedWorkerProcess(issueWithUrl(url), shellRunner, {
        preparationProcessCheckCommand: UNBRACKETED_TEMPLATE,
      }),
    ).toBe(false);
  });

  it('finds a real worker process whose command line carries the issue url', async () => {
    const url = uniqueUrl();
    children.push(
      spawn('sh', ['-c', 'sleep 30', 'claude-agent', url], {
        stdio: 'ignore',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(
      await isOrphanedWorkerProcess(issueWithUrl(url), shellRunner, {
        preparationProcessCheckCommand: DOCUMENTED_TEMPLATE,
      }),
    ).toBe(false);
  });

  it('gives the same live-worker result as the snapshot for a real process', async () => {
    const url = uniqueUrl();
    children.push(
      spawn('sh', ['-c', 'sleep 30', 'claude-agent', url], {
        stdio: 'ignore',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    const snapshot = createWorkerProcessSnapshot(
      DOCUMENTED_TEMPLATE,
      shellRunner,
    );
    await expect(snapshot.findWorker(url)).resolves.toBe('checkCommandMatched');
    await expect(
      isOrphanedWorkerProcess(issueWithUrl(url), shellRunner, {
        preparationProcessCheckCommand: DOCUMENTED_TEMPLATE,
      }),
    ).resolves.toBe(false);
  });
});
