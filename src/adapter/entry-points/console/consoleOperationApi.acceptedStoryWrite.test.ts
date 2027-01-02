import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import {
  handleStoryColor,
  handleReorderStory,
  handleStoryAdd,
  handleStoryRename,
  handleStoryUpdateDescription,
  handleDeleteStory,
} from './consoleOperationApi';
import { readConsoleTabListJson } from '../handlers/FileSystemConsoleTabsRepository';
import { writeConsoleLists } from '../handlers/consoleListsWriter';

const stories = (suffix = ''): FieldOption[] => [
  { id: 'a', name: `Alpha${suffix}`, color: 'BLUE', description: 'a' },
  { id: 'b', name: `Beta${suffix}`, color: 'GREEN', description: 'b' },
];

const projectWithStories = (storyOptions: FieldOption[]): Project => ({
  id: 'project-id',
  url: 'https://github.com/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  story: {
    name: 'Story',
    fieldId: 'story',
    databaseId: 1,
    stories: storyOptions,
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
});

describe('story writes update stored lists before replying', () => {
  let outputDirectory: string;
  let issueRepository: MockProxy<IssueRepository>;
  let projectRepository: MockProxy<ProjectRepository>;

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'accepted-write-'));
    issueRepository = mock<IssueRepository>();
    projectRepository = mock<ProjectRepository>();
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-01-01T00:00:00.000Z',
    );
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: projectWithStories(stories()),
      cacheUsed: true,
    });
    issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
    projectRepository.getProject.mockResolvedValue(
      projectWithStories(stories()),
    );
    projectRepository.updateStoryList.mockImplementation(
      async (_project, next) =>
        next.map((story) => ({ ...story, id: story.id ?? 'new' })),
    );
    writeConsoleLists({
      consoleDataOutputDir: outputDirectory,
      pjcode: 'acme',
      assigneeLogin: 'owner',
      project: projectWithStories(stories()),
      issues: [],
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
  });

  afterEach(() => fs.rmSync(outputDirectory, { recursive: true, force: true }));

  const context = (): ConsoleOperationContext => ({
    resolveIssueRepository: () => issueRepository,
    resolveProject: async () => ({
      pjcode: 'acme',
      project: projectWithStories(stories()),
    }),
    isPjcodeConfigured: () => true,
    isRepositoryConfigured: null,
    consoleDataOutputDir: outputDirectory,
    rebuildConsoleLists: jest.fn().mockResolvedValue(undefined),
    issueAttachmentRepository: null,
    resolveProjectRepository: () => projectRepository,
    invalidateProject: null,
    updateProjectCacheEntry: null,
    patchItemIntoQueuedTab: null,
    resolveWorkflowProjectBinding: null,
    workflowRepositoryNameWithOwner: null,
  });

  it.each([
    {
      name: 'move',
      run: () =>
        handleReorderStory(context(), {
          pjcode: 'acme',
          storyOptionId: 'b',
          direction: 'up',
        }),
      expected: stories().slice().reverse(),
    },
    {
      name: 'add',
      run: () =>
        handleStoryAdd(context(), { pjcode: 'acme', storyName: 'Gamma' }),
      expected: [
        ...stories(),
        { id: 'new', name: 'Gamma', color: 'RED', description: '' },
      ],
    },
    {
      name: 'rename',
      run: () =>
        handleStoryRename(context(), {
          pjcode: 'acme',
          storyOptionId: 'a',
          newName: 'Renamed',
          nameWithOwner: 'acme/repo',
        }),
      expected: [{ ...stories()[0], name: 'Renamed' }, stories()[1]],
    },
    {
      name: 'recolour',
      run: () =>
        handleStoryColor(context(), {
          pjcode: 'acme',
          storyOptionId: 'a',
          newColor: 'PINK',
          nameWithOwner: 'acme/repo',
        }),
      expected: [{ ...stories()[0], color: 'PINK' }, stories()[1]],
    },
    {
      name: 'describe',
      run: () =>
        handleStoryUpdateDescription(context(), {
          pjcode: 'acme',
          storyOptionId: 'a',
          description: 'new description',
        }),
      expected: [
        { ...stories()[0], description: 'new description' },
        stories()[1],
      ],
    },
    {
      name: 'delete',
      run: () =>
        handleDeleteStory(context(), { pjcode: 'acme', storyOptionId: 'a' }),
      expected: [stories()[1]],
    },
  ])(
    'stores the accepted state for $name before the response',
    async ({ run, expected }) => {
      const response = await run();
      expect(response.statusCode).toBe(200);
      const stored = readConsoleTabListJson(
        path.join(outputDirectory, 'acme', 'stories', 'list.json'),
      );
      expect(stored?.storyOptions).toEqual(expected);
      expect(stored?.storyOrder).toEqual(expected.map((story) => story.id));
      expect(stored?.storyColors).toEqual(
        Object.fromEntries(expected.map((story) => [story.name, story.color])),
      );
      expect(issueRepository.getAllIssues).not.toHaveBeenCalledWith(
        'project-id',
        { refresh: true },
      );
    },
  );

  it('returns 502 when the stored-list lock cannot be acquired', async () => {
    fs.writeFileSync(
      path.join(outputDirectory, 'acme', '.console-list-write.lock'),
      'held',
    );
    const response = await handleStoryColor(context(), {
      pjcode: 'acme',
      storyOptionId: 'a',
      newColor: 'PINK',
      nameWithOwner: 'acme/repo',
    });
    expect(response.statusCode).toBe(502);
    expect(response.body).toEqual(
      expect.objectContaining({
        error: expect.stringContaining('stored lists were not updated'),
      }),
    );
  });

  it('answers ok and logs when the stored stories list is missing', async () => {
    fs.unlinkSync(path.join(outputDirectory, 'acme', 'stories', 'list.json'));
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const response = await handleStoryColor(context(), {
        pjcode: 'acme',
        storyOptionId: 'a',
        newColor: 'PINK',
        nameWithOwner: 'acme/repo',
      });
      expect(response.statusCode).toBe(200);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
