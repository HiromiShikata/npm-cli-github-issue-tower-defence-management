import * as http from 'node:http';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { startWebServer } from './webServer';

const options = (): FieldOption[] =>
  [
    ['option-a', 'Story A', 'BLUE'],
    ['option-b', 'Story B', 'GRAY'],
    ['option-c', 'Story C', 'GREEN'],
    ['option-d', 'Story D', 'RED'],
  ].map(([id, name, color]) => ({
    id,
    name,
    color: color as FieldOption['color'],
    description: '',
  }));

const project = (stories: FieldOption[]): Project => ({
  id: 'project-id',
  url: 'https://github.com/example-org/example-projects',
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
            body: JSON.parse(text) as Record<string, unknown>,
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
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await post(port, { actionId }, '/api/actionstatus');
    if (response.body.state !== 'in_progress') return response;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`action did not finish: ${actionId}`);
};

describe('story reorder HTTP contract', () => {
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
      const updatedStories = stories.map((story): FieldOption => {
        if (story.id === null) throw new Error('story option id is required');
        return { ...story, id: story.id };
      });
      currentStories = updatedStories;
      return updatedStories;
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

  it('accepts one move, reports in_progress, and exposes its final result', async () => {
    const accepted = await post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-a',
      direction: 'down',
      actionId: 'action-one',
      acceptsInProgress: true,
    });
    expect(accepted).toMatchObject({
      statusCode: 200,
      body: { state: 'in_progress', actionId: 'action-one' },
    });
    const result = await waitForResult(port(), 'action-one');
    expect(result).toMatchObject({ statusCode: 200, body: { ok: true } });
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
          actionId: 'action-list',
        },
      ],
    });
    expect(response.statusCode).toBe(400);
    expect(repository.updateStoryList).not.toHaveBeenCalled();
  });

  it('coalesces moves accepted while the first GitHub write is running', async () => {
    let release: (() => void) | undefined;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      if (release === undefined)
        await new Promise<void>((resolve) => (release = resolve));
      const updatedStories = stories.map((story): FieldOption => {
        if (story.id === null) throw new Error('story option id is required');
        return { ...story, id: story.id };
      });
      currentStories = updatedStories;
      return updatedStories;
    });
    const first = post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-a',
      direction: 'down',
      actionId: 'action-first',
      acceptsInProgress: true,
    });
    await new Promise((resolve) => setImmediate(resolve));
    const second = post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-b',
      direction: 'down',
      actionId: 'action-second',
      acceptsInProgress: true,
    });
    release?.();
    await Promise.all([first, second]);
    await Promise.all([
      waitForResult(port(), 'action-first'),
      waitForResult(port(), 'action-second'),
    ]);
    expect(repository.updateStoryList).toHaveBeenCalledTimes(1);
    expect(currentStories.map((story) => story.id)).toEqual([
      'option-c',
      'option-a',
      'option-b',
      'option-d',
    ]);
  });

  it('keeps a rename between move groups and never uses a stale snapshot', async () => {
    const first = await post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-a',
      direction: 'down',
      actionId: 'action-move',
    });
    expect(first.statusCode).toBe(200);
    const rename = await post(
      port(),
      { pjcode: 'demo', storyOptionId: 'option-b', newName: 'Renamed story' },
      '/api/renamestory',
    );
    expect(rename.statusCode).toBe(200);
    const second = await post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-c',
      direction: 'down',
      actionId: 'action-later',
    });
    expect(second.statusCode).toBe(200);
    expect(currentStories.find((story) => story.id === 'option-b')?.name).toBe(
      'Renamed story',
    );
  });

  it('returns the old single-move request successfully without actionId', async () => {
    const response = await post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-a',
      direction: 'down',
    });
    expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
  });

  it('serializes two tabs and does not overlap writes', async () => {
    let activeWrites = 0;
    let maximumActiveWrites = 0;
    repository.updateStoryList.mockImplementation(async (_project, stories) => {
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      await new Promise((resolve) => setImmediate(resolve));
      const updatedStories = stories.map((story): FieldOption => {
        if (story.id === null) throw new Error('story option id is required');
        return { ...story, id: story.id };
      });
      currentStories = updatedStories;
      activeWrites -= 1;
      return updatedStories;
    });
    const first = post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-a',
      direction: 'down',
      actionId: 'tab-one',
    });
    const second = post(port(), {
      pjcode: 'demo',
      storyOptionId: 'option-d',
      direction: 'up',
      actionId: 'tab-two',
    });
    await Promise.all([first, second]);
    expect(maximumActiveWrites).toBe(1);
    expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
  });
});
