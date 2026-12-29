import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { handleReorderStory } from './consoleOperationApi';
import { currentOwnerSeen } from './consoleRateLimitWriteRouting';

const stories = [
  { id: 'story-a', name: 'Alpha', color: 'GRAY' as const, description: '' },
  { id: 'story-b', name: 'Beta', color: 'RED' as const, description: '' },
];

const projectWithStory = (): Project => ({
  ...mock<Project>(),
  id: 'project-id',
  url: 'https://github.com/users/acme/projects/3',
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories,
    workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
  },
});

// The write sees the owner-seen context the story handler sets around it, the
// same way the rate-limit queue wrapper reads it when it queues the write.
const writeSeenContextOf = (
  run: (
    context: ConsoleOperationContext,
    repository: ProjectRepository,
  ) => Promise<unknown>,
): Promise<unknown[]> => {
  const project = projectWithStory();
  const repository = mock<ProjectRepository>();
  repository.getProject.mockResolvedValue(project);
  const seen: unknown[] = [];
  repository.updateStoryList.mockImplementation(async () => {
    seen.push(currentOwnerSeen());
    return stories;
  });
  const context: ConsoleOperationContext = {
    ...mock<ConsoleOperationContext>(),
    resolveProject: async () => ({ pjcode: 'acme', project }),
    resolveProjectRepository: () => repository,
    resolveIssueRepository: () => mock<IssueRepository>(),
  };
  return run(context, repository).then(() => seen);
};

describe('a Story-list write names the Story it operated on in its owner-seen context', () => {
  it('reorder names the moved Story', async () => {
    const seen = await writeSeenContextOf((context) =>
      handleReorderStory(context, {
        pjcode: 'acme',
        storyOptionId: 'story-b',
        direction: 'up',
      }),
    );
    expect(seen).toEqual([
      expect.objectContaining({ storyRecordOptionId: 'story-b' }),
    ]);
  });
});
