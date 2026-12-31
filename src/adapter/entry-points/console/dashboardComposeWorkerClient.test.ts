import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createCoalescedRunner,
  resolveDashboardComposeWorkerPath,
  runDashboardComposeInWorker,
  shouldRunDashboardComposeInProcess,
} from './dashboardComposeWorkerClient';
import { resolveDashboardContent } from './webServer';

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
        expect(await runDashboardComposeInWorker(request)).toEqual(synchronous);
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );
});
