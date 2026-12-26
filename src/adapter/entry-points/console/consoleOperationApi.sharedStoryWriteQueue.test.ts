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
  handleStoryColor,
} from './consoleOperationApi';
import { runStoryWriteExclusively } from '../cli/storyWriteQueue';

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

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('console story writes shared with the V2 story write queue', () => {
  let dataDir: string;
  let configDir: string;
  let projectRepository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-queue-data-'));
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-queue-config-'));
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'manager: alice\n',
    );
    projectRepository = mock<ProjectRepository>();
    issueRepository = mock<IssueRepository>();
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

  it('does not start a V1 story write until a pending V2 queue task settles', async () => {
    const stories = optionsFixture([
      { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
    ]);
    let releaseV2Write: () => void = () => undefined;
    const v2WritePending = new Promise<void>((resolve) => {
      releaseV2Write = resolve;
    });
    const v2Write = runStoryWriteExclusively(async () => v2WritePending);
    issueRepository.getProjectItemById.mockResolvedValue(null);
    issueRepository.updateStoryOptionColor.mockResolvedValue(undefined);
    projectRepository.getProject.mockResolvedValue(projectWithStories(stories));

    const v1Write = handleStoryColor(contextWith(stories), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      newColor: 'PINK',
      nameWithOwner: 'acme/portal',
    });

    try {
      await delay(25);
      expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
    } finally {
      releaseV2Write();
      await v2Write;
      await Promise.race([v1Write, delay(1000)]);
    }

    expect(issueRepository.updateStoryOptionColor).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'project-id' }),
      'opt-a',
      'PINK',
    );
  });
});
