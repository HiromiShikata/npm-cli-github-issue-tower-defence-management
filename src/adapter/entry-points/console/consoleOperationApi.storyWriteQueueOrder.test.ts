import fs from 'node:fs';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type MockProxy, mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { startWebServer as StartWebServer } from './webServer';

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

const waitDeadlineMs = 20_000;
const pendingRequests = new Set<http.ClientRequest>();
let writeState = {
  cleanupStarted: false,
  blockedWrites: new Set<() => void>(),
};
let waitAbort = new AbortController();

const createBlockWrite = () => {
  const state = writeState;
  return (setRelease: (release: () => void) => void): Promise<void> =>
    new Promise<void>((resolve) => {
      const release = () => {
        state.blockedWrites.delete(release);
        resolve();
      };
      setRelease(release);
      if (state.cleanupStarted) release();
      else state.blockedWrites.add(release);
    });
};

const pause = (duration: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, duration);
    signal.addEventListener('abort', finish, { once: true });
  });
const waitPollIntervalMs = 5;

const post = (
  port: number,
  body: Record<string, unknown>,
  pathname = '/api/reorderstory',
): Promise<JsonResponse> => {
  const result = new Promise<JsonResponse>((resolve, reject) => {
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
    pendingRequests.add(request);
    const timer = setTimeout(() => {
      request.destroy(
        new Error(
          `request to ${pathname} did not finish within ${waitDeadlineMs}ms`,
        ),
      );
    }, waitDeadlineMs);
    request.on('close', () => {
      clearTimeout(timer);
      pendingRequests.delete(request);
    });
    request.on('error', reject);
    request.end(payload);
  });
  void result.catch(() => undefined);
  return result;
};

const waitForResult = async (
  port: number,
  actionId: string,
): Promise<JsonResponse> => {
  const deadline = Date.now() + waitDeadlineMs;
  const signal = waitAbort.signal;
  while (!signal.aborted && Date.now() < deadline) {
    const response = await post(port, { actionId }, '/api/actionstatus');
    if (response.body.state !== 'in_progress') return response;
    await pause(Math.min(waitPollIntervalMs, deadline - Date.now()), signal);
  }
  throw new Error(
    `action did not finish within ${waitDeadlineMs}ms: ${actionId}`,
  );
};

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + waitDeadlineMs;
  const signal = waitAbort.signal;
  while (!signal.aborted && Date.now() < deadline) {
    if (condition()) return;
    await pause(Math.min(waitPollIntervalMs, deadline - Date.now()), signal);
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

describe('story write queue order', () => {
  let repository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;
  let currentStories: FieldOption[];
  let server: http.Server;
  let startWebServer: typeof StartWebServer;

  beforeEach(async () => {
    jest.resetModules();
    ({ startWebServer } = await import('./webServer'));
    writeState = { cleanupStarted: false, blockedWrites: new Set() };
    waitAbort = new AbortController();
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
    writeState.cleanupStarted = true;
    waitAbort.abort();
    for (const release of writeState.blockedWrites) release();
    for (const request of pendingRequests) request.destroy();
    if (server?.listening) {
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      server.closeAllConnections();
      await closed;
    }
  });

  const port = (): number => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server address unavailable');
    return address.port;
  };

  it('creates the issue for a grouped add only after its option write completes', async () => {
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    let writes = 0;
    const order: string[] = [];
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (writes === 1) await blockWrite((resolve) => (release = resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      if (writes === 2) order.push('option-write-completed');
      return currentStories;
    });
    issueRepository.createNewIssue.mockImplementation(async () => {
      order.push('issue-created');
      return 1;
    });
    const blocker = post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-a',
        newName: 'First',
        actionId: 'rename-block',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    await waitFor(() => release !== undefined);
    const moveAccepted = await post(
      port(),
      move('group-move', 'option-c', 'up'),
    );
    expect(moveAccepted.body.state).toBe('in_progress');
    const accepted = await post(
      port(),
      {
        pjcode: 'demo',
        storyName: 'Added story',
        color: 'RED',
        actionId: 'group-add',
        acceptsInProgress: true,
      },
      '/api/addstory',
    );
    expect(accepted.body.state).toBe('in_progress');
    release?.();
    await blocker;
    const result = await waitForResult(port(), 'group-add');
    expect(result.body.state).toBe('completed');
    expect(order).toEqual(['option-write-completed', 'issue-created']);
  });

  it('applies move, add, rename and delete as one pending write in arrival order', async () => {
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined)
        await blockWrite((resolve) => (release = resolve));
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
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined)
        await blockWrite((resolve) => (release = resolve));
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
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      if (release === undefined)
        await blockWrite((resolve) => (release = resolve));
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
    const blockWrite = createBlockWrite();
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
            await blockWrite((resolve) => (release = resolve));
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
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    let writes = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writes += 1;
      if (release === undefined)
        await blockWrite((resolve) => (release = resolve));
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
      { id: 'option-b', name: 'Story B', color: 'GRAY', description: '' },
      { id: 'option-a', name: 'Story A', color: 'BLUE', description: '' },
      {
        id: 'option-c',
        name: 'Story C',
        color: 'GREEN',
        description: 'Updated description',
      },
      { id: 'option-d', name: 'Story D', color: 'PINK', description: '' },
    ]);
  });

  it('does not close or clear a deleted story until its combined write succeeds', async () => {
    const blockWrite = createBlockWrite();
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
      if (writes === 1) await blockWrite((resolve) => (releaseFirst = resolve));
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

  it('groups four changes arriving behind a non-move write into one fresh write', async () => {
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      if (!release) await blockWrite((resolve) => (release = resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      return currentStories;
    });
    const blocker = post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-a',
        newName: 'First',
        actionId: 'block',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    await waitFor(() => release !== undefined);
    void post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-b',
        newName: 'Changed',
        actionId: 'rename',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    void post(port(), move('move', 'option-c', 'up'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    void post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-d',
        newColor: 'PINK',
        actionId: 'color',
        acceptsInProgress: true,
      },
      '/api/storycolor',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    void post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-b',
        description: 'After rename',
        actionId: 'description',
        acceptsInProgress: true,
      },
      '/api/storydescription',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    release?.();
    await blocker;
    await Promise.all(
      ['block', 'rename', 'move', 'color', 'description'].map((id) =>
        waitForResult(port(), id),
      ),
    );
    expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
    expect(repository.updateStoryList.mock.calls[1]?.[1]).toEqual([
      { id: 'option-a', name: 'First', color: 'BLUE', description: '' },
      { id: 'option-c', name: 'Story C', color: 'GREEN', description: '' },
      {
        id: 'option-b',
        name: 'Changed',
        color: 'GRAY',
        description: 'After rename',
      },
      { id: 'option-d', name: 'Story D', color: 'PINK', description: '' },
    ]);
  });

  it('groups a move and add behind a running rename', async () => {
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      if (!release) await blockWrite((resolve) => (release = resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      return currentStories;
    });
    const blocker = post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-a',
        newName: 'First',
        actionId: 'rename-block',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    await waitFor(() => release !== undefined);
    void post(port(), move('queued-move', 'option-c', 'up'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    void post(
      port(),
      {
        pjcode: 'demo',
        storyName: 'Added',
        color: 'RED',
        actionId: 'queued-add',
        acceptsInProgress: true,
      },
      '/api/addstory',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    release?.();
    await blocker;
    await Promise.all(
      ['rename-block', 'queued-move', 'queued-add'].map((id) =>
        waitForResult(port(), id),
      ),
    );
    expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
    const expected = options().map((story) =>
      story.id === 'option-a' ? { ...story, name: 'First' } : story,
    );
    const index = expected.findIndex((story) => story.id === 'option-c');
    const target = index - 1;
    [expected[index], expected[target]] = [expected[target], expected[index]];
    const withAdd = [
      expected[0],
      { id: null, name: 'Added', color: 'RED', description: '' },
      ...expected.slice(1),
    ];
    expect(repository.updateStoryList.mock.calls[1]?.[1]).toEqual(withAdd);
  });

  it('never overlaps mixed story writes', async () => {
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    let active = 0;
    let maximum = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      active++;
      maximum = Math.max(maximum, active);
      if (!release) await blockWrite((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      active--;
      return currentStories;
    });
    void post(port(), move('overlap-first', 'option-a', 'down'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    await waitFor(() => release !== undefined);
    void post(
      port(),
      {
        pjcode: 'demo',
        storyOptionId: 'option-c',
        newName: 'Changed',
        actionId: 'overlap-rename',
        acceptsInProgress: true,
      },
      '/api/renamestory',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    void post(port(), move('overlap-move', 'option-d', 'up'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    release?.();
    await Promise.all(
      ['overlap-first', 'overlap-rename', 'overlap-move'].map((id) =>
        waitForResult(port(), id),
      ),
    );
    expect(maximum).toBe(1);
  });

  it('reports a failed move and retains the server order', async () => {
    repository.updateStoryList.mockRejectedValue(new Error('write failed'));
    await post(port(), move('failed-move', 'option-a', 'down'));
    const result = await waitForResult(port(), 'failed-move');
    expect(result.body.state).toBe('failed');
    expect(currentStories.map((story) => story.id)).toEqual([
      'option-a',
      'option-b',
      'option-c',
      'option-d',
    ]);
  });

  it('applies five moves in arrival order', async () => {
    const blockWrite = createBlockWrite();
    let release: (() => void) | undefined;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      if (!release) await blockWrite((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    await post(port(), move('five-first', 'option-a', 'down'));
    await waitFor(() => release !== undefined);
    const moves: Array<[string, string, 'up' | 'down']> = [
      ['five-1', 'option-c', 'up'],
      ['five-2', 'option-d', 'up'],
      ['five-3', 'option-a', 'down'],
      ['five-4', 'option-b', 'down'],
      ['five-5', 'option-d', 'up'],
    ];
    const expected = ['option-b', 'option-a', 'option-c', 'option-d'];
    for (const [id, story, direction] of moves) {
      await post(port(), move(id, story, direction));
      const index = expected.indexOf(story);
      const target = index + (direction === 'up' ? -1 : 1);
      if (target >= 0 && target < expected.length)
        [expected[index], expected[target]] = [
          expected[target],
          expected[index],
        ];
    }
    release?.();
    await Promise.all(
      ['five-first', ...moves.map(([id]) => id)].map((id) =>
        waitForResult(port(), id),
      ),
    );
    expect(currentStories.map((story) => story.id)).toEqual(expected);
  });
});
