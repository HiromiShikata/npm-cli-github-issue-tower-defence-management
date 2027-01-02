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
import { writeConsoleLists } from '../handlers/consoleListsWriter';
import {
  createConsoleListsRebuilder,
  handleTriage,
  type ConsoleOperationContext,
} from './consoleOperationApi';
import { listConsoleOwnerMoves } from './consoleOwnerMoveStore';

const readListItems = (filePath: string): unknown => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return typeof parsed === 'object' && parsed !== null && 'items' in parsed
    ? parsed.items
    : undefined;
};

describe('console deferred write wiring', () => {
  let outputDirectory: string;
  let configurationDirectory: string;
  const project = mock<Project>();

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-wiring-'));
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

  afterEach(() => {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
    fs.rmSync(configurationDirectory, { recursive: true, force: true });
  });

  test('the synchronous scheduled-event writer still reports lock-unavailable', () => {
    const skipped: string[] = [];
    const result = writeConsoleLists({
      consoleDataOutputDir: outputDirectory,
      pjcode: 'example',
      assigneeLogin: 'owner',
      project,
      issues: [],
      onSkipped: (reason) => skipped.push(reason),
    });
    expect(result).toBe(false);
    expect(skipped).toEqual(['lock-unavailable']);
  });

  test('sync writer returns within 200 ms while another process owns the lock', () => {
    const writer = createConsoleListsSyncWriter({
      consoleDataOutputDir: outputDirectory,
      projectConfigDirectory: configurationDirectory,
    });
    const issue = mock<Issue>({
      itemId: 'item-1',
      url: 'https://github.com/example/repository/issues/1',
    });
    const startedAt = Date.now();
    writer({
      pjcode: 'example',
      project,
      issues: [issue],
      generatedAt: '2027-01-01T00:00:00Z',
    });
    expect(Date.now() - startedAt).toBeLessThan(200);
  });

  test.each([
    [
      'moveItemToQueuedTab',
      (repository: FileSystemConsoleTabsRepository) =>
        repository.moveItemToQueuedTab('item-1', 'Queued'),
    ],
  ])(
    '%s returns within 200 ms while another process owns the lock',
    (_name, invoke) => {
      const repository = new FileSystemConsoleTabsRepository(
        outputDirectory,
        'example',
      );
      const startedAt = Date.now();
      invoke(repository);
      expect(Date.now() - startedAt).toBeLessThan(200);
    },
  );

  test.each([
    [
      'applyConsoleOwnerListMove through handleTriage',
      async () => {
        const issueRepository = mock<IssueRepository>();
        const nextProject = mock<Project>({
          id: 'project-id',
          url: 'https://github.com/users/example-owner/projects/1',
          status: {
            name: 'Status',
            fieldId: 'status-field',
            statuses: [
              {
                id: 'status-todo',
                name: 'Todo',
                color: 'GRAY',
                description: '',
              },
            ],
          },
        });
        issueRepository.getProjectItemById.mockResolvedValue({
          itemId: 'owner-move-item',
          projectId: nextProject.id,
          url: 'https://github.com/example-owner/repository/issues/1',
          isPr: false,
        });
        issueRepository.updateStatus.mockResolvedValue(undefined);
        const context: ConsoleOperationContext = {
          resolveIssueRepository: () => issueRepository,
          resolveProject: async () => ({
            pjcode: 'example',
            project: nextProject,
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
        jest.useFakeTimers({ doNotFake: ['Date'] });
        const startedAt = Date.now();
        const response = await handleTriage(context, {
          pjcode: 'example',
          action: 'set_status',
          issueUrl: 'https://github.com/example-owner/repository/issues/1',
          projectItemId: 'owner-move-item',
          statusName: 'Todo',
        });
        expect(Date.now() - startedAt).toBeLessThan(200);
        expect(response.statusCode).toBe(200);
        expect(listConsoleOwnerMoves(outputDirectory, 'example')).toEqual([]);
        fs.unlinkSync(
          path.join(outputDirectory, 'example', '.console-list-write.lock'),
        );
        await jest.advanceTimersByTimeAsync(5000);
        expect(
          listConsoleOwnerMoves(outputDirectory, 'example').map(
            ({ projectItemId }) => projectItemId,
          ),
        ).toEqual(['owner-move-item']);
      },
    ],
    [
      'patchIssueTabTransition',
      async () => {
        const repository = new FileSystemConsoleTabsRepository(
          outputDirectory,
          'example',
        );
        const item: ConsoleListItem = {
          number: 1,
          title: 'Task',
          url: 'https://github.com/example/repository/issues/1',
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
        jest.useFakeTimers({ doNotFake: ['Date'] });
        const startedAt = Date.now();
        repository.patchIssueTabTransition({
          projectItemId: item.projectItemId,
          item,
          targetTabName: 'queued',
        });
        expect(Date.now() - startedAt).toBeLessThan(200);
        expect(
          readListItems(
            path.join(outputDirectory, 'example', 'queued', 'list.json'),
          ),
        ).toEqual([]);
        fs.unlinkSync(
          path.join(outputDirectory, 'example', '.console-list-write.lock'),
        );
        await jest.advanceTimersByTimeAsync(5000);
        expect(
          readListItems(
            path.join(outputDirectory, 'example', 'queued', 'list.json'),
          ),
        ).toEqual([item]);
      },
    ],
    [
      'createConsoleListsRebuilder',
      async () => {
        const issueRepository = mock<IssueRepository>();
        const projectRepository = mock<ProjectRepository>();
        const nextProject = mock<Project>({
          id: 'project-id',
          url: 'https://github.com/users/example-owner/projects/1',
        });
        projectRepository.getProject.mockResolvedValue(nextProject);
        issueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: nextProject,
          cacheUsed: false,
        });
        issueRepository.getLastIssuesFetchedAt.mockReturnValue(
          '2027-01-01T00:00:00.000Z',
        );
        const rebuilder = createConsoleListsRebuilder({
          consoleDataOutputDir: outputDirectory,
          consoleProjectConfigDirectory: configurationDirectory,
          resolveProjectRepository: () => projectRepository,
          resolveIssueRepository: () => issueRepository,
          updateProjectCacheEntry: null,
        });
        jest.useFakeTimers({ doNotFake: ['Date'] });
        const startedAt = Date.now();
        await rebuilder('example', nextProject, { refreshIssues: true });
        expect(Date.now() - startedAt).toBeLessThan(200);
        expect(
          fs.existsSync(
            path.join(outputDirectory, 'example', 'queued', 'list.json'),
          ),
        ).toBe(false);
        fs.unlinkSync(
          path.join(outputDirectory, 'example', '.console-list-write.lock'),
        );
        await jest.advanceTimersByTimeAsync(5000);
        expect(
          fs.existsSync(
            path.join(outputDirectory, 'example', 'queued', 'list.json'),
          ),
        ).toBe(true);
      },
    ],
  ])(
    '%s returns within 200 ms and defers the write until the lock is released',
    async (_name, invoke) => {
      try {
        await invoke();
      } finally {
        jest.useRealTimers();
      }
    },
  );
});
