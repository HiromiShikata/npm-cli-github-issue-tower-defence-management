import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { handleSortStoriesByColor } from './consoleOperationApi';

const projectWithStory = (
  stories: NonNullable<Project['story']>['stories'],
): Project => ({
  ...mock<Project>(),
  id: 'project-id',
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories,
    workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
  },
});

const contextFor = (
  project: Project | null,
  repository: ProjectRepository | null,
): ConsoleOperationContext => ({
  ...mock<ConsoleOperationContext>(),
  resolveProject: async () =>
    project === null ? null : { pjcode: 'acme', project },
  resolveProjectRepository: repository === null ? null : () => repository,
});

describe('handleSortStoriesByColor', () => {
  const staleStories = [
    {
      id: 'stale-gray',
      name: 'Stale gray',
      color: 'GRAY' as const,
      description: '',
    },
  ];
  const freshStories = [
    {
      id: 'fresh-gray',
      name: 'Fresh gray',
      color: 'GRAY' as const,
      description: 'g',
    },
    {
      id: 'fresh-red',
      name: 'Fresh red',
      color: 'RED' as const,
      description: 'r',
    },
  ];

  it.each([
    {
      name: 'missing pjcode',
      body: {},
      expected: { statusCode: 400, body: { error: 'pjcode is required' } },
    },
    {
      name: 'empty pjcode',
      body: { pjcode: '' },
      expected: { statusCode: 400, body: { error: 'pjcode is required' } },
    },
  ])('rejects $name', async ({ body, expected }) => {
    expect(
      await handleSortStoriesByColor(
        contextFor(projectWithStory(freshStories), null),
        body,
      ),
    ).toEqual(expected);
  });

  it('rejects an unconfigured repository', async () => {
    expect(
      await handleSortStoriesByColor(
        contextFor(projectWithStory(freshStories), null),
        { pjcode: 'acme' },
      ),
    ).toEqual({
      statusCode: 502,
      body: { error: 'project repository is not configured' },
    });
  });

  it('rejects an unknown project', async () => {
    expect(
      await handleSortStoriesByColor(
        contextFor(null, mock<ProjectRepository>()),
        { pjcode: 'acme' },
      ),
    ).toEqual({
      statusCode: 400,
      body: { error: 'no project configured for pjcode "acme"' },
    });
  });

  it('rejects a project without a story field', async () => {
    expect(
      await handleSortStoriesByColor(
        contextFor(
          { ...mock<Project>(), id: 'project-id', story: null },
          mock<ProjectRepository>(),
        ),
        { pjcode: 'acme' },
      ),
    ).toEqual({
      statusCode: 400,
      body: { error: 'project does not have a story field' },
    });
  });

  it('sorts the fresh list and invalidates the project', async () => {
    const repository = mock<ProjectRepository>();
    const freshProject = projectWithStory(freshStories);
    repository.getProject.mockResolvedValue(freshProject);
    repository.updateStoryList.mockResolvedValue(freshStories);
    const invalidateProject = jest.fn();
    const context = {
      ...contextFor(projectWithStory(staleStories), repository),
      invalidateProject,
    };
    expect(
      await handleSortStoriesByColor(context, { pjcode: 'acme' }),
    ).toEqual(
      expect.objectContaining({
        statusCode: 200,
        body: expect.objectContaining({ ok: true }),
      }),
    );
    expect(repository.updateStoryList).toHaveBeenCalledWith(freshProject, [
      freshStories[1],
      freshStories[0],
    ]);
    expect(invalidateProject).toHaveBeenCalledWith('acme');
  });

  it('does not write an already sorted fresh list', async () => {
    const repository = mock<ProjectRepository>();
    const project = projectWithStory([
      { id: 'red', name: 'Red', color: 'RED', description: '' },
    ]);
    repository.getProject.mockResolvedValue(project);
    expect(
      await handleSortStoriesByColor(contextFor(project, repository), {
        pjcode: 'acme',
      }),
    ).toEqual({ statusCode: 200, body: { ok: true } });
    expect(repository.updateStoryList).not.toHaveBeenCalled();
  });
});
