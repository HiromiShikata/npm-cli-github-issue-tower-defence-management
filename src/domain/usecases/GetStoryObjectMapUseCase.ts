import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import {
  buildStoryObjectMap,
  type StoryObjectMap,
} from '../entities/StoryObjectMap';
import type { IssueRepository } from './adapter-interfaces/IssueRepository';
import type { ProjectRepository } from './adapter-interfaces/ProjectRepository';

export class ProjectNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectNotFoundError';
  }
}

export class GetStoryObjectMapUseCase {
  constructor(
    readonly projectRepository: Pick<
      ProjectRepository,
      'findProjectIdByUrl' | 'getProject'
    >,
    readonly issueRepository: Pick<IssueRepository, 'getAllIssues'>,
  ) {}

  run = async (input: {
    projectUrl: string;
  }): Promise<{
    project: Project;
    issues: Issue[];
    cacheUsed: boolean;
    storyObjectMap: StoryObjectMap;
  }> => {
    const projectId = await this.projectRepository.findProjectIdByUrl(
      input.projectUrl,
    );
    if (!projectId) {
      throw new ProjectNotFoundError(
        `Project not found. projectUrl: ${input.projectUrl}`,
      );
    }
    const project = await this.projectRepository.getProject(projectId);
    if (!project) {
      throw new ProjectNotFoundError(
        `Project not found. projectId: ${projectId} projectUrl: ${input.projectUrl}`,
      );
    }
    const { issues, cacheUsed }: { issues: Issue[]; cacheUsed: boolean } =
      await this.issueRepository.getAllIssues(projectId);
    const storyObjectMap: StoryObjectMap = this.createStoryObjectMap({
      project,
      issues,
    });

    return { project, issues, cacheUsed, storyObjectMap };
  };

  createStoryObjectMap = (input: {
    project: Project;
    issues: Issue[];
  }): StoryObjectMap => {
    return buildStoryObjectMap({
      project: input.project,
      issues: input.issues,
    });
  };
}
