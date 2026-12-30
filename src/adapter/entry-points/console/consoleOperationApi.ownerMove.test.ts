import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { StoryObjectMap } from '../../../domain/entities/StoryObjectMap';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import {
  appendConsoleOwnerMove,
  listConsoleOwnerMoves,
} from './consoleOwnerMoveStore';
import { withConsoleListsWriteLock } from '../handlers/consoleListsWriter';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { handleDeleteStory, handleTriage } from './consoleOperationApi';

describe('console owner move records used by console operations', () => {
  let outputDirectory: string;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-02T12:00:00Z'));
    outputDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-owner-moves-'),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  });

  const project = (): Project => ({
    ...mock<Project>(),
    id: 'project-id',
    url: 'https://github.com/users/example-owner/projects/1',
    status: {
      name: 'Status',
      fieldId: 'status-field',
      statuses: [
        { id: 'status-todo', name: 'Todo', color: 'GRAY', description: '' },
      ],
    },
    story: {
      name: 'Story',
      fieldId: 'story-field',
      databaseId: 1,
      stories: [
        { id: 'story-remove', name: 'Remove', color: 'BLUE', description: '' },
        { id: 'workflow', name: 'Workflow', color: 'GRAY', description: '' },
      ],
      workflowManagementStory: { id: 'workflow', name: 'Workflow' },
    },
  });

  const operationContext = (
    issueRepository: ReturnType<typeof mock<IssueRepository>>,
    nextProject: Project,
    projectRepository: ReturnType<typeof mock<ProjectRepository>> | null = null,
  ): ConsoleOperationContext => ({
    resolveIssueRepository: () => issueRepository,
    resolveProject: async () => ({ pjcode: 'example', project: nextProject }),
    isPjcodeConfigured: () => true,
    isRepositoryConfigured: () => true,
    consoleDataOutputDir: outputDirectory,
    issueAttachmentRepository: null,
    resolveProjectRepository:
      projectRepository === null ? null : () => projectRepository,
    invalidateProject: null,
    updateProjectCacheEntry: null,
    patchItemIntoQueuedTab: null,
    resolveWorkflowProjectBinding: null,
    workflowRepositoryNameWithOwner: null,
  });

  const projectItem = (itemId: string, url: string): Issue => ({
    ...mock<Issue>(),
    itemId,
    url,
    isPr: url.includes('/pull/'),
    isClosed: false,
    story: null,
  });

  it('records owner moves from the real status, story, and close operations', async () => {
    const nextProject = project();
    const issueRepository = mock<IssueRepository>();
    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'status-item',
      projectId: nextProject.id,
      url: 'https://github.com/example-owner/repository/issues/1',
      isPr: false,
    });
    issueRepository.updateStatus.mockResolvedValue(undefined);
    issueRepository.updateStory.mockResolvedValue(undefined);
    issueRepository.closePullRequest.mockResolvedValue(undefined);

    await handleTriage(operationContext(issueRepository, nextProject), {
      pjcode: 'example',
      action: 'set_status',
      issueUrl: 'https://github.com/example-owner/repository/issues/1',
      projectItemId: 'status-item',
      statusName: 'Todo',
    });

    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'story-item',
      projectId: nextProject.id,
      url: 'https://github.com/example-owner/repository/issues/2',
      isPr: false,
    });
    await handleTriage(operationContext(issueRepository, nextProject), {
      pjcode: 'example',
      action: 'set_story',
      issueUrl: 'https://github.com/example-owner/repository/issues/2',
      projectItemId: 'story-item',
      storyOptionId: 'story-remove',
    });

    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'close-item',
      projectId: nextProject.id,
      url: 'https://github.com/example-owner/repository/pull/3',
      isPr: true,
    });
    await handleTriage(operationContext(issueRepository, nextProject), {
      pjcode: 'example',
      action: 'close',
      issueUrl: 'https://github.com/example-owner/repository/pull/3',
      projectItemId: 'close-item',
    });

    const moves = listConsoleOwnerMoves(outputDirectory, 'example');
    expect(moves.map(({ projectItemId }) => projectItemId)).toEqual([
      'status-item',
      'story-item',
      'close-item',
    ]);
    expect(moves[0].tabs).toEqual([
      'prs',
      'failed-preparation',
      'todo-by-human',
      'in-tmux-by-human',
    ]);
    expect(moves[1].tabs).toEqual(['workflow-blocker']);
    expect(moves[2].tabs).toEqual([
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'todo-by-human',
      'queued',
      'stories',
    ]);
  });

  it('records all list tabs for story deletion and its removed items', async () => {
    const nextProject = project();
    const issueRepository = mock<IssueRepository>();
    const projectRepository = mock<ProjectRepository>();
    const storyTask = Object.assign(
      projectItem(
        'task-item',
        'https://github.com/example-owner/repository/issues/11',
      ),
      { storyOptionId: 'story-remove' },
    );
    const storyIssue = Object.assign(
      projectItem(
        'story-item',
        'https://github.com/example-owner/repository/issues/10',
      ),
      { title: 'Remove', labels: ['story'] },
    );
    const storyObjectMap: StoryObjectMap = new Map([
      [
        'story-remove',
        {
          story: nextProject.story?.stories[0] ?? {
            id: 'story-remove',
            name: 'Remove',
            color: 'BLUE',
            description: '',
          },
          storyIssue,
          issues: [storyTask],
        },
      ],
    ]);
    issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [storyIssue, storyTask],
      project: nextProject,
      cacheUsed: false,
    });
    issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    issueRepository.clearProjectField.mockResolvedValue(undefined);
    projectRepository.getProject.mockResolvedValue(nextProject);
    projectRepository.updateStoryList.mockResolvedValue([]);

    const response = await handleDeleteStory(
      operationContext(issueRepository, nextProject, projectRepository),
      { pjcode: 'example', storyOptionId: 'story-remove' },
    );
    await response.backgroundTask;

    const moves = listConsoleOwnerMoves(outputDirectory, 'example');
    expect(moves.map(({ projectItemId }) => projectItemId)).toEqual([
      'story-item',
      'task-item',
    ]);
    expect(moves).toHaveLength(2);
    expect(moves.every(({ tabs }) => tabs)).toBe(true);
    expect(moves[0].tabs).toEqual([
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'todo-by-human',
      'queued',
      'stories',
    ]);
    expect(moves[1].tabs).toEqual(moves[0].tabs);
  });

  it('records the tabs covered by a status, story, or all-tab operation', () => {
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'status-item',
      tabs: ['prs', 'failed-preparation', 'todo-by-human', 'in-tmux-by-human'],
      movedAtMs: Date.parse('2026-01-02T03:04:05Z'),
    });
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'story-item',
      tabs: ['workflow-blocker'],
      movedAtMs: Date.parse('2026-01-02T03:04:06Z'),
    });
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'deleted-item',
      tabs: [
        'workflow-blocker',
        'prs',
        'failed-preparation',
        'todo-by-human',
        'queued',
        'stories',
      ],
      movedAtMs: Date.parse('2026-01-02T03:04:07Z'),
    });

    expect(listConsoleOwnerMoves(outputDirectory, 'example')).toEqual([
      {
        projectItemId: 'status-item',
        tabs: [
          'prs',
          'failed-preparation',
          'todo-by-human',
          'in-tmux-by-human',
        ],
        movedAtMs: Date.parse('2026-01-02T03:04:05Z'),
      },
      {
        projectItemId: 'story-item',
        tabs: ['workflow-blocker'],
        movedAtMs: Date.parse('2026-01-02T03:04:06Z'),
      },
      {
        projectItemId: 'deleted-item',
        tabs: [
          'workflow-blocker',
          'prs',
          'failed-preparation',
          'todo-by-human',
          'queued',
          'stories',
        ],
        movedAtMs: Date.parse('2026-01-02T03:04:07Z'),
      },
    ]);
  });

  it('takes the console list lock before recording an owner move', async () => {
    const nextProject = project();
    const issueRepository = mock<IssueRepository>();
    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'locked-item',
      projectId: nextProject.id,
      url: 'https://github.com/example-owner/repository/issues/1',
      isPr: false,
    });
    issueRepository.updateStatus.mockResolvedValue(undefined);
    const lockPath = path.join(
      outputDirectory,
      'example',
      '.console-list-write.lock',
    );
    const originalOpenSync = fs.openSync;
    const openSync = jest
      .spyOn(fs, 'openSync')
      .mockImplementation((filePath, flags, mode) =>
        originalOpenSync(filePath, flags, mode),
      );

    try {
      await handleTriage(operationContext(issueRepository, nextProject), {
        pjcode: 'example',
        action: 'set_status',
        issueUrl: 'https://github.com/example-owner/repository/issues/1',
        projectItemId: 'locked-item',
        statusName: 'Todo',
      });
      expect(
        openSync.mock.calls.some(([filePath]) => String(filePath) === lockPath),
      ).toBe(true);
    } finally {
      openSync.mockRestore();
    }
  });

  it('prunes records older than 24 hours and tolerates unreadable lines', () => {
    jest.setSystemTime(new Date('2026-01-03T00:00:01Z'));
    const recordPath = path.join(
      outputDirectory,
      'example',
      '.owner-moves.jsonl',
    );
    fs.mkdirSync(path.dirname(recordPath), { recursive: true });
    fs.writeFileSync(
      recordPath,
      [
        '{not-json}',
        JSON.stringify({
          projectItemId: 'old-item',
          tabs: ['prs'],
          movedAtMs: Date.parse('2026-01-01T00:00:00Z'),
        }),
        JSON.stringify({
          projectItemId: 'current-item',
          tabs: ['queued'],
          movedAtMs: Date.parse('2026-01-02T00:00:02Z'),
        }),
      ].join('\n'),
    );
    const fileBeforeList = fs.readFileSync(recordPath, 'utf8');
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      expect(listConsoleOwnerMoves(outputDirectory, 'example')).toEqual([
        {
          projectItemId: 'current-item',
          tabs: ['queued'],
          movedAtMs: Date.parse('2026-01-02T00:00:02Z'),
        },
      ]);
      expect(fs.readFileSync(recordPath, 'utf8')).toBe(fileBeforeList);
      appendConsoleOwnerMove(outputDirectory, 'example', {
        projectItemId: 'appended-item',
        tabs: ['prs'],
        movedAtMs: Date.parse('2026-01-03T00:00:01Z'),
      });
      expect(fs.readFileSync(recordPath, 'utf8').split('\n')).toEqual([
        JSON.stringify({
          projectItemId: 'current-item',
          tabs: ['queued'],
          movedAtMs: Date.parse('2026-01-02T00:00:02Z'),
        }),
        JSON.stringify({
          projectItemId: 'appended-item',
          tabs: ['prs'],
          movedAtMs: Date.parse('2026-01-03T00:00:01Z'),
        }),
      ]);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('propagates owner move read errors and leaves the file unchanged', () => {
    const recordPath = path.join(
      outputDirectory,
      'example',
      '.owner-moves.jsonl',
    );
    fs.mkdirSync(path.dirname(recordPath), { recursive: true });
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        projectItemId: 'existing-item',
        tabs: ['prs'],
        movedAtMs: Date.now(),
      }),
    );
    const before = fs.readFileSync(recordPath, 'utf8');
    const readFileSync = jest
      .spyOn(fs, 'readFileSync')
      .mockImplementation(() => {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      });
    try {
      expect(() => listConsoleOwnerMoves(outputDirectory, 'example')).toThrow(
        'permission denied',
      );
      expect(() =>
        appendConsoleOwnerMove(outputDirectory, 'example', {
          projectItemId: 'new-item',
          tabs: ['queued'],
          movedAtMs: Date.now(),
        }),
      ).toThrow('permission denied');
    } finally {
      readFileSync.mockRestore();
    }
    expect(fs.readFileSync(recordPath, 'utf8')).toBe(before);
  });

  it('does not apply a console list operation when a recent lock is unavailable', () => {
    jest.useRealTimers();
    const lockDirectory = path.join(outputDirectory, 'example');
    fs.mkdirSync(lockDirectory, { recursive: true });
    const lockPath = path.join(lockDirectory, '.console-list-write.lock');
    fs.writeFileSync(lockPath, 'held');
    const apply = jest.fn();
    expect(() =>
      withConsoleListsWriteLock(outputDirectory, 'example', apply),
    ).toThrow(/console list write lock/);
    expect(apply).not.toHaveBeenCalled();
  });

  it('keeps a successful operation and records the move once the lock is free', async () => {
    jest.useRealTimers();
    jest.useFakeTimers({ doNotFake: ['Date'] });
    const nextProject = project();
    const issueRepository = mock<IssueRepository>();
    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'contended-item',
      projectId: nextProject.id,
      url: 'https://github.com/example-owner/repository/issues/1',
      isPr: false,
    });
    issueRepository.updateStatus.mockResolvedValue(undefined);
    const lockDirectory = path.join(outputDirectory, 'example');
    fs.mkdirSync(lockDirectory, { recursive: true });
    const lockPath = path.join(lockDirectory, '.console-list-write.lock');
    fs.writeFileSync(lockPath, 'held');
    const consoleError = jest.spyOn(console, 'error').mockImplementation();

    try {
      const response = await handleTriage(
        operationContext(issueRepository, nextProject),
        {
          pjcode: 'example',
          action: 'set_status',
          issueUrl: 'https://github.com/example-owner/repository/issues/1',
          projectItemId: 'contended-item',
          statusName: 'Todo',
        },
      );

      expect(response.statusCode).toBe(200);
      expect(listConsoleOwnerMoves(outputDirectory, 'example')).toEqual([]);
      expect(consoleError).toHaveBeenCalled();

      fs.unlinkSync(lockPath);
      jest.advanceTimersByTime(5000);

      expect(
        listConsoleOwnerMoves(outputDirectory, 'example').map(
          (move) => move.projectItemId,
        ),
      ).toEqual(['contended-item']);
    } finally {
      consoleError.mockRestore();
    }
  }, 15000);

  it.each([
    {
      name: 'keeps retrying a deferred move until a long held lock is free',
      releaseBeforeRetry: false,
      expectedMessage: 'Deferred a console list move for example:',
      expectedMessageCount: 13,
    },
    {
      name: 'logs a deferred move that fails after the lock is released',
      releaseBeforeRetry: true,
      expectedMessage:
        'Failed to apply a deferred console list move for example:',
      expectedMessageCount: 1,
    },
  ])(
    '$name',
    async ({ releaseBeforeRetry, expectedMessage, expectedMessageCount }) => {
      jest.useRealTimers();
      jest.useFakeTimers({ doNotFake: ['Date'] });
      const nextProject = project();
      const issueRepository = mock<IssueRepository>();
      issueRepository.getProjectItemById.mockResolvedValue({
        itemId: 'contended-item',
        projectId: nextProject.id,
        url: 'https://github.com/example-owner/repository/issues/1',
        isPr: false,
      });
      issueRepository.updateStatus.mockResolvedValue(undefined);
      const lockDirectory = path.join(outputDirectory, 'example');
      fs.mkdirSync(lockDirectory, { recursive: true });
      const lockPath = path.join(lockDirectory, '.console-list-write.lock');
      fs.writeFileSync(lockPath, 'held');
      const oneDayAhead = new Date(Date.now() + 24 * 60 * 60 * 1000);
      fs.utimesSync(lockPath, oneDayAhead, oneDayAhead);
      let nowMs = Date.now();
      const dateNow = jest
        .spyOn(Date, 'now')
        .mockImplementation(() => (nowMs += 1000));
      const consoleError = jest.spyOn(console, 'error').mockImplementation();

      try {
        await handleTriage(operationContext(issueRepository, nextProject), {
          pjcode: 'example',
          action: 'set_status',
          issueUrl: 'https://github.com/example-owner/repository/issues/1',
          projectItemId: 'contended-item',
          statusName: 'Todo',
        });
        if (releaseBeforeRetry) {
          fs.unlinkSync(lockPath);
          fs.mkdirSync(path.join(lockDirectory, '.owner-moves.jsonl'));
        }
        jest.advanceTimersByTime(60 * 1000);
        if (!releaseBeforeRetry) {
          fs.unlinkSync(lockPath);
          jest.advanceTimersByTime(5000);
          expect(
            listConsoleOwnerMoves(outputDirectory, 'example').map(
              (move) => move.projectItemId,
            ),
          ).toEqual(['contended-item']);
        }

        expect(
          consoleError.mock.calls.filter(
            ([message]) => message === expectedMessage,
          ),
        ).toHaveLength(expectedMessageCount);
      } finally {
        consoleError.mockRestore();
        dateNow.mockRestore();
      }
    },
    30000,
  );

  it('continues deleting story items after one list removal fails and rejects afterward', async () => {
    const nextProject = project();
    const issueRepository = mock<IssueRepository>();
    const projectRepository = mock<ProjectRepository>();
    const storyIssue = Object.assign(
      projectItem(
        'story-item',
        'https://github.com/example-owner/repository/issues/10',
      ),
      { title: 'Remove', labels: ['story'] },
    );
    const firstTask = Object.assign(
      projectItem(
        'first-task',
        'https://github.com/example-owner/repository/issues/11',
      ),
      { storyOptionId: 'story-remove' },
    );
    const secondTask = Object.assign(
      projectItem(
        'second-task',
        'https://github.com/example-owner/repository/issues/12',
      ),
      { storyOptionId: 'story-remove' },
    );
    const storyObjectMap: StoryObjectMap = new Map([
      [
        'story-remove',
        {
          story: nextProject.story?.stories[0] ?? {
            id: 'story-remove',
            name: 'Remove',
            color: 'BLUE',
            description: '',
          },
          storyIssue,
          issues: [firstTask, secondTask],
        },
      ],
    ]);
    issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [storyIssue, firstTask, secondTask],
      project: nextProject,
      cacheUsed: false,
    });
    issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    issueRepository.clearProjectField.mockResolvedValue(undefined);
    projectRepository.getProject.mockResolvedValue(nextProject);
    projectRepository.updateStoryList.mockResolvedValue([]);

    const listPath = path.join(
      outputDirectory,
      'example',
      'workflow-blocker',
      'list.json',
    );
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        generatedAt: '2026-01-02T00:00:00.000Z',
        items: [
          { projectItemId: 'first-task' },
          { projectItemId: 'second-task' },
        ],
      }),
    );
    const originalRenameSync = fs.renameSync;
    let failed = false;
    const renameSync = jest
      .spyOn(fs, 'renameSync')
      .mockImplementation((from, to) => {
        if (!failed && String(to) === listPath) {
          failed = true;
          throw new Error('disk full');
        }
        originalRenameSync(from, to);
      });
    try {
      const response = await handleDeleteStory(
        operationContext(issueRepository, nextProject, projectRepository),
        { pjcode: 'example', storyOptionId: 'story-remove' },
      );
      await expect(response.backgroundTask).rejects.toThrow(
        'Failed to remove deleted story items from console lists',
      );
    } finally {
      renameSync.mockRestore();
    }
    expect(issueRepository.clearProjectField).toHaveBeenCalledTimes(2);
  });
});
