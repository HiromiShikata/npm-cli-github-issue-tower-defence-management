import fs from 'fs';
import os from 'os';
import path from 'path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { StoryObjectMap } from '../../../domain/entities/StoryObjectMap';
import type { Project } from '../../../domain/entities/Project';
import type { Issue } from '../../../domain/entities/Issue';
import { formatConsoleGeneratedAt } from '../handlers/consoleListsWriter';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import {
  createConsoleListsRebuilder,
  handleStoryColor,
  handleStoryRename,
} from './consoleOperationApi';

// A plain object, not a jest-mock-extended proxy: the list writer reads real
// arrays such as project.status.statuses, which a proxy does not provide.
// arrays such as project.status.statuses, which a proxy does not provide.
const storyProject = (blueColor: 'BLUE' | 'GRAY'): Project => ({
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
    stories: [
      { id: 'opt-blue', name: 'Blue', color: blueColor, description: '' },
      { id: 'opt-gray', name: 'Gray', color: 'GRAY', description: '' },
    ],
    workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
  },
});

type StoriesListFile = { stories: { storyName: string; color: string }[] };

const isStoriesListFile = (value: unknown): value is StoriesListFile => {
  if (typeof value !== 'object' || value === null || !('stories' in value)) {
    return false;
  }
  const { stories } = value;
  if (!Array.isArray(stories)) {
    return false;
  }
  return stories.every(
    (story: unknown) =>
      typeof story === 'object' &&
      story !== null &&
      'storyName' in story &&
      typeof story.storyName === 'string' &&
      'color' in story &&
      typeof story.color === 'string',
  );
};

const consoleIssue = (overrides: Partial<Issue>): Issue => ({
  nameWithOwner: 'acme/portal',
  number: 1,
  title: 'Task',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: 'Blue',
  storyOptionId: 'opt-blue',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/acme/portal/issues/1',
  assignees: ['alice'],
  labels: [],
  org: 'acme',
  repo: 'portal',
  body: '',
  itemId: 'item-id',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  author: 'alice',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const storyColorRequest = {
  pjcode: 'acme',
  storyOptionId: 'opt-blue',
  newColor: 'GRAY',
  nameWithOwner: 'acme/portal',
};

describe('a story write rebuilds the console lists from a fresh GitHub read', () => {
  let dataDir: string;
  let configDir: string;
  let projectRepository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;
  let invalidateProject: jest.Mock;
  let updateProjectCacheEntry: jest.Mock;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lists-data-'));
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lists-config-'));
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'manager: alice\n',
    );
    projectRepository = mock<ProjectRepository>();
    issueRepository = mock<IssueRepository>();
    invalidateProject = jest.fn();
    updateProjectCacheEntry = jest.fn();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: storyProject('GRAY'),
      cacheUsed: false,
    });
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-11-30T00:00:00.000Z',
    );
    issueRepository.readCachedIssues.mockResolvedValue(null);
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  const contextWith = (
    overrides: Partial<ConsoleOperationContext>,
  ): ConsoleOperationContext => ({
    resolveIssueRepository: () => issueRepository,
    resolveProject: async () => ({
      pjcode: 'acme',
      project: storyProject('BLUE'),
    }),
    isPjcodeConfigured: () => true,
    isRepositoryConfigured: null,
    consoleDataOutputDir: dataDir,
    rebuildConsoleLists: createConsoleListsRebuilder({
      consoleDataOutputDir: dataDir,
      consoleProjectConfigDirectory: configDir,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry,
    }),
    issueAttachmentRepository: null,
    resolveProjectRepository: () => projectRepository,
    invalidateProject,
    updateProjectCacheEntry,
    patchItemIntoQueuedTab: null,
    resolveWorkflowProjectBinding: null,
    workflowRepositoryNameWithOwner: null,
    ...overrides,
  });

  it('rewrites the stories list file with the colour GitHub now holds', async () => {
    projectRepository.getProject
      .mockResolvedValueOnce(storyProject('BLUE'))
      .mockResolvedValue(storyProject('GRAY'));

    const response = await handleStoryColor(contextWith({}), storyColorRequest);

    expect(response.statusCode).toBe(200);
    expect(issueRepository.readCachedIssues).toHaveBeenCalledWith('project-id');
    expect(issueRepository.getAllIssues).toHaveBeenCalledWith('project-id', {
      refresh: true,
    });
    const written: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dataDir, 'acme', 'stories', 'list.json'),
        'utf8',
      ),
    );
    if (!isStoriesListFile(written)) {
      throw new Error('stories/list.json does not have the expected shape');
    }
    expect(
      written.stories.find((story) => story.storyName === 'Blue')?.color,
    ).toBe('GRAY');
    expect(invalidateProject).toHaveBeenCalledWith('acme');
    expect(updateProjectCacheEntry).toHaveBeenLastCalledWith(
      'acme',
      expect.objectContaining({ id: 'project-id' }),
    );
  });

  it('builds the queued tab from the scheduled read, not the in-process memo', async () => {
    projectRepository.getProject
      .mockResolvedValueOnce(storyProject('BLUE'))
      .mockResolvedValue(storyProject('GRAY'));
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        consoleIssue({
          itemId: 'item-stale',
          number: 1,
          status: 'Awaiting Workspace',
        }),
        consoleIssue({
          itemId: 'item-pending',
          number: 2,
          status: 'Awaiting Workspace',
        }),
      ],
      project: storyProject('GRAY'),
      cacheUsed: false,
    });
    issueRepository.readCachedIssues.mockResolvedValue({
      lastFetchedAt: '2026-12-01T03:23:00.000Z',
      issues: [
        consoleIssue({
          itemId: 'item-stale',
          number: 1,
          status: 'Preparation',
        }),
        consoleIssue({
          itemId: 'item-pending',
          number: 2,
          status: 'Awaiting Workspace',
          nextActionDate: new Date('2099-01-01T00:00:00.000Z'),
        }),
      ],
    });

    const response = await handleStoryColor(contextWith({}), storyColorRequest);

    expect(response.statusCode).toBe(200);
    const queued: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dataDir, 'acme', 'queued', 'list.json'),
        'utf8',
      ),
    );
    expect(queued).toEqual(
      expect.objectContaining({
        generatedAt: formatConsoleGeneratedAt(
          new Date('2026-12-01T03:23:00.000Z'),
        ),
        items: [
          expect.objectContaining({
            itemId: 'item-stale',
            status: 'Preparation',
          }),
        ],
      }),
    );
    expect(issueRepository.getAllIssues).not.toHaveBeenCalled();
  });

  it('returns 502 and says the GitHub write happened when the rebuild read fails', async () => {
    projectRepository.getProject
      .mockResolvedValueOnce(storyProject('BLUE'))
      .mockResolvedValue(storyProject('GRAY'));
    issueRepository.getAllIssues.mockRejectedValue(
      new Error('GitHub unreachable'),
    );

    const response = await handleStoryColor(contextWith({}), storyColorRequest);

    expect(issueRepository.updateStoryOptionColor).toHaveBeenCalledTimes(1);
    expect(response.statusCode).toBe(502);
    expect(JSON.stringify(response.body)).toContain('written to GitHub');
    expect(JSON.stringify(response.body)).toContain('GitHub unreachable');
  });

  it('returns 502 and names the manager key when the config file omits it', async () => {
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'urlOfStoryView: x\n',
    );
    projectRepository.getProject
      .mockResolvedValueOnce(storyProject('BLUE'))
      .mockResolvedValue(storyProject('GRAY'));

    const response = await handleStoryColor(contextWith({}), storyColorRequest);

    expect(response.statusCode).toBe(502);
    expect(JSON.stringify(response.body)).toContain('manager is not set');
  });

  it('rebuilds the lists again after the background cleanup of a rename has settled', async () => {
    projectRepository.getProject.mockResolvedValue(storyProject('GRAY'));
    // The background task waits for this promise, so the test can observe the
    // lists before and after the background cleanup settles.
    let releaseBackground: (value: StoryObjectMap) => void = () => undefined;
    issueRepository.getStoryObjectMap.mockReturnValue(
      new Promise<StoryObjectMap>((resolve) => {
        releaseBackground = resolve;
      }),
    );
    const rebuildConsoleLists = jest.fn().mockResolvedValue(undefined);

    const response = await handleStoryRename(
      contextWith({ rebuildConsoleLists }),
      { pjcode: 'acme', storyOptionId: 'opt-blue', newName: 'Renamed' },
    );
    expect(response.statusCode).toBe(200);
    expect(rebuildConsoleLists).toHaveBeenCalledTimes(1);

    releaseBackground(new Map());
    await response.backgroundTask;
    await new Promise((resolve) => setImmediate(resolve));
    expect(rebuildConsoleLists).toHaveBeenCalledTimes(2);
  });

  it('skips the list rebuild when the console serves no lists', async () => {
    projectRepository.getProject
      .mockResolvedValueOnce(storyProject('BLUE'))
      .mockResolvedValue(storyProject('GRAY'));

    const response = await handleStoryColor(
      contextWith({ consoleDataOutputDir: null, rebuildConsoleLists: null }),
      storyColorRequest,
    );

    expect(response.statusCode).toBe(200);
    expect(issueRepository.getAllIssues).not.toHaveBeenCalled();
  });

  it('does not let an older rebuild overwrite a newer rebuild', async () => {
    const firstProject = storyProject('BLUE');
    const secondProject = storyProject('GRAY');
    let releaseFirstProjectRead: () => void = () => undefined;
    projectRepository.getProject
      .mockImplementationOnce(
        () =>
          new Promise<Project>((resolve) => {
            releaseFirstProjectRead = () => resolve(firstProject);
          }),
      )
      .mockResolvedValueOnce(secondProject);
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: secondProject,
      cacheUsed: false,
    });

    const rebuildConsoleLists = createConsoleListsRebuilder({
      consoleDataOutputDir: dataDir,
      consoleProjectConfigDirectory: configDir,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry,
    });
    const firstRebuild = rebuildConsoleLists('acme', firstProject, {
      refreshIssues: true,
    });
    for (
      let attempt = 0;
      attempt < 10 && projectRepository.getProject.mock.calls.length === 0;
      attempt += 1
    ) {
      await Promise.resolve();
    }
    const secondRebuild = rebuildConsoleLists('acme', secondProject, {
      refreshIssues: true,
    });
    await secondRebuild;
    releaseFirstProjectRead?.();
    await firstRebuild;

    const written: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dataDir, 'acme', 'stories', 'list.json'),
        'utf8',
      ),
    );
    if (!isStoriesListFile(written)) {
      throw new Error('stories/list.json does not have the expected shape');
    }
    expect(
      written.stories.find((story) => story.storyName === 'Blue')?.color,
    ).toBe('GRAY');
    expect(updateProjectCacheEntry).toHaveBeenCalledTimes(1);
    expect(updateProjectCacheEntry).toHaveBeenCalledWith('acme', secondProject);
  });
});
