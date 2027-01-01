import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createCoalescedRunner,
  resolveDashboardComposeWorkerPath,
  runDashboardComposeInWorker,
  shouldRunDashboardComposeInProcess,
  terminateDashboardComposeWorkers,
} from './dashboardComposeWorkerClient';
import { resolveDashboardContent } from './webServer';
import { computeDashboardContent } from './dashboardComposeWorker';

describe('createCoalescedRunner', () => {
  it('shares a pending result and starts a new computation after settlement', async () => {
    let resolveFirst: (value: string) => void = () => {
      throw new Error('first computation was not started');
    };
    const run = jest
      .fn<Promise<string>, [string]>()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce('next result');
    const runner = createCoalescedRunner(run);
    const first = runner('first');
    const second = runner('second');
    const third = runner('third');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('first');
    resolveFirst('shared result');
    await expect(Promise.all([first, second, third])).resolves.toEqual([
      'shared result',
      'shared result',
      'shared result',
    ]);
    await expect(runner('next')).resolves.toBe('next result');
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith('next');
  });

  it('rejects all pending requests with the failure and retries after settlement', async () => {
    let rejectFirst: (error: Error) => void = () => {
      throw new Error('first computation was not started');
    };
    const run = jest
      .fn<Promise<string>, [string]>()
      .mockImplementationOnce(
        () =>
          new Promise<string>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce('recovered');
    const runner = createCoalescedRunner(run);
    const first = runner('first');
    const second = runner('second');
    const third = runner('third');
    const outcomes = Promise.allSettled([first, second, third]);
    expect(run).toHaveBeenCalledTimes(1);
    rejectFirst(new Error('dashboard failed'));
    expect(await outcomes).toEqual([
      { status: 'rejected', reason: new Error('dashboard failed') },
      { status: 'rejected', reason: new Error('dashboard failed') },
      { status: 'rejected', reason: new Error('dashboard failed') },
    ]);
    await expect(runner('next')).resolves.toBe('recovered');
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith('next');
  });
});

describe('dashboard compose worker path and mode', () => {
  it.each([
    {
      file: '/sample/client.ts',
      worker: '/sample/dashboardComposeWorker.ts',
      inProcess: true,
    },
    {
      file: '/sample/client.js',
      worker: '/sample/dashboardComposeWorker.js',
      inProcess: false,
    },
    {
      file: '/sample/client.ts.js',
      worker: '/sample/dashboardComposeWorker.js',
      inProcess: false,
    },
  ])(
    'resolves $file to $worker with in-process mode $inProcess',
    ({ file, worker, inProcess }) => {
      expect(resolveDashboardComposeWorkerPath(file)).toBe(worker);
      expect(shouldRunDashboardComposeInProcess(file)).toBe(inProcess);
    },
  );
});

describe('runDashboardComposeInWorker', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-worker-'));
  const bootstrap = path.join(dataDir, 'bootstrap.js');
  const request = {
    dashboardDataDir: dataDir,
    dashboardProjectNames: ['sample-project'],
    consoleDataOutputDir: null,
    dashboardDir: dataDir,
    requestPath: '/tdpm.txt',
  };

  beforeAll(() => {
    const cacheDir = path.join(dataDir, 'cache');
    fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'projects', 'sample-project.json'),
      JSON.stringify({
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'sample-user',
        allIssuesCacheDir: cacheDir,
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      }),
    );
    const cacheFile = fs.openSync(path.join(cacheDir, 'latest.json'), 'w');
    try {
      fs.writeSync(
        cacheFile,
        '{"lastFetchedAt":"2026-06-26T12:05:00.000Z","project":{"story":{"stories":[]}},"issues":[{"title":"',
      );
      const chunk = 'x'.repeat(1024 * 1024);
      for (let index = 0; index < 44; index += 1)
        fs.writeSync(cacheFile, chunk);
      fs.writeSync(cacheFile, '"}]}');
    } finally {
      fs.closeSync(cacheFile);
    }
    fs.writeFileSync(
      bootstrap,
      `const fs = require('fs');
const ts = require(${JSON.stringify(require.resolve('typescript'))});
require.extensions['.ts'] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }, fileName: filename }).outputText;
  module._compile(output, filename);
};
require(${JSON.stringify(path.join(__dirname, 'dashboardComposeWorker.ts'))});
`,
    );
  }, 120000);

  afterAll(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it.each(['composed', 'static', 'missing'])(
    'matches synchronous dashboard content for %s data',
    async (scenario) => {
      const dataDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'dashboard-compose-worker-'),
      );
      try {
        if (scenario === 'composed') {
          fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
          fs.writeFileSync(
            path.join(dataDir, 'projects', 'sample-project.json'),
            JSON.stringify({
              capturedAt: '2026-06-26T12:00:00.000Z',
              todo: 1,
              qc: 0,
              fail: 0,
              pr: 0,
              ws: 0,
              dep: 0,
              blocker: 0,
              consoleTodoByHumanCount: 1,
              consoleAwaitingOwnerCount: 0,
            }),
          );
        }
        if (scenario === 'static') {
          fs.writeFileSync(
            path.join(dataDir, 'tdpm.txt'),
            'sample dashboard\n',
          );
        }
        const request = {
          dashboardDataDir: dataDir,
          dashboardProjectNames: ['sample-project'],
          consoleDataOutputDir: null,
          dashboardDir: dataDir,
          requestPath: '/tdpm.txt',
        };
        const synchronous = resolveDashboardContent(
          {
            ...request,
            accessToken: 'sample',
            uiDistDir: dataDir,
            inTmuxDataDir: null,
          },
          request.requestPath,
        );
        if (scenario === 'missing') expect(synchronous).toBeNull();
        else expect(Buffer.isBuffer(synchronous)).toBe(true);
        expect(
          await runDashboardComposeInWorker(request, {
            forceWorkerThread: true,
            workerFilePath: bootstrap,
          }),
        ).toEqual(synchronous);
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );

  it('rejects with the error posted by the worker for an invalid request', async () => {
    const invalidRequest = { ...request };
    Reflect.set(invalidRequest, 'dashboardProjectNames', null);
    await expect(
      runDashboardComposeInWorker(invalidRequest, {
        forceWorkerThread: true,
        workerFilePath: bootstrap,
      }),
    ).rejects.toEqual(new Error('Missing dashboard compose request'));
  });

  it('rejects when the worker exits without a result', async () => {
    const workerFilePath = path.join(dataDir, 'exit.js');
    fs.writeFileSync(workerFilePath, 'process.exit(3);');
    await expect(
      runDashboardComposeInWorker(request, {
        forceWorkerThread: true,
        workerFilePath,
      }),
    ).rejects.toEqual(
      new Error('Dashboard compose worker exited without a result (code 3)'),
    );
  });

  it('rejects a pending request when workers are terminated', async () => {
    const workerFilePath = path.join(dataDir, 'idle.js');
    fs.writeFileSync(workerFilePath, 'setInterval(() => {}, 1000);');
    const pending = runDashboardComposeInWorker(request, {
      forceWorkerThread: true,
      workerFilePath,
    });
    const rejection = expect(pending).rejects.toThrow(
      /^Dashboard compose worker exited without a result \(code \d+\)$/,
    );
    await expect(terminateDashboardComposeWorkers()).resolves.toBeUndefined();
    await rejection;
  });

  it('keeps the main thread responsive while composing a large project cache', async () => {
    let lastTick = performance.now();
    let largestGap = 0;
    const recordTick = () => {
      const now = performance.now();
      largestGap = Math.max(largestGap, now - lastTick);
      lastTick = now;
    };
    let monitor = setInterval(recordTick, 10);
    computeDashboardContent(request);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    clearInterval(monitor);
    const synchronousGap = largestGap;
    expect(synchronousGap).toBeGreaterThanOrEqual(200);

    largestGap = 0;
    lastTick = performance.now();
    monitor = setInterval(recordTick, 10);
    const result = await runDashboardComposeInWorker(request, {
      forceWorkerThread: true,
      workerFilePath: bootstrap,
    });
    clearInterval(monitor);
    expect(largestGap).toBeLessThan(200);
    expect(Buffer.isBuffer(result)).toBe(true);
  }, 120000);
});
