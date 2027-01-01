import type { Project } from '../../../../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { IssueAttachmentRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type { ConsoleOperationKindApplier } from '../../usecase/adapter-interface/consoleOperationApplier';
import type { ConsoleProjectItemLocator } from '../../usecase/adapter-interface/consoleProjectItemLocator';
import type { ConsoleOperationLedgerRepository } from '../../usecase/adapter-interface/consoleOperationLedgerRepository';
import type { ConsoleV2StoryWriteSend } from './consoleV2StoryWriteQueue';

export type GitHubConsoleOperationApplierContext = {
  resolveProject: (projectCode: string) => Promise<Project | null>;
  repositoryNameWithOwner?: string;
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
  isProjectCodeConfigured?: (projectCode: string) => boolean;
  projectReadmeGateway?: ConsoleProjectOperationReadmeGateway;
  timerSettingsStore?: ConsoleProjectOperationTimerSettingsStore;
  runStoryWriteExclusively: ConsoleStoryWriteExclusively;
  onProjectStoriesChanged?: (
    projectCode: string,
    project: Project,
  ) => Promise<void>;
};

export type ConsoleStoryWriteExclusively = <T>(
  task: (sendStoryWrite: ConsoleV2StoryWriteSend) => Promise<T>,
) => Promise<T>;

export type ConsoleProjectOperationReadmeGateway = {
  fetchReadme: (project: Project) => Promise<string | null>;
  updateReadme: (project: Project, readme: string) => Promise<void>;
};

export type ConsoleProjectOperationTimerSettingsStore = {
  read: () =>
    | import('../../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase').ConsoleTimeTrackingSettings
    | null;
  write: (
    settings: import('../../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase').ConsoleTimeTrackingSettings,
  ) => void;
};

export type ConsoleOperationKindApplierFactory = (
  context: GitHubConsoleOperationApplierContext,
) => ConsoleOperationKindApplier;
