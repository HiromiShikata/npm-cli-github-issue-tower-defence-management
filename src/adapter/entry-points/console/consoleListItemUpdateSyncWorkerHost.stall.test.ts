import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import workerThreads from 'node:worker_threads';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';

const methods = ['readFileSync', 'writeFileSync', 'renameSync', 'unlinkSync', 'openSync', 'existsSync', 'statSync', 'mkdirSync', 'readdirSync'] as const;
const url = 'https://github.com/example/project/issues/1';
const updatedAt = new Date('2026-01-01T00:00:00.000Z');
const updates = [{ url, updatedAt, commentCount: 2 }];
const watermarks = new Map([['example/project', updatedAt]]);

const setup = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-stall-'));
  const listPath = path.join(directory, 'board', 'prs', 'list.json');
  fs.mkdirSync(path.dirname(listPath), { recursive: true });
  fs.writeFileSync(listPath, JSON.stringify({ items: [{ url, updatedAt: '2020-01-01T00:00:00.000Z', commentCount: 0 }] }));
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
  it('keeps the main thread responsive during delayed worker file operations', async () => {
    const directory = setup();
    const RealWorker = workerThreads.Worker;
    const spawned = jest.spyOn(workerThreads, 'Worker').mockImplementation((fileName, options) => {
      const sourcePath = fileName instanceof URL ? fileName.pathname : fileName;
      return new RealWorker(`
        const fs = require('node:fs');
        const typescript = require('typescript');
        require.extensions['.ts'] = (loadedModule, sourceFileName) => {
          const source = fs.readFileSync(sourceFileName, 'utf8');
          const output = typescript.transpileModule(source, { compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
          loadedModule._compile(output, sourceFileName);
        };
        const originalRead = fs.readFileSync;
        require.extensions['.ts'] = (loadedModule, sourceFileName) => {
          const source = originalRead(sourceFileName, 'utf8');
          const output = typescript.transpileModule(source, { compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
          loadedModule._compile(output, sourceFileName);
        };
        for (const name of ${JSON.stringify(methods)}) {
          const original = fs[name];
          fs[name] = function (...args) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); return original.apply(this, args); };
        }
        require(${JSON.stringify(sourcePath)});
      `, { ...options, eval: true });
    });
    let host: { repositoryForPjcode(pjcode: string): { patchIssueUpdates(value: typeof updates): Promise<boolean>; writeIssueUpdateWatermarks(value: typeof watermarks): Promise<void> }; terminate(): Promise<void> } | undefined;
    try {
      const module = jest.requireActual('./consoleListItemUpdateSyncWorkerHost');
      host = module.createConsoleListItemUpdateSyncWorkerHost({ consoleDataOutputDir: directory, workerFilePath: path.join(__dirname, 'consoleListItemUpdateSyncWorker.ts') });
      const repository = host!.repositoryForPjcode('board');
      const gap = await probe(async () => {
        await repository.patchIssueUpdates(updates);
        await repository.writeIssueUpdateWatermarks(watermarks);
      });
      console.log(`worker main-thread largest gap: ${gap.toFixed(1)} ms`);
      expect(gap).toBeLessThan(200);
    } finally {
      if (host) await host.terminate();
      spawned.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 120000);

  it('detects the same delayed file operations blocking the main thread', async () => {
    const directory = setup();
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const originals = new Map<string, (...args: any[]) => any>();
    try {
      const gap = await probe(async () => {
        for (const name of methods) {
          const original = fs[name] as (...args: any[]) => any;
          originals.set(name, original);
          Object.defineProperty(fs, name, { configurable: true, writable: true, value: (...args: any[]) => {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
            return original(...args);
          } });
        }
        try {
          repository.patchIssueUpdates(updates);
          repository.writeIssueUpdateWatermarks(watermarks);
        } finally {
          for (const [name, original] of originals) Object.defineProperty(fs, name, { configurable: true, writable: true, value: original });
        }
      });
      console.log(`direct main-thread largest gap: ${gap.toFixed(1)} ms`);
      expect(gap).toBeGreaterThanOrEqual(1000);
      expect(gap).toBeGreaterThanOrEqual(200);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 120000);
});
