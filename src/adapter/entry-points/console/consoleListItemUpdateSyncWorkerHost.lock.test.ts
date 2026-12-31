import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import workerThreads from 'node:worker_threads';
import { removeItemFromConsoleLists } from '../handlers/FileSystemConsoleTabsRepository';
import { withConsoleListsWriteLock } from '../handlers/consoleListsWriter';

const hostModule = () => jest.requireActual('./consoleListItemUpdateSyncWorkerHost');
const workerPath = path.join(__dirname, 'consoleListItemUpdateSyncWorker.ts');
const url = 'https://github.com/example/project/issues/1';
const updatedAt = new Date('2026-01-01T00:00:00.000Z');
const loader = `
  const fs = require('node:fs');
  const typescript = require('typescript');
  const originalRead = fs.readFileSync;
  require.extensions['.ts'] = (loadedModule, sourceFileName) => {
    const source = originalRead(sourceFileName, 'utf8');
    const output = typescript.transpileModule(source, { compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    loadedModule._compile(output, sourceFileName);
  };
`;

describe('console update sync worker lifecycle and locking', () => {
  it('rejects all pending calls on worker failure and starts a new worker for the next call', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-worker-failure-'));
    const RealWorker = workerThreads.Worker;
    const spawned = jest.spyOn(workerThreads, 'Worker').mockImplementation((fileName, options) => {
      if (spawned.mock.calls.length === 1) return new RealWorker(`require('node:worker_threads').parentPort.once('message', () => { throw new Error('worker failure'); });`, { ...options, eval: true });
      const sourcePath = fileName instanceof URL ? fileName.pathname : fileName;
      return new RealWorker(`${loader} require(${JSON.stringify(sourcePath)});`, { ...options, eval: true });
    });
    let host: any;
    try {
      host = hostModule().createConsoleListItemUpdateSyncWorkerHost({ consoleDataOutputDir: directory, workerFilePath: workerPath });
      const repository = host.repositoryForPjcode('board');
      const pending = [repository.listRepositoryNamesWithOwner(), repository.readIssueUpdateWatermark('example/project'), repository.listRepositoryNamesWithOwner()];
      const results = await Promise.allSettled(pending);
      expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected', 'rejected']);
      expect(await repository.listRepositoryNamesWithOwner()).toEqual([]);
      expect(spawned).toHaveBeenCalledTimes(2);
    } finally {
      if (host) await host.terminate();
      spawned.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 30000);

  it('waits for a pending write and observes worker exit on termination', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-worker-exit-'));
    const RealWorker = workerThreads.Worker;
    let worker: workerThreads.Worker | undefined;
    let exit: Promise<number> | undefined;
    const spawned = jest.spyOn(workerThreads, 'Worker').mockImplementation((fileName, options) => {
      const sourcePath = fileName instanceof URL ? fileName.pathname : fileName;
      worker = new RealWorker(`${loader} const originalWrite = fs.writeFileSync; fs.writeFileSync = function (...args) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); return originalWrite.apply(this, args); }; require(${JSON.stringify(sourcePath)});`, { ...options, eval: true });
      exit = new Promise((resolve) => worker!.once('exit', resolve));
      return worker;
    });
    let host: any;
    try {
      host = hostModule().createConsoleListItemUpdateSyncWorkerHost({ consoleDataOutputDir: directory, workerFilePath: workerPath });
      const pending = host.repositoryForPjcode('board').writeIssueUpdateWatermarks(new Map([['example/project', updatedAt]]));
      await host.terminate();
      await pending;
      expect(await exit).toEqual(expect.any(Number));
      expect(new (jest.requireActual('../handlers/FileSystemConsoleTabsRepository').FileSystemConsoleTabsRepository)(directory, 'board').readIssueUpdateWatermark('example/project')).toEqual(updatedAt);
      expect(worker!.threadId).toBe(-1);
    } finally {
      if (host) await host.terminate();
      spawned.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 30000);

  it('preserves a worker update and a concurrent locked deletion', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-worker-lock-'));
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(listPath, JSON.stringify({ items: [{ projectItemId: 'delete', url: 'https://github.com/example/project/issues/2' }, { projectItemId: 'keep', url, updatedAt: '2020-01-01T00:00:00.000Z', commentCount: 0 }] }));
    const RealWorker = workerThreads.Worker;
    let signalLock: () => void = () => {};
    const lockHeld = new Promise<void>((resolve) => { signalLock = resolve; });
    const spawned = jest.spyOn(workerThreads, 'Worker').mockImplementation((fileName, options) => {
      const sourcePath = fileName instanceof URL ? fileName.pathname : fileName;
      const instance = new RealWorker(`${loader}
        const { parentPort } = require('node:worker_threads');
        for (const name of ['readFileSync', 'writeFileSync', 'renameSync', 'unlinkSync', 'openSync', 'existsSync', 'statSync', 'mkdirSync', 'readdirSync']) {
          const original = fs[name];
          fs[name] = function (...args) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
            const result = original.apply(this, args);
            if (name === 'openSync' && String(args[0]).endsWith('.console-list-write.lock')) parentPort.postMessage({ testLockHeld: true });
            return result;
          };
        }
        require(${JSON.stringify(sourcePath)});`, { ...options, eval: true });
      instance.on('message', (message) => { if (message?.testLockHeld) signalLock(); });
      return instance;
    });
    let host: any;
    try {
      host = hostModule().createConsoleListItemUpdateSyncWorkerHost({ consoleDataOutputDir: directory, workerFilePath: workerPath });
      const pending = host.repositoryForPjcode('board').patchIssueUpdates([{ url, updatedAt, commentCount: 2 }]);
      await lockHeld;
      expect(() => withConsoleListsWriteLock(directory, 'board', () => removeItemFromConsoleLists(directory, 'board', 'delete'))).not.toThrow();
      expect(await pending).toBe(true);
      expect(JSON.parse(fs.readFileSync(listPath, 'utf8')).items).toEqual([{ projectItemId: 'keep', url, updatedAt: updatedAt.toISOString(), commentCount: 2 }]);
    } finally {
      if (host) await host.terminate();
      spawned.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 120000);
});
