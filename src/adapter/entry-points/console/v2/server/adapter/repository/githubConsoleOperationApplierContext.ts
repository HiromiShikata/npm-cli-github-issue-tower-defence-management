import type { Project } from '../../../../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { IssueAttachmentRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type { ConsoleOperationKindApplier } from '../../usecase/adapter-interface/consoleOperationApplier';
import type { ConsoleProjectItemLocator } from '../../usecase/adapter-interface/consoleProjectItemLocator';
import type { ConsoleOperationLedgerRepository } from '../../usecase/adapter-interface/consoleOperationLedgerRepository';

export type GitHubConsoleOperationApplierContext = {
  resolveProject: (projectCode: string) => Promise<Project | null>;
  resolveContentRepository: (url: string) => IssueRepository;
  resolveProjectRepository:
    | ((
        projectUrl: string,
      ) => Pick<ProjectRepository, 'updateStoryList' | 'getProject'>)
    | null;
  projectItemLocator: ConsoleProjectItemLocator;
  attachmentRepository?: IssueAttachmentRepository;
  operationLedgerRepository?: ConsoleOperationLedgerRepository;
  isRepositoryConfigured?: (owner: string, repository: string) => boolean;
  writeLogLine: (line: string) => void;
  logError: (error: unknown) => void;
  now: () => Date;
};

export type ConsoleOperationKindApplierFactory = (
  context: GitHubConsoleOperationApplierContext,
) => ConsoleOperationKindApplier;
