import { mock, type MockProxy } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import {
  handleSortStoriesByColor,
  handleStoryColor,
} from './consoleOperationApi';

const projectWithStory = (): Project =>
  mock<Project>({
    id: 'project-id',
    url: 'https://github.com/orgs/acme/projects/1',
    story: {
      name: 'Story',
      fieldId: 'story-field',
      databaseId: 1,
      stories: [
        { id: 'opt-blue', name: 'Blue', color: 'BLUE', description: '' },
        { id: 'opt-gray', name: 'Gray', color: 'GRAY', description: '' },
      ],
      workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
    },
  });

const contextFor = (
  project: Project,
  projectRepository: MockProxy<ProjectRepository>,
  issueRepository: MockProxy<IssueRepository>,
): ConsoleOperationContext => ({
  resolveIssueRepository: () => issueRepository,
  resolveProject: async () => ({ pjcode: 'acme', project }),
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

describe('story operations never write a story list that was not read fresh from GitHub', () => {
  it('handleSortStoriesByColor writes nothing when the GitHub read returns null', async () => {
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockResolvedValue(null);
    const issueRepository = mock<IssueRepository>();

    const response = await handleSortStoriesByColor(
      contextFor(projectWithStory(), projectRepository, issueRepository),
      { pjcode: 'acme' },
    );

    expect(response.statusCode).toBe(502);
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
  });

  it('handleStoryColor writes nothing when the GitHub read returns null', async () => {
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockResolvedValue(null);
    const issueRepository = mock<IssueRepository>();

    const response = await handleStoryColor(
      contextFor(projectWithStory(), projectRepository, issueRepository),
      {
        pjcode: 'acme',
        storyOptionId: 'opt-blue',
        newColor: 'GRAY',
        nameWithOwner: 'acme/portal',
      },
    );

    expect(response.statusCode).toBe(502);
    expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
  });
});
