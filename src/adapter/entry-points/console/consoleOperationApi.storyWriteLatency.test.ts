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
  handleStoryRename,
  handleDeleteStory,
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

const isStoriesList = (
  value: unknown,
): value is { stories: { storyName: string }[] } =>
  typeof value === 'object' &&
  value !== null &&
  'stories' in value &&
  Array.isArray(value.stories) &&
  value.stories.every(
    (story: unknown) =>
      typeof story === 'object' &&
      story !== null &&
      'storyName' in story &&
      typeof story.storyName === 'string',
  );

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

  const readStories = (): { storyName: string }[] => {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dataDir, 'acme', 'stories', 'list.json'),
        'utf8',
      ),
    );
    if (!isStoriesList(parsed))
      throw new Error('unexpected stories list shape');
    return parsed.stories;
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

  it('move response is followed by a list containing the accepted order', async () => {
    const stories = fourStories();
    const accepted = [stories[1], stories[0], stories[2], stories[3]];
    projectRepository.getProject.mockResolvedValue(projectWithStories(stories));
    projectRepository.updateStoryList.mockResolvedValue(accepted);

    const response = await handleReorderStory(contextWith(stories), {
      pjcode: 'acme',
      storyOptionId: 'opt-b',
      direction: 'up',
    });

    expect(response.statusCode).toBe(200);
    expect(readStories().map(({ storyName }) => storyName)).toEqual(
      accepted.map(({ name }) => name),
    );
  });

  it('does not restore the old order when an earlier list build finishes after a move', async () => {
    const stories = fourStories();
    const accepted = [stories[1], stories[0], stories[2], stories[3]];
    let releaseIssueRead!: () => void;
    let releaseIssueReadStarted!: () => void;
    let issueReadCount = 0;
    const issueReadStarted = new Promise<void>((resolve) => {
      releaseIssueReadStarted = resolve;
    });
    const issueReadReleased = new Promise<void>((resolve) => {
      releaseIssueRead = resolve;
    });
    issueRepository.getAllIssues.mockImplementation(async () => {
      issueReadCount += 1;
      if (issueReadCount === 1) {
        releaseIssueReadStarted();
        await issueReadReleased;
      }
      return {
        issues: [],
        project: projectWithStories(stories),
        cacheUsed: false,
      };
    });
    projectRepository.getProject
      .mockResolvedValueOnce(projectWithStories(stories))
      .mockResolvedValueOnce(projectWithStories(stories))
      .mockResolvedValue(projectWithStories(accepted));
    projectRepository.updateStoryList.mockResolvedValue(accepted);
    const rebuild = createConsoleListsRebuilder({
      consoleDataOutputDir: dataDir,
      consoleProjectConfigDirectory: configDir,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry: null,
    });

    const earlierBuild = rebuild('acme', projectWithStories(stories), {
      refreshIssues: true,
    });
    await issueReadStarted;

    const response = await handleReorderStory(contextWith(stories), {
      pjcode: 'acme',
      storyOptionId: 'opt-b',
      direction: 'up',
    });

    expect(response.statusCode).toBe(200);
    expect(readStories().map(({ storyName }) => storyName)).toEqual(
      accepted.map(({ name }) => name),
    );
    releaseIssueRead();
    await earlierBuild;
    expect(readStories().map(({ storyName }) => storyName)).toEqual(
      accepted.map(({ name }) => name),
    );
  });

  it('rename response is followed by a list containing the accepted name', async () => {
    const stories = fourStories();
    const accepted = [
      { ...stories[0], name: 'Alpha renamed' },
      ...stories.slice(1),
    ];
    projectRepository.getProject.mockResolvedValue(projectWithStories(stories));
    projectRepository.updateStoryList.mockResolvedValue(accepted);

    const response = await handleStoryRename(contextWith(stories), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      newName: 'Alpha renamed',
      nameWithOwner: 'acme/portal',
    });

    expect(response.statusCode).toBe(200);
    expect(readStories().map(({ storyName }) => storyName)).toEqual(
      accepted.map(({ name }) => name),
    );
  });

  it('delete response is followed by a list without the deleted story', async () => {
    const stories = fourStories();
    const accepted = stories.slice(1);
    issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
    projectRepository.getProject.mockResolvedValue(projectWithStories(stories));
    projectRepository.updateStoryList.mockResolvedValue(accepted);

    const response = await handleDeleteStory(contextWith(stories), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      nameWithOwner: 'acme/portal',
    });

    expect(response.statusCode).toBe(200);
    expect(readStories().map(({ storyName }) => storyName)).toEqual(
      accepted.map(({ name }) => name),
    );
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
