import * as fs from 'fs';
import * as http from 'http';
import { mock } from 'jest-mock-extended';
import * as os from 'os';
import * as path from 'path';
import {
  type DashboardComposeWorkerRequest,
  createCoalescedRunner,
  resolveDashboardComposeWorkerPath,
  runDashboardComposeInWorker,
  shouldRunDashboardComposeInProcess,
  terminateDashboardComposeWorkers,
} from './dashboardComposeWorkerClient';
import { handleWebRequest, resolveDashboardContent } from './webServer';
import { computeDashboardContent } from './dashboardComposeWorker';
import { CONSOLE_BUNDLE_VERSION_META_NAME } from './consoleBundleVersion';

describe('createCoalescedRunner', () => {
  it('coalesces requests arriving during a computation using the latest request', async () => {
    let resolveFirst: (value: string) => void = () => {
      throw new Error('not started');
    };
    let resolveNext: (value: string) => void = () => {
      throw new Error('not started');
    };
    const run = jest
      .fn<Promise<string>, [string]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNext = resolve;
          }),
      );
    const runner = createCoalescedRunner(run);
    const first = runner('first');
    const second = runner('second');
    const third = runner('third');
    expect(run.mock.calls).toEqual([['first']]);
    resolveFirst('first result');
    await expect(first).resolves.toBe('first result');
    expect(run.mock.calls).toEqual([['first'], ['third']]);
    resolveNext('next result');
    await expect(Promise.all([second, third])).resolves.toEqual([
      'next result',
      'next result',
    ]);
  });

  it('starts the computation answering a request after the request arrives', async () => {
    const events: string[] = [];
    let resolveFirst: (value: string) => void = () => {
      throw new Error('not started');
    };
    const run = jest.fn((value: string) => {
      events.push(`run:${value}`);
      return value === 'first'
        ? new Promise<string>((resolve) => {
            resolveFirst = resolve;
          })
        : Promise.resolve('second result');
    });
    const runner = createCoalescedRunner(run);
    const first = runner('first');
    events.push('arrive:second');
    const second = runner('second');
    expect(events).toEqual(['run:first', 'arrive:second']);
    resolveFirst('first result');
    await first;
    await expect(second).resolves.toBe('second result');
    expect(events).toEqual(['run:first', 'arrive:second', 'run:second']);
  });

  it('continues with queued requests when the running computation fails', async () => {
    let rejectFirst: (error: Error) => void = () => {
      throw new Error('not started');
    };
    const failure = new Error('dashboard failed');
    const run = jest
      .fn<Promise<string>, [string]>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce('recovered');
    const runner = createCoalescedRunner(run);
    const first = runner('first');
    const firstOutcome = expect(first).rejects.toBe(failure);
    const second = runner('second');
    const third = runner('third');
    expect(run.mock.calls).toEqual([['first']]);
    rejectFirst(failure);
    await firstOutcome;
    await expect(Promise.all([second, third])).resolves.toEqual([
      'recovered',
      'recovered',
    ]);
    expect(run.mock.calls).toEqual([['first'], ['third']]);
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
  let uiDistDir: string;
  let responsiveDataDir: string;
  const bootstrap = path.join(dataDir, 'bootstrap.js');
  const delayedBootstrap = path.join(dataDir, 'delayed-bootstrap.js');
  const request = {
    dashboardDataDir: dataDir,
    dashboardProjectNames: ['sample-project'],
    consoleDataOutputDir: null,
    dashboardDir: dataDir,
    requestPath: '/tdpm.txt',
  };

  beforeAll(() => {
    uiDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-ui-'));
    fs.writeFileSync(
      path.join(uiDistDir, 'index.html'),
      `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="test-version">`,
    );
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
      const chunk = 'x'.repeat(1024 * 1024 - 1024);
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
    responsiveDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'dashboard-responsive-'),
    );
    const responsiveCacheDir = path.join(responsiveDataDir, 'cache');
    fs.mkdirSync(path.join(responsiveDataDir, 'projects'), { recursive: true });
    fs.mkdirSync(responsiveCacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(responsiveDataDir, 'projects', 'sample-project.json'),
      JSON.stringify({
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'sample-user',
        allIssuesCacheDir: responsiveCacheDir,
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
    const responsiveCache = fs.openSync(
      path.join(responsiveCacheDir, 'latest.json'),
      'w',
    );
    try {
      fs.writeSync(
        responsiveCache,
        '{"lastFetchedAt":"2026-06-26T12:05:00.000Z","project":{"story":{"stories":[]}},"issues":[{"title":"',
      );
      const chunk = 'x'.repeat(1024 * 1024);
      for (let index = 0; index < 44; index++)
        fs.writeSync(responsiveCache, chunk);
      fs.writeSync(responsiveCache, '"}]}');
    } finally {
      fs.closeSync(responsiveCache);
    }
    const bootstrapSource = fs.readFileSync(bootstrap, 'utf8');
    fs.writeFileSync(
      delayedBootstrap,
      `const fs = require('fs');
const fixtureDir = ${JSON.stringify(responsiveDataDir)};
const descriptors = new Set();
const delay = new Int32Array(new SharedArrayBuffer(4));
for (const name of ['statSync', 'readFileSync', 'openSync', 'readSync', 'closeSync', 'fstatSync', 'readdirSync', 'existsSync', 'lstatSync']) {
  const original = fs[name];
  if (typeof original !== 'function') continue;
  fs[name] = function(...args) {
    const target = args[0];
    const matches = typeof target === 'string' ? target.startsWith(fixtureDir) : descriptors.has(target);
    if (matches) Atomics.wait(delay, 0, 0, 1000);
    const result = original.apply(this, args);
    if (name === 'openSync' && matches) descriptors.add(result);
    if (name === 'closeSync') descriptors.delete(target);
    return result;
  };
}
${bootstrapSource.replace("const fs = require('fs');", '')}`,
    );
  }, 120000);

  afterAll(() => {
    fs.rmSync(responsiveDataDir, { recursive: true, force: true });
    fs.rmSync(uiDistDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it.each(['composed', 'static', 'missing'])(
    'matches synchronous dashboard content for %s data',
    async (scenario) => {
      const dataDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'dashboard-compose-worker-'),
      );
      const fixedNow = Date.parse('2026-06-26T12:30:00.000Z');
      jest.useFakeTimers({
        now: fixedNow,
        doNotFake: [
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'setImmediate',
          'clearImmediate',
          'nextTick',
          'performance',
          'hrtime',
        ],
      });
      try {
        const fixedBootstrap = path.join(dataDir, 'fixed-bootstrap.js');
        fs.writeFileSync(
          fixedBootstrap,
          `Date.now = () => ${fixedNow};\n${fs.readFileSync(bootstrap, 'utf8')}`,
        );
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
            workerFilePath: fixedBootstrap,
          }),
        ).toEqual(synchronous);
      } finally {
        jest.useRealTimers();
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

  it('rejects with the error thrown while the worker loads', async () => {
    const workerFilePath = path.join(dataDir, 'load-failure.js');
    fs.writeFileSync(workerFilePath, "throw new Error('sample load failure');");
    await expect(
      runDashboardComposeInWorker(request, {
        forceWorkerThread: true,
        workerFilePath,
      }),
    ).rejects.toThrow('sample load failure');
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

  const requestFor = (url: string) => {
    const incoming = mock<http.IncomingMessage>();
    incoming.method = 'GET';
    incoming.url = url;
    incoming.headers = {};
    Object.defineProperty(incoming, 'socket', {
      value: { remoteAddress: '203.0.113.10' },
    });
    return incoming;
  };

  const measureRequests = async (
    runner: (input: DashboardComposeWorkerRequest) => Promise<Buffer | null>,
  ) => {
    const options = {
      ...request,
      dashboardDataDir: responsiveDataDir,
      dashboardDir: responsiveDataDir,
      accessToken: 'sample-token',
      uiDistDir,
      inTmuxDataDir: null,
    };
    const dashboardResponse = mock<http.ServerResponse>();
    const writeHead = jest.fn<void, [number, http.OutgoingHttpHeaders]>();
    const end = jest.fn<void, [Buffer]>();
    Object.assign(dashboardResponse, { writeHead, end });
    const otherResponse = mock<http.ServerResponse>();
    const start = performance.now();
    const dashboard = handleWebRequest(
      options,
      requestFor('/tdpm.txt?k=sample-token'),
      dashboardResponse,
      false,
      false,
      runner,
    ).then(() => performance.now() - start);
    const other = handleWebRequest(
      options,
      requestFor('/api/not-found?k=sample-token'),
      otherResponse,
      false,
      false,
      runner,
    ).then(() => performance.now() - start);
    const [dashboardDuration, otherLatency] = await Promise.all([
      dashboard,
      other,
    ]);
    return {
      dashboardDuration,
      otherLatency,
      status: writeHead.mock.calls[0]?.[0],
      body: end.mock.calls[0]?.[0],
    };
  };

  it('keeps other HTTP requests responsive while the worker reads delayed files', async () => {
    const fixedNow = Date.parse('2026-06-26T12:30:00.000Z');
    jest.useFakeTimers({
      now: fixedNow,
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'performance',
        'hrtime',
      ],
    });
    try {
      const fixedDelayedBootstrap = path.join(
        dataDir,
        'fixed-delayed-bootstrap.js',
      );
      fs.writeFileSync(
        fixedDelayedBootstrap,
        `Date.now = () => ${fixedNow};\n${fs.readFileSync(delayedBootstrap, 'utf8')}`,
      );
      const expected = computeDashboardContent({
        ...request,
        dashboardDataDir: responsiveDataDir,
        dashboardDir: responsiveDataDir,
      });
      const runner = createCoalescedRunner(
        (input: DashboardComposeWorkerRequest) =>
          runDashboardComposeInWorker(input, {
            forceWorkerThread: true,
            workerFilePath: fixedDelayedBootstrap,
          }),
      );
      await measureRequests(runner);
      const result = await measureRequests(runner);
      expect(result.dashboardDuration).toBeGreaterThanOrEqual(1000);
      expect(result.status).toBe(200);
      expect(result.body).toEqual(expected);
      expect(Buffer.isBuffer(expected)).toBe(true);
      expect(result.otherLatency).toBeLessThan(200);
    } finally {
      jest.useRealTimers();
    }
  }, 120000);

  it('detects blocking of other HTTP requests when the main thread reads delayed files', async () => {
    const expected = computeDashboardContent({
      ...request,
      dashboardDataDir: responsiveDataDir,
      dashboardDir: responsiveDataDir,
    });
    const actualFs = jest.requireActual<typeof import('fs')>('fs');
    const descriptors = new Set<unknown>();
    const delay = new Int32Array(new SharedArrayBuffer(4));
    const spies: jest.SpyInstance[] = [];
    try {
      const names: Array<
        | 'statSync'
        | 'readFileSync'
        | 'openSync'
        | 'readSync'
        | 'closeSync'
        | 'fstatSync'
        | 'readdirSync'
        | 'existsSync'
        | 'lstatSync'
      > = [
        'statSync',
        'readFileSync',
        'openSync',
        'readSync',
        'closeSync',
        'fstatSync',
        'readdirSync',
        'existsSync',
        'lstatSync',
      ];
      for (const name of names) {
        const original = actualFs[name];
        if (typeof original !== 'function') continue;
        const spy = jest.spyOn(actualFs, name);
        Reflect.apply(spy.mockImplementation.bind(spy), spy, [
          (...args: unknown[]) => {
            const target = args[0];
            const matches =
              typeof target === 'string'
                ? target.startsWith(responsiveDataDir)
                : descriptors.has(target);
            if (matches) Atomics.wait(delay, 0, 0, 1000);
            const result: unknown = Reflect.apply(original, actualFs, args);
            if (name === 'openSync' && matches) descriptors.add(result);
            if (name === 'closeSync') descriptors.delete(target);
            return result;
          },
        ]);
        spies.push(spy);
      }
      const runner = createCoalescedRunner(
        async (input: DashboardComposeWorkerRequest) =>
          computeDashboardContent(input),
      );
      const result = await measureRequests(runner);
      expect(result.otherLatency).toBeGreaterThan(200);
      expect(result.dashboardDuration).toBeGreaterThanOrEqual(1000);
      expect(result.status).toBe(200);
      expect(result.body).toEqual(expected);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }, 120000);
});
