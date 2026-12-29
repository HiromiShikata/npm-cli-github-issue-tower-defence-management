import fs from 'fs';
import os from 'os';
import path from 'path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { FieldOption } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import {
  createConsoleListsRebuilder,
  handleReorderStory,
  handleSortStoriesByColor,
  handleStoryAdd,
  handleStoryColor,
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

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('a story write answers without a full issue refetch', () => {
  let dataDir: string;
  let configDir: string;
  let projectRepository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-latency-data-'));
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-latency-config-'));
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
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  const contextWith = (stories: FieldOption[]): ConsoleOperationContext => ({
    resolveIssueRepository: () => issueRepository,
    resolveProject: async () => ({
      pjcode: 'acme',
      project: projectWithStories(stories),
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

  const expectNoFullRefetch = (): void => {
    expect(issueRepository.getAllIssues).not.toHaveBeenCalledWith(
      'project-id',
      { refresh: true },
    );
  };

  it('color change responds without refetching every issue', async () => {
    projectRepository.getProject.mockResolvedValue(
      projectWithStories(fourStories()),
    );

    const response = await handleStoryColor(contextWith(fourStories()), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      newColor: 'PINK',
      nameWithOwner: 'acme/portal',
    });

    expect(response.statusCode).toBe(200);
    expectNoFullRefetch();
  });

  it('move up or down responds without refetching every issue', async () => {
    projectRepository.getProject.mockResolvedValue(
      projectWithStories(fourStories()),
    );

    const response = await handleReorderStory(contextWith(fourStories()), {
      pjcode: 'acme',
      storyOptionId: 'opt-b',
      direction: 'up',
    });

    expect(response.statusCode).toBe(200);
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
    expectNoFullRefetch();
  });

  it('sort by colour responds without refetching every issue', async () => {
    projectRepository.getProject.mockResolvedValue(
      projectWithStories(fourStories()),
    );

    const response = await handleSortStoriesByColor(
      contextWith(fourStories()),
      { pjcode: 'acme' },
    );

    expect(response.statusCode).toBe(200);
    expectNoFullRefetch();
  });

  it('add responds without refetching every issue', async () => {
    projectRepository.getProject.mockResolvedValue(
      projectWithStories(fourStories()),
    );
    projectRepository.updateStoryList.mockResolvedValue(fourStories());

    const response = await handleStoryAdd(contextWith(fourStories()), {
      pjcode: 'acme',
      storyName: 'Epsilon',
    });

    expect(response.statusCode).toBe(200);
    expectNoFullRefetch();
  });

  it('description change responds without refetching every issue', async () => {
    projectRepository.getProject.mockResolvedValue(
      projectWithStories(fourStories()),
    );

    const response = await handleStoryUpdateDescription(
      contextWith(fourStories()),
      { pjcode: 'acme', storyOptionId: 'opt-a', description: 'new text' },
    );

    expect(response.statusCode).toBe(200);
    expectNoFullRefetch();
  });

  it('two move operations that arrive together both survive', async () => {
    let storedStories = fourStories();
    projectRepository.getProject.mockImplementation(async () => {
      const snapshot = projectWithStories(storedStories);
      await delay(5);
      return snapshot;
    });
    projectRepository.updateStoryList.mockImplementation(
      async (_project, nextStories) => {
        await delay(5);
        storedStories = nextStories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
        return storedStories;
      },
    );
    const context = contextWith(fourStories());

    const [first, second] = await Promise.all([
      handleReorderStory(context, {
        pjcode: 'acme',
        storyOptionId: 'opt-a',
        direction: 'down',
      }),
      handleReorderStory(context, {
        pjcode: 'acme',
        storyOptionId: 'opt-c',
        direction: 'down',
      }),
    ]);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(storedStories.map((story) => story.id)).toEqual([
      'opt-b',
      'opt-a',
      'opt-d',
      'opt-c',
    ]);
  });
});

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

  it('combines moves arriving while the first story write is running', async () => {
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
    releaseWrite?.();
    await Promise.all([first, second]);

    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(2);
  });

  it('allows a later resend after a combined write fails', async () => {
    projectRepository.updateStoryList
      .mockRejectedValueOnce(new Error('write failed'))
      .mockResolvedValueOnce(fourStories());
    const response = await handleReorderStory(context(), {
      pjcode: 'acme',
      moves: [
        { actionId: 'move-one', storyOptionId: 'opt-a', direction: 'down' },
        { actionId: 'move-two', storyOptionId: 'opt-c', direction: 'up' },
      ],
    });

    expect(response.statusCode).toBe(502);
    const resend = await handleReorderStory(context(), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      direction: 'down',
      actionId: 'move-one',
    });
    expect(resend.statusCode).toBe(200);
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(2);
  });
});
