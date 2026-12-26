import type { Project } from '../../../../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { ConsoleOperationKindApplier } from '../../usecase/adapter-interface/consoleOperationApplier';
import type { ConsoleProjectItemLocator } from '../../usecase/adapter-interface/consoleProjectItemLocator';

export type GitHubConsoleOperationApplierContext = {
  resolveProject: (projectCode: string) => Promise<Project | null>;
  repositoryNameWithOwner: string;
  resolveContentRepository: (url: string) => IssueRepository;
  resolveProjectRepository:
    | ((
        projectUrl: string,
      ) => Pick<ProjectRepository, 'updateStoryList' | 'getProject'>)
    | null;
  projectItemLocator: ConsoleProjectItemLocator;
};

export type ConsoleOperationKindApplierFactory = (
  context: GitHubConsoleOperationApplierContext,
) => ConsoleOperationKindApplier;
