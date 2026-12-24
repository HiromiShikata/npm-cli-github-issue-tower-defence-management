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
  projectId?: string;
  itemId?: string;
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
    getIssueByUrl(
      issueUrl: string,
      options?: { bypassCache?: boolean },
    ): Promise<GraphqlProjectIssueSource | null>;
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
    const { issue } = await this.loadProjectIssue(issueUrl);
    return issue === null
      ? null
      : { status: issue.status, isClosed: issue.isClosed };
  }

  async updateIssueStatus(issueUrl: string, statusName: string): Promise<void> {
    const { project, issueRepository, issue } =
      await this.loadProjectIssue(issueUrl);
    const statusOption = project.status.statuses.find(
      (status) => status.name === statusName,
    );
    if (statusOption === undefined)
      throw new Error(`project has no ${statusName} status option`);
    if (issue === null)
      throw new Error(`issue is not in the project: ${issueUrl}`);
    await issueRepository.updateStatus(project, issue, statusOption.id);
  }

  private async loadProject() {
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
    return { project, issueRepository, projectId };
  }

  private async loadProjectIssue(issueUrl: string) {
    const loaded = await this.loadProject();
    const issue = await loaded.issueRepository.getIssueByUrl(issueUrl, {
      bypassCache: true,
    });
    return {
      ...loaded,
      issue:
        issue !== null && issue.projectId === loaded.projectId ? issue : null,
    };
  }
}
