import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import workerThreads from 'node:worker_threads';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project, StoryOption } from '../../../domain/entities/Project';
import type { StoryObjectMap } from '../../../domain/entities/StoryObjectMap';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { handleDeleteStory } from './consoleOperationApi';
import { listConsoleOwnerMoves } from './consoleOwnerMoveStore';
import { createConsoleListItemUpdateSyncWorkerHost } from './consoleListItemUpdateSyncWorkerHost';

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readListItems = (listPath: string): unknown => {
  const parsed: unknown = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  return isRecord(parsed) ? parsed.items : undefined;
};

describe('console update sync worker lifecycle and locking', () => {
  it('rejects all pending calls on worker failure and starts a new worker for the next call', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-worker-failure-'),
    );
    const RealWorker = workerThreads.Worker;
    const spawned = jest
      .spyOn(workerThreads, 'Worker')
      .mockImplementation((fileName, options) => {
        if (spawned.mock.calls.length === 1)
          return new RealWorker(
            `require('node:worker_threads').parentPort.once('message', () => { throw new Error('worker failure'); });`,
            { ...options, eval: true },
          );
        const sourcePath =
          fileName instanceof URL ? fileName.pathname : fileName;
        return new RealWorker(
          `${loader} require(process.env.TEST_WORKER_PATH);`,
          {
            ...options,
            eval: true,
            env: { ...process.env, TEST_WORKER_PATH: String(sourcePath) },
          },
        );
      });
    const host = createConsoleListItemUpdateSyncWorkerHost({
      consoleDataOutputDir: directory,
      workerFilePath: workerPath,
    });
    try {
      const repository = host.repositoryForPjcode('board');
      const pending = [
        repository.listRepositoryNamesWithOwner(),
        repository.readIssueUpdateWatermark('example/project'),
        repository.listRepositoryNamesWithOwner(),
      ];
      const results = await Promise.allSettled(pending);
      expect(results.map((result) => result.status)).toEqual([
        'rejected',
        'rejected',
        'rejected',
      ]);
      expect(await repository.listRepositoryNamesWithOwner()).toEqual([]);
      expect(spawned).toHaveBeenCalledTimes(2);
    } finally {
      await host.terminate();
      spawned.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 30000);

  it('waits for a pending write and observes worker exit on termination', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-worker-exit-'),
    );
    const RealWorker = workerThreads.Worker;
    const spawnedWorkers: workerThreads.Worker[] = [];
    const exits: Promise<number>[] = [];
    const spawned = jest
      .spyOn(workerThreads, 'Worker')
      .mockImplementation((fileName, options) => {
        const sourcePath =
          fileName instanceof URL ? fileName.pathname : fileName;
        const instance = new RealWorker(
          `${loader} const originalWrite = fs.writeFileSync; fs.writeFileSync = function (...args) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); return originalWrite.apply(this, args); }; require(process.env.TEST_WORKER_PATH);`,
          {
            ...options,
            eval: true,
            env: { ...process.env, TEST_WORKER_PATH: String(sourcePath) },
          },
        );
        spawnedWorkers.push(instance);
        exits.push(new Promise((resolve) => instance.once('exit', resolve)));
        return instance;
      });
    const host = createConsoleListItemUpdateSyncWorkerHost({
      consoleDataOutputDir: directory,
      workerFilePath: workerPath,
    });
    try {
      const pending = host
        .repositoryForPjcode('board')
        .writeIssueUpdateWatermarks(new Map([['example/project', updatedAt]]));
      await host.terminate();
      await pending;
      expect(await exits[0]).toEqual(expect.any(Number));
      expect(
        new FileSystemConsoleTabsRepository(
          directory,
          'board',
        ).readIssueUpdateWatermark('example/project'),
      ).toEqual(updatedAt);
      expect(spawnedWorkers[0].threadId).toBe(-1);
    } finally {
      await host.terminate();
      spawned.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 30000);

  it('defers a locked deletion behind a worker update and keeps both', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-worker-lock-'),
    );
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        items: [
          {
            projectItemId: 'delete',
            url: 'https://github.com/example/project/issues/2',
          },
          {
            projectItemId: 'keep',
            url,
            updatedAt: '2020-01-01T00:00:00.000Z',
            commentCount: 0,
          },
        ],
      }),
    );
    const RealWorker = workerThreads.Worker;
    let signalLock: () => void = () => {};
    const lockHeld = new Promise<void>((resolve) => {
      signalLock = resolve;
    });
    const spawned = jest
      .spyOn(workerThreads, 'Worker')
      .mockImplementation((fileName, options) => {
        const sourcePath =
          fileName instanceof URL ? fileName.pathname : fileName;
        const instance = new RealWorker(
          `${loader}
        const { parentPort } = require('node:worker_threads');
        const originalOpen = fs.openSync;
        fs.openSync = function (...args) {
          const result = originalOpen.apply(this, args);
          if (String(args[0]).endsWith('.console-list-write.lock')) parentPort.postMessage({ testLockHeld: true });
          return result;
        };
        const originalRename = fs.renameSync;
        fs.renameSync = function (...args) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
          return originalRename.apply(this, args);
        };
        require(process.env.TEST_WORKER_PATH);`,
          {
            ...options,
            eval: true,
            env: { ...process.env, TEST_WORKER_PATH: String(sourcePath) },
          },
        );
        instance.on('message', (message: unknown) => {
          if (isRecord(message) && message.testLockHeld === true) signalLock();
        });
        return instance;
      });
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    const host = createConsoleListItemUpdateSyncWorkerHost({
      consoleDataOutputDir: directory,
      workerFilePath: workerPath,
    });
    try {
      const pending = host
        .repositoryForPjcode('board')
        .patchIssueUpdates([{ url, updatedAt, commentCount: 2 }]);
      await lockHeld;
      const issueRepository = mock<IssueRepository>();
      const projectRepository = mock<ProjectRepository>();
      const deletionStory: StoryOption = {
        id: 'story-remove',
        name: 'Remove',
        color: 'BLUE',
        description: '',
      };
      const deletionProject: Project = {
        ...mock<Project>(),
        id: 'project-id',
        url: 'https://github.com/users/example-owner/projects/1',
        story: {
          name: 'Story',
          fieldId: 'story-field',
          databaseId: 1,
          stories: [deletionStory],
          workflowManagementStory: { id: 'workflow', name: 'Workflow' },
        },
      };
      const deletedStory: Issue = {
        ...mock<Issue>(),
        itemId: 'delete',
        url: 'https://github.com/example/project/issues/2',
        title: 'Remove',
        labels: ['story'],
        isPr: false,
        isClosed: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          'story-remove',
          { story: deletionStory, storyIssue: deletedStory, issues: [] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [deletedStory],
        project: deletionProject,
        cacheUsed: false,
      });
      issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
      projectRepository.getProject.mockResolvedValue(deletionProject);
      projectRepository.updateStoryList.mockResolvedValue([]);
      const context: ConsoleOperationContext = {
        resolveIssueRepository: () => issueRepository,
        resolveProject: async () => ({
          pjcode: 'board',
          project: deletionProject,
        }),
        isPjcodeConfigured: () => true,
        isRepositoryConfigured: () => true,
        consoleDataOutputDir: directory,
        issueAttachmentRepository: null,
        resolveProjectRepository: () => projectRepository,
        invalidateProject: null,
        updateProjectCacheEntry: null,
        patchItemIntoQueuedTab: null,
        resolveWorkflowProjectBinding: null,
        workflowRepositoryNameWithOwner: null,
      };
      const response = await handleDeleteStory(context, {
        pjcode: 'board',
        storyOptionId: 'story-remove',
      });
      await response.backgroundTask;
      const deadline = Date.now() + 20000;
      while (
        listConsoleOwnerMoves(directory, 'board').length === 0 &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('Deferred a console list move for board'),
        expect.anything(),
      );
      expect(
        listConsoleOwnerMoves(directory, 'board').map(
          (move) => move.projectItemId,
        ),
      ).toEqual(['delete']);
      expect(await pending).toBe(true);
      expect(readListItems(listPath)).toEqual([
        {
          projectItemId: 'keep',
          url,
          updatedAt: updatedAt.toISOString(),
          commentCount: 2,
        },
      ]);
    } finally {
      await host.terminate();
      spawned.mockRestore();
      consoleError.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 120000);
});
