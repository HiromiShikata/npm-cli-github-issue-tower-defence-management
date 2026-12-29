import fs from 'fs';
import * as http from 'http';
import os from 'os';
import path from 'path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { FieldOption } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { startWebServer } from './webServer';
import {
  createConsoleListsRebuilder,
  handleReorderStory,
  handleStoryUpdateDescription,
} from './consoleOperationApi';

const optionsFixture = (
  options: { id: string; name: string; color: FieldOption['color'] }[],
): FieldOption[] => options.map((option) => ({ ...option, description: '' }));

const projectWithStories = (stories: FieldOption[]): Project => ({
  id: 'project-id',
  url: 'https://github.com/orgs/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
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
    workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
  },
});

const fourStories = (): FieldOption[] =>
  optionsFixture([
    { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
    { id: 'opt-b', name: 'Beta', color: 'GRAY' },
    { id: 'opt-c', name: 'Gamma', color: 'GREEN' },
    { id: 'opt-d', name: 'Delta', color: 'RED' },
  ]);

describe('story move batches', () => {
  let dataDir: string;
  let configDir: string;
  let projectRepository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-move-batch-data-'));
    configDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'story-move-batch-config-'),
    );
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'manager: alice\n',
    );
    projectRepository = mock<ProjectRepository>();
    issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: projectWithStories(fourStories()),
      cacheUsed: true,
    });
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-11-30T00:00:00.000Z',
    );
    issueRepository.readCachedIssues.mockResolvedValue({
      issues: [],
      lastFetchedAt: '2026-11-30T00:00:00.000Z',
    });
    projectRepository.getProject.mockResolvedValue(
      projectWithStories(fourStories()),
    );
    projectRepository.updateStoryList.mockResolvedValue(fourStories());
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  const context = (): ConsoleOperationContext => ({
    resolveIssueRepository: () => issueRepository,
    resolveProject: async () => ({
      pjcode: 'acme',
      project: projectWithStories(fourStories()),
    }),
    isPjcodeConfigured: () => true,
    isRepositoryConfigured: null,
    consoleDataOutputDir: dataDir,
    rebuildConsoleLists: createConsoleListsRebuilder({
      consoleDataOutputDir: dataDir,
      consoleProjectConfigDirectory: configDir,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry: null,
    }),
    issueAttachmentRepository: null,
    resolveProjectRepository: () => projectRepository,
    invalidateProject: null,
    updateProjectCacheEntry: null,
    patchItemIntoQueuedTab: null,
    resolveWorkflowProjectBinding: null,
    workflowRepositoryNameWithOwner: null,
  });

  it('applies list moves in request order with one update', async () => {
    const response = await handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        { actionId: 'move-one', storyOptionId: 'opt-a', direction: 'down' },
        { actionId: 'move-two', storyOptionId: 'opt-c', direction: 'up' },
      ],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      moveResults: [
        { actionId: 'move-one', ok: true },
        { actionId: 'move-two', ok: true },
      ],
    });
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
    expect(
      projectRepository.updateStoryList.mock.calls[0][1].map(
        (story) => story.id,
      ),
    ).toEqual(['opt-b', 'opt-c', 'opt-a', 'opt-d']);
  });

  it('applies three moves of the same story in request order', async () => {
    const response = await handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        { actionId: 'move-one', storyOptionId: 'opt-a', direction: 'down' },
        { actionId: 'move-two', storyOptionId: 'opt-a', direction: 'down' },
        {
          actionId: 'move-three',
          storyOptionId: 'opt-a',
          direction: 'down',
        },
      ],
    });

    expect(response.body).toMatchObject({
      moveResults: [
        { actionId: 'move-one', ok: true },
        { actionId: 'move-two', ok: true },
        { actionId: 'move-three', ok: true },
      ],
    });
    expect(
      projectRepository.updateStoryList.mock.calls[0][1].map(
        (story) => story.id,
      ),
    ).toEqual(['opt-b', 'opt-c', 'opt-d', 'opt-a']);
  });

  it('skips an already applied move before applying new moves', async () => {
    await handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
      actionId: 'move-one',
    });

    const response = await handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        { actionId: 'move-one', storyOptionId: 'opt-a', direction: 'down' },
        { actionId: 'move-two', storyOptionId: 'opt-a', direction: 'down' },
        {
          actionId: 'move-three',
          storyOptionId: 'opt-a',
          direction: 'down',
        },
      ],
    });

    expect(response.body).toMatchObject({
      moveResults: [
        { actionId: 'move-one', ok: true },
        { actionId: 'move-two', ok: true },
        { actionId: 'move-three', ok: true },
      ],
    });
    expect(
      projectRepository.updateStoryList.mock.calls[1][1].map(
        (story) => story.id,
      ),
    ).toEqual(['opt-b', 'opt-c', 'opt-d', 'opt-a']);
  });

  it('reports one refused move while applying the other moves', async () => {
    const response = await handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        { actionId: 'move-one', storyOptionId: 'opt-a', direction: 'down' },
        { actionId: 'move-two', storyOptionId: 'opt-a', direction: 'up' },
        { actionId: 'move-three', storyOptionId: 'opt-c', direction: 'down' },
      ],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      moveResults: [
        { actionId: 'move-one', ok: true },
        { actionId: 'move-two', ok: false },
        { actionId: 'move-three', ok: true },
      ],
    });
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
  });

  it.each([
    { body: { pjcode: 'acme', moves: [] }, name: 'empty moves' },
    {
      body: {
        pjcode: 'acme',
        moves: [{ storyOptionId: 'opt-a', direction: 'down' }],
      },
      name: 'missing action id',
    },
    {
      body: {
        pjcode: 'acme',
        moves: [
          { actionId: 'move-one', storyOptionId: 'opt-a', direction: 'left' },
        ],
      },
      name: 'bad direction',
    },
  ])('rejects malformed list: $name', async ({ body }) => {
    const response = await handleReorderStory(context(), body);

    expect(response.statusCode).toBe(400);
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
  });

  it('does not write when every list move is refused', async () => {
    const response = await handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        {
          actionId: 'move-one',
          storyOptionId: 'missing-one',
          direction: 'down',
        },
        { actionId: 'move-two', storyOptionId: 'missing-two', direction: 'up' },
      ],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      moveResults: [
        { actionId: 'move-one', ok: false },
        { actionId: 'move-two', ok: false },
      ],
    });
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
  });

  it('keeps a single move without an action id working', async () => {
    const response = await handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
    });

    expect(response.statusCode).toBe(200);
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
  });

  it('combines three queued moves into the second write', async () => {
    let releaseWrite: (() => void) | undefined;
    projectRepository.updateStoryList.mockImplementation(
      async (_project, stories): Promise<FieldOption[]> => {
        if (releaseWrite === undefined) {
          await new Promise<void>((resolve) => {
            releaseWrite = resolve;
          });
        }
        return stories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
      },
    );
    const first = handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
      actionId: 'move-one',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const queued = [
      handleReorderStory(context(), {
        pjcode: 'acme',
        storyOptionId: 'opt-c',
        direction: 'down',
        actionId: 'move-two',
      }),
      handleReorderStory(context(), {
        pjcode: 'acme',
        storyOptionId: 'opt-d',
        direction: 'up',
        actionId: 'move-three',
      }),
      handleReorderStory(context(), {
        pjcode: 'acme',
        storyOptionId: 'opt-b',
        direction: 'down',
        actionId: 'move-four',
      }),
    ];
    releaseWrite?.();
    const responses = await Promise.all([first, ...queued]);

    expect(responses.map((response) => response.statusCode)).toEqual([
      200, 200, 200, 200,
    ]);
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(2);
    expect(
      projectRepository.updateStoryList.mock.calls[1][1].map(
        (story) => story.id,
      ),
    ).toEqual(['opt-a', 'opt-b', 'opt-c', 'opt-d']);
  });

  it('closes a reorder group around another story write', async () => {
    let releaseWrite: (() => void) | undefined;
    projectRepository.updateStoryList.mockImplementation(
      async (_project, stories): Promise<FieldOption[]> => {
        if (releaseWrite === undefined) {
          await new Promise<void>((resolve) => {
            releaseWrite = resolve;
          });
        }
        return stories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
      },
    );
    const first = handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
      actionId: 'move-one',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const second = handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-c',
      direction: 'down',
      actionId: 'move-two',
    });
    const description = handleStoryUpdateDescription(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      description: 'updated',
    });
    const third = handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-d',
      direction: 'up',
      actionId: 'move-three',
    });
    releaseWrite?.();
    await Promise.all([first, second, description, third]);

    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(4);
    expect(
      projectRepository.updateStoryList.mock.calls.map((call) =>
        call[1].map((story) => story.description),
      ),
    ).toEqual([
      ['', '', '', ''],
      ['', '', '', ''],
      ['updated', '', '', ''],
      ['', '', '', ''],
    ]);
  });

  it('rejects a failed combined write and resends every move', async () => {
    projectRepository.updateStoryList
      .mockRejectedValueOnce(new Error('write failed'))
      .mockResolvedValue(fourStories());
    await expect(
      handleReorderStory(context(), {
        pjcode: 'acme',
        moves: [
          { actionId: 'move-one', storyOptionId: 'opt-a', direction: 'down' },
          { actionId: 'move-two', storyOptionId: 'opt-c', direction: 'up' },
        ],
      }),
    ).rejects.toThrow('write failed');
    const firstResend = await handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
      actionId: 'move-one',
    });
    const secondResend = await handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-c',
      direction: 'up',
      actionId: 'move-two',
    });
    expect(firstResend.statusCode).toBe(200);
    expect(secondResend.statusCode).toBe(200);
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(3);
  });

  it('does not apply an action id twice through the web server', async () => {
    const server = await startWebServer({
      accessToken: 'test-token',
      uiDistDir: path.join(dataDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme'
          ? { pjcode, project: projectWithStories(fourStories()) }
          : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProjectRepository: () => projectRepository,
      port: 0,
    });
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server is not listening');
    const post = (
      body: Record<string, unknown>,
    ): Promise<{ statusCode: number }> =>
      new Promise((resolve, reject) => {
        const payload = JSON.stringify(body);
        const request = http.request(
          {
            host: '127.0.0.1',
            port: address.port,
            path: '/api/reorderstory?k=test-token',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            },
          },
          (response) => {
            response.resume();
            response.on('end', () =>
              resolve({ statusCode: response.statusCode ?? 0 }),
            );
          },
        );
        request.on('error', reject);
        request.end(payload);
      });
    try {
      expect(
        (
          await post({
            pjcode: 'acme',
            storyOptionId: 'opt-a',
            direction: 'down',
            actionId: 'same-action',
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await post({
            pjcode: 'acme',
            storyOptionId: 'opt-a',
            direction: 'down',
            actionId: 'same-action',
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await post({
            pjcode: 'acme',
            moves: [
              {
                actionId: 'same-action',
                storyOptionId: 'opt-a',
                direction: 'down',
              },
            ],
          })
        ).statusCode,
      ).toBe(200);
      expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('does not apply a resend while the first write is running', async () => {
    let releaseWrite: (() => void) | undefined;
    projectRepository.updateStoryList.mockImplementationOnce(
      async (_project, stories) => {
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
        return stories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
      },
    );
    const first = handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
      actionId: 'same-action',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const resend = handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
      actionId: 'same-action',
    });
    releaseWrite?.();
    await Promise.all([first, resend]);
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
  });

  it('serializes batches from two tabs and applies every move once', async () => {
    let currentStories = fourStories();
    let activeWrites = 0;
    let maximumActiveWrites = 0;
    projectRepository.getProject.mockImplementation(async () =>
      projectWithStories(currentStories),
    );
    projectRepository.updateStoryList.mockImplementation(
      async (_project, stories) => {
        activeWrites += 1;
        maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
        await new Promise<void>((resolve) => setImmediate(resolve));
        currentStories = stories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
        activeWrites -= 1;
        return currentStories;
      },
    );

    const firstTab = handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        { actionId: 'tab-one-a', storyOptionId: 'opt-a', direction: 'down' },
        { actionId: 'tab-one-b', storyOptionId: 'opt-a', direction: 'down' },
      ],
    });
    const secondTab = handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        { actionId: 'tab-two-a', storyOptionId: 'opt-d', direction: 'up' },
        { actionId: 'tab-two-b', storyOptionId: 'opt-d', direction: 'up' },
      ],
    });
    const responses = await Promise.all([firstTab, secondTab]);

    expect(
      responses.flatMap((response) => {
        const body = response.body as { moveResults: unknown[] };
        return body.moveResults;
      }),
    ).toEqual([
      { actionId: 'tab-one-a', ok: true },
      { actionId: 'tab-one-b', ok: true },
      { actionId: 'tab-two-a', ok: true },
      { actionId: 'tab-two-b', ok: true },
    ]);
    expect(maximumActiveWrites).toBe(1);
    expect(currentStories.map((story) => story.id)).toEqual([
      'opt-b',
      'opt-d',
      'opt-c',
      'opt-a',
    ]);
  });
});
