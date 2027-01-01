import { mock, type MockProxy } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { handleStoryColor } from './consoleOperationApi';

const PROJECT_URL = 'https://github.com/orgs/acme/projects/1';

const projectWithStory = (): Project =>
  mock<Project>({
    id: 'project-id',
    url: PROJECT_URL,
    story: {
      name: 'Story',
      fieldId: 'story-field',
      databaseId: 1,
      stories: [
        { id: 'opt-blue', name: 'Blue', color: 'BLUE', description: '' },
      ],
      workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
    },
  });

const contextFor = (
  projectRepository: MockProxy<ProjectRepository>,
  startupIssueRepository: MockProxy<IssueRepository>,
  boardIssueRepository: MockProxy<IssueRepository>,
): ConsoleOperationContext => ({
  resolveIssueRepository: () => startupIssueRepository,
  resolveIssueRepositoryForProjectUrl: (projectUrl: string) => {
    expect(projectUrl).toBe(PROJECT_URL);
    return boardIssueRepository;
  },
  resolveProject: async () => ({
    pjcode: 'acme',
    project: projectWithStory(),
  }),
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: null,
  consoleDataOutputDir: null,
  issueAttachmentRepository: null,
  resolveProjectRepository: () => projectRepository,
  invalidateProject: null,
  updateProjectCacheEntry: null,
  patchItemIntoQueuedTab: null,
  resolveWorkflowProjectBinding: null,
  workflowRepositoryNameWithOwner: null,
});

describe('story colour write goes to the cache of the board that owns the story', () => {
  it('writes the colour through the issue repository of the project URL, not the start-up one', async () => {
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockResolvedValue(projectWithStory());
    const startupIssueRepository = mock<IssueRepository>();
    const boardIssueRepository = mock<IssueRepository>();
    boardIssueRepository.updateStoryOptionColor.mockResolvedValue(undefined);

    await handleStoryColor(
      contextFor(
        projectRepository,
        startupIssueRepository,
        boardIssueRepository,
      ),
      {
        pjcode: 'acme',
        storyOptionId: 'opt-blue',
        newColor: 'GRAY',
        nameWithOwner: 'acme/portal',
      },
    );

    expect(boardIssueRepository.updateStoryOptionColor).toHaveBeenCalledTimes(
      1,
    );
    expect(
      startupIssueRepository.updateStoryOptionColor,
    ).not.toHaveBeenCalled();
  });
});
