import type {
  InboundIssueStatusRepository,
  InboundIssueStatusSnapshot,
} from '../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';

export type GraphqlProjectStatusOption = { id: string; name: string };

export type GraphqlProjectSource = {
  status: { statuses: GraphqlProjectStatusOption[] };
  nextActionDate?: { fieldId: string } | null;
  nextActionHour?: { fieldId: string } | null;
};

export type GraphqlProjectIssueSource = {
  url: string;
  status: string | null;
  isClosed: boolean;
  nextActionDate?: Date | null;
  nextActionHour?: number | null;
};

export type GraphqlProjectRepositories = {
  projectRepository: {
    findProjectIdByUrl(projectUrl: string): Promise<string | null>;
    getProject(projectId: string): Promise<GraphqlProjectSource | null>;
  };
  issueRepository: {
    getAllIssues(
      projectId: string,
    ): Promise<{ issues: GraphqlProjectIssueSource[] }>;
    updateStatus(
      project: GraphqlProjectSource,
      issue: GraphqlProjectIssueSource,
      statusId: string,
    ): Promise<void>;
    clearProjectField?(
      project: GraphqlProjectSource,
      fieldId: string,
      issue: GraphqlProjectIssueSource,
    ): Promise<void>;
  };
};

export class GraphqlProjectInboundIssueStatusRepository implements InboundIssueStatusRepository {
  constructor(
    private readonly dependencies: {
      projectUrl: string;
      githubRepositories: () => GraphqlProjectRepositories;
    },
  ) {}

  async readIssueStatus(
    issueUrl: string,
  ): Promise<InboundIssueStatusSnapshot | null> {
    const { issues } = await this.loadProjectIssues();
    const issue = issues.find((item) => item.url === issueUrl);
    return issue === undefined
      ? null
      : { status: issue.status, isClosed: issue.isClosed };
  }

  async updateIssueStatus(issueUrl: string, statusName: string): Promise<void> {
    const { project, issueRepository, issues } = await this.loadProjectIssues();
    const statusOption = project.status.statuses.find(
      (status) => status.name === statusName,
    );
    if (statusOption === undefined)
      throw new Error(`project has no ${statusName} status option`);
    const issue = issues.find((item) => item.url === issueUrl);
    if (issue === undefined)
      throw new Error(`issue is not in the project: ${issueUrl}`);
    await issueRepository.updateStatus(project, issue, statusOption.id);
  }

  private async loadProjectIssues() {
    const { projectRepository, issueRepository } =
      this.dependencies.githubRepositories();
    const projectId = await projectRepository.findProjectIdByUrl(
      this.dependencies.projectUrl,
    );
    if (projectId === null)
      throw new Error(`project not found: ${this.dependencies.projectUrl}`);
    const project = await projectRepository.getProject(projectId);
    if (project === null)
      throw new Error(`project not found: ${this.dependencies.projectUrl}`);
    const { issues } = await issueRepository.getAllIssues(projectId);
    return { project, issueRepository, issues };
  }
}
