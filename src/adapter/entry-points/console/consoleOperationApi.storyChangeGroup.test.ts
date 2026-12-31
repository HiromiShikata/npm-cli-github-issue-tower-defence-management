import fs from 'node:fs';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type MockProxy, mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { startWebServer } from './webServer';

const optionRows: [string, string, FieldOption['color']][] = [
  ['option-a', 'Story A', 'BLUE'],
  ['option-b', 'Story B', 'GRAY'],
  ['option-c', 'Story C', 'GREEN'],
  ['option-d', 'Story D', 'RED'],
];

const options = (): FieldOption[] =>
  optionRows.map(([id, name, color]) => ({
    id,
    name,
    color,
    description: '',
  }));

const project = (stories: FieldOption[]): Project => ({
  id: 'project-id',
  url: 'https://github.com/orgs/example-org/projects/1',
  databaseId: 1,
  name: 'Example project',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories,
    workflowManagementStory: { id: 'workflow-story', name: 'Workflow' },
  },
});

type JsonResponse = { statusCode: number; body: Record<string, unknown> };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const parseObject = (text: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(text);
  if (!isObject(value)) throw new Error('response is not an object');
  return value;
};

const waitDeadlineMs = 60_000;
const waitPollIntervalMs = 5;

const post = (
  port: number,
  body: Record<string, unknown>,
  pathname = '/api/reorderstory',
): Promise<JsonResponse> =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: `${pathname}?k=synthetic-token`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (text += chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: parseObject(text),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end(payload);
  });

const waitForResult = async (
  port: number,
  actionId: string,
): Promise<JsonResponse> => {
  const deadline = Date.now() + waitDeadlineMs;
  while (Date.now() < deadline) {
    const response = await post(port, { actionId }, '/api/actionstatus');
    if (response.body.state !== 'in_progress') return response;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(waitPollIntervalMs, deadline - Date.now())),
    );
  }
  throw new Error(
    `action did not finish within ${waitDeadlineMs}ms: ${actionId}`,
  );
};

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + waitDeadlineMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(waitPollIntervalMs, deadline - Date.now())),
    );
  }
  throw new Error(`condition did not become true within ${waitDeadlineMs}ms`);
};

const move = (
  actionId: string,
  storyOptionId: string,
  direction: 'up' | 'down',
) => ({
  pjcode: 'demo',
  storyOptionId,
  direction,
  actionId,
  acceptsInProgress: true,
});

const cloneStories = (
  stories: readonly (Omit<FieldOption, 'id'> & { id: string | null })[],
): FieldOption[] =>
  stories.map((story): FieldOption => {
    if (story.id === null) throw new Error('story option id is required');
    return { ...story, id: story.id };
  });

describe('story option change groups', () => {
  let repository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;
  let currentStories: FieldOption[];
  let server: http.Server;

  beforeEach(async () => {
    currentStories = options();
    repository = mock<ProjectRepository>();
    issueRepository = mock<IssueRepository>();
    repository.getProject.mockImplementation(async () =>
      project(currentStories),
    );
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      currentStories = cloneStories(stories);
      return currentStories;
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: project(currentStories),
      cacheUsed: true,
    });
    server = await startWebServer({
      accessToken: 'synthetic-token',
      uiDistDir: process.cwd(),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      dashboardProjectConfigDirectory: null,
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'demo' ? { pjcode, project: project(currentStories) } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'demo',
      resolveProjectRepository: () => repository,
      port: 0,
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  const port = (): number => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server address unavailable');
    return address.port;
  };

  it('applies move, add, rename and delete as one pending write in arrival order', async () => {
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      return currentStories;
    });
    const first = post(port(), move('group-move', 'option-a', 'down'));
    await waitFor(() => writes === 1);
    const accepted = await Promise.all([
      post(
        port(),
        {
          pjcode: 'demo',
          storyName: 'Added story',
          color: 'RED',
          actionId: 'group-add',
          acceptsInProgress: true,
        },
        '/api/addstory',
      ),
      post(
        port(),
        {
          pjcode: 'demo',
          storyOptionId: 'option-c',
          newName: 'Renamed story',
          actionId: 'group-rename',
          acceptsInProgress: true,
        },
        '/api/renamestory',
      ),
      post(
        port(),
        {
          pjcode: 'demo',
          storyOptionId: 'option-d',
          actionId: 'group-delete',
          acceptsInProgress: true,
        },
        '/api/deletestory',
      ),
    ]);
    expect(
      accepted.every((response) => response.body.state === 'in_progress'),
    ).toBe(true);
    release?.();
    await first;
    const results = await Promise.all(
      ['group-move', 'group-add', 'group-rename', 'group-delete'].map((id) =>
        waitForResult(port(), id),
      ),
    );
    expect(results.map((response) => response.body.state)).toEqual([
      'completed',
      'completed',
      'completed',
      'completed',
    ]);
    expect(results[1].body.result).toEqual(
      expect.objectContaining({ storyOptionId: 'new-option-1' }),
    );
    expect(writes).toBe(2);
    expect(currentStories).toEqual([
      { id: 'option-b', name: 'Story B', color: 'GRAY', description: '' },
      {
        id: 'new-option-1',
        name: 'Added story',
        color: 'RED',
        description: '',
      },
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
      {
        id: 'option-c',
        name: 'Renamed story',
        color: 'GREEN',
        description: '',
      },
    ]);
    expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
  });

  it('fails one invalid grouped change without discarding valid changes', async () => {
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    const first = post(port(), move('valid-first', 'option-a', 'down'));
    await waitFor(() => writes === 1);
    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'missing',
        newName: 'Invalid',
        actionId: 'invalid-rename',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-c',
        newColor: 'PINK',
        actionId: 'valid-color',
        acceptsInProgress: true,
      },
      '/api/storycolor',
    );
    release?.();
    await first;
    expect((await waitForResult(port(), 'invalid-rename')).body.state).toBe(
      'failed',
    );
    expect((await waitForResult(port(), 'valid-color')).body.state).toBe(
      'completed',
    );
    expect(writes).toBe(2);
    expect(currentStories.find((story) => story.id === 'option-c')?.color).toBe(
      'PINK',
    );
  });

  it('applies a resent action once after a successful write even when rebuilding fails', async () => {
    let release: (() => void) | undefined;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    const first = post(port(), move('resend-group', 'option-a', 'down'));
    await waitFor(() => repository.updateStoryList.mock.calls.length === 1);
    const resent = await post(port(), move('resend-group', 'option-a', 'down'));
    expect(resent.body.state).toBe('in_progress');
    release?.();
    await first;
    await waitForResult(port(), 'resend-group');
    expect(repository.updateStoryList).toHaveBeenCalledTimes(1);
    expect(currentStories.map((story) => story.id)).toEqual([
      'option-b',
      'option-a',
      'option-c',
      'option-d',
    ]);
  });

  it('ignores a resend of an applied action when the post-write list rebuild fails', async () => {
    const temporaryConsoleDataOutputDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-story-change-data-'),
    );
    const temporaryProjectConfigDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-story-change-config-'),
    );
    fs.writeFileSync(
      path.join(temporaryProjectConfigDirectory, 'demo.config.yaml'),
      'manager:\n',
    );
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-12-30T00:00:00.000Z',
    );
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    try {
      server = await startWebServer({
        accessToken: 'synthetic-token',
        uiDistDir: process.cwd(),
        consoleDataOutputDir: temporaryConsoleDataOutputDir,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        dashboardProjectConfigDirectory: temporaryProjectConfigDirectory,
        issueRepository,
        resolveProject: async (pjcode) =>
          pjcode === 'demo'
            ? { pjcode, project: project(currentStories) }
            : null,
        isPjcodeConfigured: (pjcode) => pjcode === 'demo',
        resolveProjectRepository: () => repository,
        port: 0,
      });
      let release: (() => void) | undefined;
      repository.updateStoryList.mockImplementation(
        async (_project, stories) => {
          if (release === undefined)
            await new Promise<void>((resolve) => (release = resolve));
          currentStories = cloneStories(stories);
          return currentStories;
        },
      );
      const first = post(
        port(),
        move('rebuild-failure-resend', 'option-a', 'down'),
      );
      await waitFor(() => repository.updateStoryList.mock.calls.length === 1);
      const resent = await post(
        port(),
        move('rebuild-failure-resend', 'option-a', 'down'),
      );
      expect(resent.body.state).toBe('in_progress');
      release?.();
      await first;
      await waitForResult(port(), 'rebuild-failure-resend');
      const resentAfterFailure = await waitForResult(
        port(),
        'rebuild-failure-resend',
      );
      expect(resentAfterFailure.body.state).toBe('completed');
      expect(repository.updateStoryList).toHaveBeenCalledTimes(1);
      expect(currentStories.map((story) => story.id)).toEqual([
        'option-b',
        'option-a',
        'option-c',
        'option-d',
      ]);
    } finally {
      fs.rmSync(temporaryConsoleDataOutputDir, {
        recursive: true,
        force: true,
      });
      fs.rmSync(temporaryProjectConfigDirectory, {
        recursive: true,
        force: true,
      });
    }
  });

  it('combines description and color changes with a waiting sort in arrival order', async () => {
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });

    const first = post(port(), move('sort-group-first', 'option-a', 'down'));
    await waitFor(() => writes === 1);
    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-c',
        description: 'Updated description',
        actionId: 'sort-group-description',
        acceptsInProgress: true,
      },
      '/api/storydescription',
    );
    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-d',
        newColor: 'PINK',
        actionId: 'sort-group-color',
        acceptsInProgress: true,
      },
      '/api/storycolor',
    );
    await post(
      port(),
      {
        pjcode: 'demo',
        actionId: 'sort-group-sort',
        acceptsInProgress: true,
      },
      '/api/sortstoriesbycolor',
    );
    release?.();
    await first;

    await Promise.all(
      ['sort-group-description', 'sort-group-color', 'sort-group-sort'].map(
        (actionId) => waitForResult(port(), actionId),
      ),
    );
    expect(writes).toBe(2);
    expect(repository.updateStoryList.mock.calls[1]?.[1]).toEqual([
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
      {
        id: 'option-c',
        name: 'Story C',
        color: 'GREEN',
        description: 'Updated description',
      },
      { id: 'option-d', name: 'Story D', color: 'PINK', description: '' },
      { id: 'option-b', name: 'Story B', color: 'GRAY', description: '' },
    ]);
  });

  it('renames an added story in the same pending group', async () => {
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      return currentStories;
    });
    const first = post(port(), move('follow-add-first', 'option-a', 'down'));
    await waitFor(() => writes === 1);
    await post(
      port(),
      {
        pjcode: 'demo',
        storyName: 'Added story',
        color: 'RED',
        actionId: 'follow-add',
        acceptsInProgress: true,
      },
      '/api/addstory',
    );
    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'new-option-1',
        newName: 'Renamed added story',
        actionId: 'follow-add-rename',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    release?.();
    await first;
    const renameResult = await waitForResult(port(), 'follow-add-rename');
    expect(renameResult.body.state).toBe('completed');
    expect(writes).toBe(2);
  });

  it('reports every waiting change when the combined write fails', async () => {
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined) {
        await new Promise<void>((resolve) => (release = resolve));
        currentStories = cloneStories(stories);
        return currentStories;
      }
      throw new Error('combined story write failed');
    });

    const first = post(port(), move('failure-group-first', 'option-a', 'down'));
    await waitFor(() => writes === 1);
    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-c',
        newColor: 'PINK',
        actionId: 'failure-group-color',
        acceptsInProgress: true,
      },
      '/api/storycolor',
    );
    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-d',
        description: 'Rejected description',
        actionId: 'failure-group-description',
        acceptsInProgress: true,
      },
      '/api/storydescription',
    );
    release?.();
    await first;

    const results = await Promise.all(
      ['failure-group-color', 'failure-group-description'].map((actionId) =>
        waitForResult(port(), actionId),
      ),
    );
    expect(results.map((result) => result.body.state)).toEqual([
      'failed',
      'failed',
    ]);
    expect(writes).toBe(2);
    expect(repository.updateStoryList.mock.calls[1]?.[1]).toEqual([
      { id: 'option-b', name: 'Story B', color: 'GRAY', description: '' },
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
      { id: 'option-c', name: 'Story C', color: 'PINK', description: '' },
      {
        id: 'option-d',
        name: 'Story D',
        color: 'RED',
        description: 'Rejected description',
      },
    ]);
  });

  it('resolves and applies a press that arrives while a second grouped write runs', async () => {
    const releases: Array<() => void> = [];
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      await new Promise<void>((resolve) => releases.push(resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });

    const first = post(port(), move('second-write-first', 'option-a', 'down'));
    await waitFor(() => writes === 1 && releases.length === 1);
    const queued = await Promise.all([
      post(port(), move('second-write-second', 'option-c', 'up')),
      post(port(), move('second-write-third', 'option-d', 'up')),
    ]);
    expect(
      queued.every((response) => response.body.state === 'in_progress'),
    ).toBe(true);

    releases[0]?.();
    await first;
    await waitFor(() => writes === 2 && releases.length === 2);
    const duringSecondWrite = post(
      port(),
      move('second-write-fourth', 'option-a', 'up'),
    );
    await waitFor(() => writes === 2 && releases.length === 2);
    expect((await duringSecondWrite).body.state).toBe('in_progress');

    releases[1]?.();
    await waitFor(() => writes === 3 && releases.length === 3);
    releases[2]?.();
    await Promise.all([
      waitForResult(port(), 'second-write-second'),
      waitForResult(port(), 'second-write-third'),
      waitForResult(port(), 'second-write-fourth'),
    ]);
    expect(repository.updateStoryList.mock.calls[2]?.[1]).toEqual([
      { id: 'option-b', name: 'Story B', color: 'GRAY', description: '' },
      { id: 'option-c', name: 'Story C', color: 'GREEN', description: '' },
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
      { id: 'option-d', name: 'Story D', color: 'RED', description: '' },
    ]);
    expect(currentStories.map((story) => story.id)).toEqual([
      'option-b',
      'option-c',
      'option-a',
      'option-d',
    ]);
  });

  it('keeps later story operations within the running write plus one combined write', async () => {
    const releases: Array<() => void> = [];
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      await new Promise<void>((resolve) => releases.push(resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      return currentStories;
    });

    const first = post(port(), move('fifo-first-move', 'option-a', 'down'));
    await waitFor(() => writes === 1 && releases.length === 1);
    const queued = await Promise.all([
      post(port(), move('fifo-second-move', 'option-c', 'up')),
      post(
        port(),
        {
          pjcode: 'demo',
          storyName: 'Added story',
          color: 'RED',
          actionId: 'fifo-add',
          acceptsInProgress: true,
        },
        '/api/addstory',
      ),
      post(
        port(),
        {
          pjcode: 'demo',
          storyOptionId: 'option-d',
          newName: 'Renamed story',
          actionId: 'fifo-rename',
          acceptsInProgress: true,
        },
        '/api/renamestory',
      ),
      post(
        port(),
        {
          pjcode: 'demo',
          storyOptionId: 'option-b',
          actionId: 'fifo-delete',
          acceptsInProgress: true,
        },
        '/api/deletestory',
      ),
    ]);
    expect(
      queued.every((response) => response.body.state === 'in_progress'),
    ).toBe(true);

    releases[0]?.();
    await first;
    await waitFor(() => writes === 2 && releases.length === 2);
    const lastMove = post(port(), move('fifo-last-move', 'option-a', 'down'));
    await waitFor(() => writes === 2 && releases.length === 2);
    expect((await lastMove).body.state).toBe('in_progress');
    releases[1]?.();
    await waitFor(() => writes === 3 && releases.length === 3);
    releases[2]?.();

    const results = await Promise.all(
      [
        'fifo-second-move',
        'fifo-add',
        'fifo-rename',
        'fifo-delete',
        'fifo-last-move',
      ].map((actionId) => waitForResult(port(), actionId)),
    );
    expect(results.map((response) => response.body.state)).toEqual([
      'completed',
      'completed',
      'completed',
      'completed',
      'completed',
    ]);
    expect(writes).toBe(3);
    expect(repository.updateStoryList.mock.calls[1]?.[1]).toEqual([
      { id: null, name: 'Added story', color: 'RED', description: '' },
      { id: 'option-c', name: 'Story C', color: 'GREEN', description: '' },
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
      {
        id: 'option-d',
        name: 'Renamed story',
        color: 'RED',
        description: '',
      },
    ]);
    expect(repository.updateStoryList.mock.calls[2]?.[1]).toEqual([
      {
        id: 'new-option-0',
        name: 'Added story',
        color: 'RED',
        description: '',
      },
      { id: 'option-c', name: 'Story C', color: 'GREEN', description: '' },
      {
        id: 'option-d',
        name: 'Renamed story',
        color: 'RED',
        description: '',
      },
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
    ]);
  });

  it('does not close or clear a deleted story until its combined write succeeds', async () => {
    let releaseFirst: (() => void) | undefined;
    let writes = 0;
    const storyIssue = mock<Issue>();
    storyIssue.url = 'https://github.com/example-org/example-repo/issues/1';
    storyIssue.itemId = 'story-item';
    const taskIssue = mock<Issue>();
    taskIssue.url = 'https://github.com/example-org/example-repo/issues/2';
    taskIssue.itemId = 'task-item';
    taskIssue.isClosed = false;
    taskIssue.isPr = false;
    taskIssue.storyOptionId = 'option-d';
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [taskIssue],
      project: project(currentStories),
      cacheUsed: true,
    });
    issueRepository.getStoryObjectMap.mockResolvedValue(
      new Map([
        [
          'option-d',
          {
            story: options()[3],
            storyIssue,
            issues: [taskIssue],
          },
        ],
      ]),
    );
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (writes === 1)
        await new Promise<void>((resolve) => (releaseFirst = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });

    const first = post(port(), move('delete-group-first', 'option-a', 'down'));
    await waitFor(() => writes === 1);
    const pendingDelete = post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-d',
        actionId: 'delete-group-delete',
        acceptsInProgress: true,
      },
      '/api/deletestory',
    );
    expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
    releaseFirst?.();
    await first;
    await pendingDelete;
    expect(writes).toBe(2);
    await waitForResult(port(), 'delete-group-delete');
    expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
      storyIssue.url,
      'completed',
    );
    expect(issueRepository.clearProjectField).toHaveBeenCalledTimes(1);
  });

  it('does not hold a later story write behind the cleanup of a deleted story', async () => {
    const storyIssue = mock<Issue>();
    storyIssue.url = 'https://github.com/example-org/example-repo/issues/1';
    storyIssue.itemId = 'story-item';
    const taskIssue = mock<Issue>();
    taskIssue.url = 'https://github.com/example-org/example-repo/issues/2';
    taskIssue.itemId = 'task-item';
    taskIssue.isClosed = false;
    taskIssue.isPr = false;
    taskIssue.storyOptionId = 'option-d';
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [taskIssue],
      project: project(currentStories),
      cacheUsed: true,
    });
    issueRepository.getStoryObjectMap.mockResolvedValue(
      new Map([
        [
          'option-d',
          {
            story: options()[3],
            storyIssue,
            issues: [taskIssue],
          },
        ],
      ]),
    );
    issueRepository.closeIssueByUrl.mockImplementation(
      () => new Promise<never>(() => undefined),
    );
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      currentStories = cloneStories(stories);
      return currentStories;
    });

    await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-d',
        actionId: 'delete-before-cleanup',
        acceptsInProgress: true,
      },
      '/api/deletestory',
    );
    await waitForResult(port(), 'delete-before-cleanup');
    await waitFor(
      () => issueRepository.closeIssueByUrl.mock.calls.length === 1,
    );

    await post(port(), move('delete-before-cleanup-move', 'option-a', 'down'));
    await waitForResult(port(), 'delete-before-cleanup-move');
    expect(writes).toBe(2);
    expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
      storyIssue.url,
      'completed',
    );
  });

  it('folds renames and a move that arrive during a running write into one further write', async () => {
    currentStories = [
      ...currentStories,
      { id: 'option-e', name: 'Story E', color: 'BLUE', description: '' },
    ];
    const releases: Array<() => void> = [];
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      await new Promise<void>((resolve) => releases.push(resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });

    const first = post(port(), move('fold-first', 'option-a', 'down'));
    await waitFor(() => writes === 1 && releases.length === 1);
    const renameC = await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-c',
        newName: 'Story C renamed',
        actionId: 'fold-rename-c',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    expect(renameC.body.state).toBe('in_progress');
    const renameD = await post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-d',
        newName: 'Story D renamed',
        actionId: 'fold-rename-d',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    expect(renameD.body.state).toBe('in_progress');
    const moveDuringWrite = await post(
      port(),
      move('fold-third', 'option-e', 'up'),
    );
    expect(moveDuringWrite.body.state).toBe('in_progress');

    releases[0]?.();
    await first;
    await waitFor(() => writes === 2 && releases.length === 2);
    releases[1]?.();

    const results = await Promise.all(
      ['fold-first', 'fold-rename-c', 'fold-rename-d', 'fold-third'].map(
        (actionId) => waitForResult(port(), actionId),
      ),
    );
    expect(results.map((response) => response.body.state)).toEqual([
      'completed',
      'completed',
      'completed',
      'completed',
    ]);
    expect(writes).toBe(2);
    expect(repository.updateStoryList.mock.calls[1]?.[1]).toEqual([
      { id: 'option-b', name: 'Story B', color: 'GRAY', description: '' },
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
      {
        id: 'option-c',
        name: 'Story C renamed',
        color: 'GREEN',
        description: '',
      },
      {
        id: 'option-e',
        name: 'Story E',
        color: 'BLUE',
        description: '',
      },
      {
        id: 'option-d',
        name: 'Story D renamed',
        color: 'RED',
        description: '',
      },
    ]);
    expect(currentStories).toEqual(
      repository.updateStoryList.mock.calls[1]?.[1],
    );
  });
});
