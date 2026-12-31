import fs from 'node:fs';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mock, type MockProxy } from 'jest-mock-extended';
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

describe('story reorder HTTP contract', () => {
  let repository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;
  let currentStories: FieldOption[];
  let server: http.Server;
  let temporaryConsoleDataOutputDir: string | null;
  let temporaryProjectConfigDir: string | null;

  beforeEach(async () => {
    const currentTestName = expect.getState().currentTestName;
    temporaryConsoleDataOutputDir = null;
    temporaryProjectConfigDir = null;
    if (
      currentTestName?.endsWith(
        'fails waiting moves when their grouped list rebuild rejects',
      )
    ) {
      temporaryConsoleDataOutputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-story-move-data-'),
      );
      temporaryProjectConfigDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-story-move-config-'),
      );
      fs.writeFileSync(
        path.join(temporaryProjectConfigDir, 'demo.config.yaml'),
        'manager: synthetic-manager\n',
      );
    }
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
      consoleDataOutputDir: temporaryConsoleDataOutputDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      dashboardProjectConfigDirectory: temporaryProjectConfigDir,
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
    if (temporaryConsoleDataOutputDir !== null)
      fs.rmSync(temporaryConsoleDataOutputDir, {
        recursive: true,
        force: true,
      });
    if (temporaryProjectConfigDir !== null)
      fs.rmSync(temporaryProjectConfigDir, { recursive: true, force: true });
  });

  const port = (): number => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server address unavailable');
    return address.port;
  };

  it('accepts a single move and exposes its final result', async () => {
    const accepted = await post(
      port(),
      move('single-action', 'option-a', 'down'),
    );
    expect(accepted).toMatchObject({
      statusCode: 200,
      body: { state: 'in_progress', actionId: 'single-action' },
    });
    expect(await waitForResult(port(), 'single-action')).toMatchObject({
      statusCode: 200,
      body: { state: 'completed', result: { ok: true } },
    });
    expect(currentStories.map((story) => story.id)).toEqual([
      'option-b',
      'option-a',
      'option-c',
      'option-d',
    ]);
  });

  it('rejects the removed list request shape', async () => {
    const response = await post(port(), {
      pjcode: 'demo',
      moves: [
        {
          storyOptionId: 'option-a',
          direction: 'down',
          actionId: 'list-action',
        },
      ],
    });
    expect(response.statusCode).toBe(400);
    expect(repository.updateStoryList).not.toHaveBeenCalled();
  });

  it('coalesces accepted moves behind a running write in press order', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    try {
      const first = post(port(), move('group-first', 'option-a', 'down'));
      await waitFor(() => writeStarted === 1);
      await first;
      const accepted = await Promise.all([
        post(port(), move('group-second', 'option-b', 'down')),
        post(port(), move('group-third', 'option-d', 'up')),
      ]);
      expect(
        accepted.every((response) => response.body.state === 'in_progress'),
      ).toBe(true);
      release?.();
      await first;
      await Promise.all([
        waitForResult(port(), 'group-first'),
        waitForResult(port(), 'group-second'),
        waitForResult(port(), 'group-third'),
      ]);
      expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
      expect(currentStories.map((story) => story.id)).toEqual([
        'option-a',
        'option-b',
        'option-d',
        'option-c',
      ]);
    } finally {
      release?.();
    }
  });

  it('accepts an add while a reorder write is blocked', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      return currentStories;
    });
    try {
      const reorder = post(port(), move('blocked-reorder', 'option-a', 'down'));
      await waitFor(() => writeStarted === 1);
      const add = await post(
        port(),
        {
          pjcode: 'demo',
          storyName: 'Added story',
          color: 'RED',
          actionId: 'blocked-add',
          acceptsInProgress: true,
        },
        '/api/addstory',
      );
      expect(add.body).toMatchObject({
        state: 'in_progress',
        actionId: 'blocked-add',
      });
      release?.();
      await reorder;
      await Promise.all([
        waitForResult(port(), 'blocked-reorder'),
        waitForResult(port(), 'blocked-add'),
      ]);
    } finally {
      release?.();
    }
  });

  it('applies an add pressed before a move in press order', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    const writes: { id: string | null; name: string }[][] = [];
    const expectedWrites: { id: string | null; name: string }[][] = [];
    let expectedStories: (Omit<FieldOption, 'id'> & { id: string | null })[] =
      options();
    const recordExpectedWrite = (): void => {
      expectedWrites.push(
        expectedStories.map(({ id, name }) => ({
          id,
          name,
        })),
      );
    };
    expectedStories.splice(3, 0, {
      id: null,
      name: 'Added story',
      color: 'RED',
      description: '',
    });
    recordExpectedWrite();
    expectedStories = expectedStories.map((story, index) => ({
      ...story,
      id: story.id ?? `new-option-${index}`,
    }));
    expectedStories.sort(
      (left, right) =>
        [
          'RED',
          'YELLOW',
          'BLUE',
          'GREEN',
          'ORANGE',
          'PINK',
          'PURPLE',
          'GRAY',
        ].indexOf(left.color) -
        [
          'RED',
          'YELLOW',
          'BLUE',
          'GREEN',
          'ORANGE',
          'PINK',
          'PURPLE',
          'GRAY',
        ].indexOf(right.color),
    );
    recordExpectedWrite();
    const movedStory = expectedStories.splice(2, 1)[0];
    expectedStories.splice(3, 0, movedStory);
    recordExpectedWrite();
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      writes.push(
        stories.map(({ id, name }) => ({
          id,
          name,
        })),
      );
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = stories.map((story, index) => ({
        ...story,
        id: story.id ?? `new-option-${index}`,
      }));
      return currentStories;
    });
    try {
      const add = post(
        port(),
        {
          pjcode: 'demo',
          storyName: 'Added story',
          color: 'RED',
          actionId: 'ordered-add',
          acceptsInProgress: true,
        },
        '/api/addstory',
      );
      await waitFor(() => writeStarted === 1);
      expect((await add).body).toMatchObject({
        state: 'in_progress',
        actionId: 'ordered-add',
      });
      const sort = await post(
        port(),
        { pjcode: 'demo', actionId: 'ordered-sort', acceptsInProgress: true },
        '/api/sortstoriesbycolor',
      );
      expect(sort.body).toMatchObject({
        state: 'in_progress',
        actionId: 'ordered-sort',
      });
      const reorder = await post(
        port(),
        move('ordered-move', 'option-a', 'down'),
      );
      expect(reorder.body).toMatchObject({
        state: 'in_progress',
        actionId: 'ordered-move',
      });
      release?.();
      await Promise.all([
        waitForResult(port(), 'ordered-add'),
        waitForResult(port(), 'ordered-sort'),
        waitForResult(port(), 'ordered-move'),
      ]);
      expect(writes).toEqual(expectedWrites);
    } finally {
      release?.();
    }
  });

  it('fails waiting moves when their grouped write rejects and continues later moves', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      if (writeStarted === 1)
        await new Promise<void>((resolve) => (release = resolve));
      if (writeStarted === 2) throw new Error('GitHub write failed');
      currentStories = cloneStories(stories);
      return currentStories;
    });
    try {
      const first = post(port(), move('reject-first', 'option-a', 'down'));
      await waitFor(() => writeStarted === 1);
      await first;
      const grouped = await Promise.all([
        post(port(), move('reject-second', 'option-b', 'down')),
        post(port(), move('reject-third', 'option-d', 'up')),
      ]);
      expect(
        grouped.every((response) => response.body.state === 'in_progress'),
      ).toBe(true);
      release?.();
      await first;
      expect((await waitForResult(port(), 'reject-first')).body.state).toBe(
        'completed',
      );
      expect(
        (
          await Promise.all(
            ['reject-second', 'reject-third'].map((id) =>
              waitForResult(port(), id),
            ),
          )
        ).map((response) => response.body.state),
      ).toEqual(['failed', 'failed']);
      const later = await post(
        port(),
        move('reject-later', 'option-a', 'down'),
      );
      expect(later.body.state).toBe('in_progress');
      expect((await waitForResult(port(), 'reject-later')).body.state).toBe(
        'completed',
      );
      expect(repository.updateStoryList).toHaveBeenCalledTimes(3);
    } finally {
      release?.();
    }
  });

  it('fails waiting moves when their grouped list rebuild rejects', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    issueRepository.getAllIssues
      .mockResolvedValueOnce({
        issues: [],
        project: project(currentStories),
        cacheUsed: true,
      })
      .mockRejectedValueOnce(new Error('list rebuild failed'));
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-12-29T00:00:00.000Z',
    );
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      if (writeStarted === 1)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    try {
      const first = post(port(), move('rebuild-first', 'option-a', 'down'));
      await waitFor(() => writeStarted === 1);
      await first;
      const grouped = await Promise.all([
        post(port(), move('rebuild-second', 'option-b', 'down')),
        post(port(), move('rebuild-third', 'option-d', 'up')),
      ]);
      expect(
        grouped.every((response) => response.body.state === 'in_progress'),
      ).toBe(true);
      release?.();
      await first;
      expect((await waitForResult(port(), 'rebuild-first')).body.state).toBe(
        'completed',
      );
      expect(
        (
          await Promise.all(
            ['rebuild-second', 'rebuild-third'].map((id) =>
              waitForResult(port(), id),
            ),
          )
        ).map((response) => response.body.state),
      ).toEqual(['failed', 'failed']);
      expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
    } finally {
      release?.();
    }
  });

  it('keeps a rename between moves and does not overwrite the rename', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    try {
      const first = post(port(), move('rename-first', 'option-a', 'down'));
      await waitFor(() => writeStarted === 1);
      await first;
      const second = await post(
        port(),
        move('rename-second', 'option-b', 'down'),
      );
      expect(second.body.state).toBe('in_progress');
      const rename = await post(
        port(),
        {
          pjcode: 'demo',
          storyOptionId: 'option-c',
          newName: 'Renamed story',
          actionId: 'rename-action',
          acceptsInProgress: true,
        },
        '/api/renamestory',
      );
      expect(rename.body.state).toBe('in_progress');
      const third = post(port(), move('rename-third', 'option-d', 'up'));
      release?.();
      await Promise.all([first, third]);
      const results = await Promise.all(
        ['rename-first', 'rename-second', 'rename-third', 'rename-action'].map(
          (id) => waitForResult(port(), id),
        ),
      );
      expect(results[3].body.state).toBe('completed');
      expect(
        currentStories.find((story) => story.id === 'option-c')?.name,
      ).toBe('Renamed story');
    } finally {
      release?.();
    }
  });

  it('applies valid grouped moves while reporting one invalid move only', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    try {
      const first = post(port(), move('failure-first', 'option-a', 'down'));
      await waitFor(() => writeStarted === 1);
      await first;
      await Promise.all([
        post(port(), move('failure-valid', 'option-b', 'down')),
        post(port(), move('failure-invalid', 'missing-option', 'down')),
        post(port(), move('failure-valid-later', 'option-d', 'up')),
      ]);
      release?.();
      await first;
      const results = await Promise.all(
        [
          'failure-first',
          'failure-valid',
          'failure-invalid',
          'failure-valid-later',
        ].map((id) => waitForResult(port(), id)),
      );
      expect(results[0].body.state).toBe('completed');
      expect(results[1].body.state).toBe('completed');
      expect(results[2].body.state).toBe('failed');
      expect(results[3].body.state).toBe('completed');
      expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
    } finally {
      release?.();
    }
  });

  it('reads the project again for a later group after an external change', async () => {
    let release: (() => void) | undefined;
    let writeStarted = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      writeStarted += 1;
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    try {
      const first = post(port(), move('fresh-first', 'option-a', 'down'));
      await waitFor(() => writeStarted === 1);
      await first;
      release?.();
      await first;
      await waitForResult(port(), 'fresh-first');
      currentStories = [
        currentStories[0],
        currentStories[2],
        currentStories[1],
        currentStories[3],
      ];
      const second = await post(
        port(),
        move('fresh-second', 'option-b', 'down'),
      );
      expect(second.body.state).toBe('in_progress');
      await waitForResult(port(), 'fresh-second');
      expect(currentStories.map((story) => story.id)).toEqual([
        'option-c',
        'option-b',
        'option-a',
        'option-d',
      ]);
    } finally {
      release?.();
    }
  });

  it('serializes two tabs without overlapping writes', async () => {
    let activeWrites = 0;
    let maximumActiveWrites = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      await new Promise((resolve) => setImmediate(resolve));
      currentStories = cloneStories(stories);
      activeWrites -= 1;
      return currentStories;
    });
    await Promise.all([
      post(port(), move('tab-one', 'option-a', 'down')),
      post(port(), move('tab-two', 'option-d', 'up')),
    ]);
    await Promise.all(
      ['tab-one', 'tab-two'].map((id) => waitForResult(port(), id)),
    );
    expect(maximumActiveWrites).toBe(1);
    expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
  });

  it('applies an actionId at most once when the request is resent', async () => {
    let release: (() => void) | undefined;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      currentStories = cloneStories(stories);
      return currentStories;
    });
    const first = await post(port(), move('resend-action', 'option-a', 'down'));
    await waitFor(() => repository.updateStoryList.mock.calls.length === 1);
    const second = await post(
      port(),
      move('resend-action', 'option-a', 'down'),
    );
    expect(first.body.state).toBe('in_progress');
    expect(second.body.state).toBe('in_progress');
    release?.();
    await waitForResult(port(), 'resend-action');
    expect(repository.updateStoryList).toHaveBeenCalledTimes(1);
    expect(currentStories.map((story) => story.id)).toEqual([
      'option-b',
      'option-a',
      'option-c',
      'option-d',
    ]);
  });

  it('keeps the legacy single move request working without an actionId', async () => {
    const response = await post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-a',
      direction: 'down',
    });
    expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
  });
});
