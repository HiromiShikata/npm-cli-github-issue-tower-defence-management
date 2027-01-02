import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type RepositoryConstructor =
  typeof import('./FileSystemConsoleTabsRepository').FileSystemConsoleTabsRepository;

const loadRepositoryConstructor = (
  workerThreadId: number,
): RepositoryConstructor => {
  let repositoryConstructor: RepositoryConstructor | null = null;
  jest.isolateModules(() => {
    jest.doMock('node:worker_threads', () => ({ threadId: workerThreadId }));
    const loadedModule = jest.requireActual<
      typeof import('./FileSystemConsoleTabsRepository')
    >('./FileSystemConsoleTabsRepository');
    repositoryConstructor = loadedModule.FileSystemConsoleTabsRepository;
    jest.dontMock('node:worker_threads');
  });
  if (repositoryConstructor === null) {
    throw new Error('repository constructor was not loaded');
  }
  return repositoryConstructor;
};

describe('FileSystemConsoleTabsRepository atomic writes', () => {
  it('uses different temporary paths for different worker thread ids', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-tabs-thread-id-'),
    );
    const rename = jest.spyOn(fs, 'renameSync');
    try {
      const MainThreadRepository = loadRepositoryConstructor(0);
      const WorkerThreadRepository = loadRepositoryConstructor(7);

      new MainThreadRepository(directory, 'board').writeIssueUpdateWatermark(
        'acme/repository',
        new Date('2026-12-28T00:03:00.000Z'),
      );
      new WorkerThreadRepository(directory, 'board').writeIssueUpdateWatermark(
        'acme/repository',
        new Date('2026-12-28T00:04:00.000Z'),
      );

      const temporaryPaths = rename.mock.calls.map(([source]) =>
        String(source),
      );
      expect(temporaryPaths).toHaveLength(2);
      const temporaryPathPrefix = `${path.join(directory, 'board', '.issue-update-watermarks.json')}.tmp.`;
      expect(temporaryPaths[0].startsWith(temporaryPathPrefix)).toBe(true);
      expect(temporaryPaths[1].startsWith(temporaryPathPrefix)).toBe(true);
      expect(temporaryPaths[0]).not.toBe(temporaryPaths[1]);
    } finally {
      rename.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
