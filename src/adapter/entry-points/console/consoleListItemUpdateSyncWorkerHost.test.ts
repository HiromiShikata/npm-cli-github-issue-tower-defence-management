import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import workerThreads from 'node:worker_threads';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';

type HostModule = {
  resolveConsoleListItemUpdateSyncWorkerPath(moduleFileName: string): string;
  createConsoleListItemUpdateSyncWorkerHost(input: {
    consoleDataOutputDir: string;
    workerFilePath: string;
  }): {
    repositoryForPjcode(pjcode: string): {
      listRepositoryNamesWithOwner(): Promise<string[]>;
      readIssueUpdateWatermark(repository: string): Promise<Date | null>;
      patchIssueUpdates(
        updates: { url: string; updatedAt: Date; commentCount: number }[],
      ): Promise<boolean>;
      writeIssueUpdateWatermarks(
        watermarks: ReadonlyMap<string, Date>,
      ): Promise<void>;
    };
    terminate(): Promise<void>;
  };
};

const hostModule = (): HostModule =>
  jest.requireActual<typeof import('./consoleListItemUpdateSyncWorkerHost')>(
    './consoleListItemUpdateSyncWorkerHost',
  );

describe('console list item update sync worker host', () => {
  it.each([
    ['/source/webServer.ts', '/source/consoleListItemUpdateSyncWorker.ts'],
    ['/dist/webServer.js', '/dist/consoleListItemUpdateSyncWorker.js'],
  ])('resolves the worker beside %s', (moduleFileName, expected) => {
    expect(
      hostModule().resolveConsoleListItemUpdateSyncWorkerPath(moduleFileName),
    ).toBe(expected);
  });

  it('runs repository operations in one worker and drains pending calls on termination', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-sync-worker-'),
    );
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    const url = 'https://github.com/example/project/issues/1';
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        items: [
          {
            url,
            repo: 'example/project',
            updatedAt: '2020-01-01T00:00:00.000Z',
            commentCount: 0,
          },
        ],
      }),
    );
    const RealWorker = workerThreads.Worker;
    const spawned = jest
      .spyOn(workerThreads, 'Worker')
      .mockImplementation((fileName, options) => {
        const sourcePath =
          fileName instanceof URL ? fileName.pathname : fileName;
        return new RealWorker(
          `
        const fs = require('node:fs');
        const typescript = require('typescript');
        require.extensions['.ts'] = (loadedModule, sourceFileName) => {
          const source = fs.readFileSync(sourceFileName, 'utf8');
          const output = typescript.transpileModule(source, { compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
          loadedModule._compile(output, sourceFileName);
        };
        require(${JSON.stringify(sourcePath)});
      `,
          { ...options, eval: true },
        );
      });
    let host:
      | ReturnType<HostModule['createConsoleListItemUpdateSyncWorkerHost']>
      | undefined;
    try {
      host = hostModule().createConsoleListItemUpdateSyncWorkerHost({
        consoleDataOutputDir: directory,
        workerFilePath: path.join(
          __dirname,
          'consoleListItemUpdateSyncWorker.ts',
        ),
      });
      const repository = host.repositoryForPjcode('board');
      expect(await repository.listRepositoryNamesWithOwner()).toEqual([
        'example/project',
      ]);
      const updatedAt = new Date('2026-01-01T00:00:00.000Z');
      expect(
        await repository.patchIssueUpdates([
          { url, updatedAt, commentCount: 2 },
        ]),
      ).toBe(true);
      const pending = repository.writeIssueUpdateWatermarks(
        new Map([['example/project', updatedAt]]),
      );
      await host.terminate();
      await pending;
      expect(
        new FileSystemConsoleTabsRepository(
          directory,
          'board',
        ).readIssueUpdateWatermark('example/project'),
      ).toEqual(updatedAt);
      expect(JSON.parse(fs.readFileSync(listPath, 'utf8'))).toMatchObject({
        items: [{ url, updatedAt: updatedAt.toISOString(), commentCount: 2 }],
      });
      expect(spawned).toHaveBeenCalledTimes(1);
    } finally {
      if (host) await host.terminate();
      spawned.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
