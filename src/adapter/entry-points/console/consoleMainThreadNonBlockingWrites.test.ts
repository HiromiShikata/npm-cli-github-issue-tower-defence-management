import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleListItem } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';
import { createConsoleListsSyncWriter } from './consoleListsSyncWriter';
import {
  createConsoleListsRebuilder,
  handleTriage,
  type ConsoleOperationContext,
} from './consoleOperationApi';
import {
  deferConsoleWriteUntilLockIsFree,
  waitForDeferredConsoleWrites,
} from '../handlers/consoleDeferredWriteQueue';

describe('console main-thread deferred writes', () => {
  let outputDirectory: string;
  let configurationDirectory: string;
  const project = mock<Project>();

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-nonblocking-'),
    );
    configurationDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-config-'),
    );
    fs.writeFileSync(
      path.join(configurationDirectory, 'example.config.yaml'),
      'manager: owner\n',
    );
    fs.mkdirSync(path.join(outputDirectory, 'example'), { recursive: true });
    fs.writeFileSync(
      path.join(outputDirectory, 'example', '.console-list-write.lock'),
      'holder',
    );
  });

  afterEach(async () => {
    await waitForDeferredConsoleWrites();
    fs.rmSync(outputDirectory, { recursive: true, force: true });
    fs.rmSync(configurationDirectory, { recursive: true, force: true });
  });

  const measureCall = (call: () => unknown): Promise<number> => {
    const startedAt = performance.now();
    return Promise.resolve(call()).then(() => performance.now() - startedAt);
  };

  test('returns without waiting for the held lock for every lock-deferred main-thread route', async () => {
    const issue = mock<Issue>({
      itemId: 'item-1',
      url: 'https://github.com/example/repository/issues/1',
    });
    const syncWriter = createConsoleListsSyncWriter({
      consoleDataOutputDir: outputDirectory,
      projectConfigDirectory: configurationDirectory,
    });
    const repository = new FileSystemConsoleTabsRepository(
      outputDirectory,
      'example',
    );
    const item: ConsoleListItem = {
      number: 1,
      title: 'Task',
      url: issue.url,
      repo: 'repository',
      nameWithOwner: 'example/repository',
      projectItemId: 'transition-item',
      itemId: 'transition-item',
      isPr: false,
      story: '',
      status: 'Queued',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: null,
      bodyDigest: '',
      relatedOpenPullRequestUrls: [],
    };
    fs.mkdirSync(path.join(outputDirectory, 'example', 'queued'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(outputDirectory, 'example', 'queued', 'list.json'),
      JSON.stringify({ items: [] }),
    );

    const issueRepository = mock<IssueRepository>();
    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'owner-move-item',
      projectId: 'project-id',
      url: issue.url,
      isPr: false,
    });
    issueRepository.updateStatus.mockResolvedValue(undefined);
    const triageProject = mock<Project>({
      id: 'project-id',
      url: 'https://github.com/users/example-owner/projects/1',
      status: {
        name: 'Status',
        fieldId: 'status-field',
        statuses: [
          { id: 'status-todo', name: 'Todo', color: 'GRAY', description: '' },
        ],
      },
    });
    const context: ConsoleOperationContext = {
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => ({
        pjcode: 'example',
        project: triageProject,
      }),
      isPjcodeConfigured: () => true,
      isRepositoryConfigured: () => true,
      consoleDataOutputDir: outputDirectory,
      issueAttachmentRepository: null,
      resolveProjectRepository: null,
      invalidateProject: null,
      updateProjectCacheEntry: null,
      patchItemIntoQueuedTab: null,
      resolveWorkflowProjectBinding: null,
      workflowRepositoryNameWithOwner: null,
    };

    const issueProjectRepository = mock<ProjectRepository>();
    issueProjectRepository.getProject.mockResolvedValue(triageProject);
    const rebuilder = createConsoleListsRebuilder({
      consoleDataOutputDir: outputDirectory,
      consoleProjectConfigDirectory: configurationDirectory,
      resolveProjectRepository: () => issueProjectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry: null,
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: triageProject,
      cacheUsed: false,
    });
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2027-01-01T00:00:00.000Z',
    );

    const synchronousLockWait = jest.spyOn(Atomics, 'wait');
    const durations = [
      await measureCall(() =>
        syncWriter({
          pjcode: 'example',
          project,
          issues: [issue],
          generatedAt: '2027-01-01T00:00:00Z',
        }),
      ),
      await measureCall(() =>
        repository.moveItemToQueuedTab('item-1', 'Queued'),
      ),
      await measureCall(() =>
        repository.patchIssueTabTransition({
          projectItemId: item.projectItemId,
          item,
          targetTabName: 'queued',
        }),
      ),
      await measureCall(() =>
        handleTriage(context, {
          pjcode: 'example',
          action: 'set_status',
          issueUrl: issue.url,
          projectItemId: 'owner-move-item',
          statusName: 'Todo',
        }),
      ),
      await measureCall(() =>
        rebuilder('example', triageProject, { refreshIssues: true }),
      ),
    ];

    const lockWaitCallCount = synchronousLockWait.mock.calls.length;
    synchronousLockWait.mockRestore();
    expect(lockWaitCallCount).toBe(0);
    // A route that blocked on the held lock would wait for the whole lock wait
    // timeout (2 s, CONSOLE_WRITE_LOCK_WAIT_TIMEOUT_MS in consoleListsWriter.ts).
    // A loaded host can add a few hundred ms of file I/O per call, so the bound
    // is that timeout rather than a tight 200 ms budget.
    const blockingLockWaitMs = 2 * 1000;
    expect(durations.every((duration) => duration < blockingLockWaitMs)).toBe(
      true,
    );
    fs.unlinkSync(
      path.join(outputDirectory, 'example', '.console-list-write.lock'),
    );
    await waitForDeferredConsoleWrites();
  });

  test('keeps deferred writes in request order within one project queue', async () => {
    const lockPath = path.join(
      outputDirectory,
      'example',
      '.console-list-write.lock',
    );
    const writes: string[] = [];
    const startedAt = performance.now();
    deferConsoleWriteUntilLockIsFree({
      queueKey: JSON.stringify([outputDirectory, 'example']),
      lockPath,
      write: () => writes.push('first'),
      onError: () => undefined,
    });
    deferConsoleWriteUntilLockIsFree({
      queueKey: JSON.stringify([outputDirectory, 'example']),
      lockPath,
      write: () => writes.push('second'),
      onError: () => undefined,
    });
    expect(performance.now() - startedAt).toBeLessThan(200);
    fs.unlinkSync(lockPath);
    deferConsoleWriteUntilLockIsFree({
      queueKey: JSON.stringify([outputDirectory, 'example']),
      lockPath,
      write: () => writes.push('third'),
      onError: () => undefined,
    });
    await waitForDeferredConsoleWrites();
    expect(writes).toEqual(['first', 'second', 'third']);
  });

  test('does not synchronously wait for a lock held for two seconds', () => {
    const startedAt = performance.now();
    const writer = createConsoleListsSyncWriter({
      consoleDataOutputDir: outputDirectory,
      projectConfigDirectory: configurationDirectory,
    });
    expect(
      writer({
        pjcode: 'example',
        project,
        issues: [],
        generatedAt: '2027-01-01T00:00:00Z',
      }),
    ).toBe(false);
    expect(performance.now() - startedAt).toBeLessThan(200);
  });
});
