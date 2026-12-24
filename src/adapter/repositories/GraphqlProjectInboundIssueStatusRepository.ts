import type {
  InboundIssueStatusRepository,
  InboundIssueStatusSnapshot,
} from '../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import {
  GraphqlProjectInboundIssueCycleSnapshot,
  loadGraphqlProjectInboundIssues,
} from './GraphqlProjectInboundIssueCycleSnapshot';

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
    getIssueByUrl?(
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
      snapshot?: GraphqlProjectInboundIssueCycleSnapshot;
    },
  ) {}

  beginCycle(): void {
    this.dependencies.snapshot?.beginCycle();
  }

  endCycle(): void {
    this.dependencies.snapshot?.endCycle();
  }

  async readIssueStatus(
    issueUrl: string,
  ): Promise<InboundIssueStatusSnapshot | null> {
    const snapshot = this.dependencies.snapshot;
    const loaded =
      snapshot?.isActive() === true
        ? await snapshot.loadProjectIssues()
        : await this.loadProjectIssues();
    let issue = loaded.issues.find((item) => item.url === issueUrl);
    if (issue === undefined && snapshot?.isActive() === true)
      issue = (await snapshot.refreshIssue(issueUrl)) ?? undefined;
    return issue === undefined
      ? null
      : { status: issue.status, isClosed: issue.isClosed };
  }

  async updateIssueStatus(issueUrl: string, statusName: string): Promise<void> {
    const snapshot = this.dependencies.snapshot;
    const loaded =
      snapshot?.isActive() === true
        ? await snapshot.loadProjectIssues()
        : await this.loadProjectIssues();
    const { project, issueRepository, issues } = loaded;
    const statusOption = project.status.statuses.find(
      (status) => status.name === statusName,
    );
    if (statusOption === undefined)
      throw new Error(`project has no ${statusName} status option`);
    let issue = issues.find((item) => item.url === issueUrl);
    if (issue === undefined && snapshot?.isActive() === true)
      issue = (await snapshot.refreshIssue(issueUrl)) ?? undefined;
    if (issue === undefined)
      throw new Error(`issue is not in the project: ${issueUrl}`);
    await issueRepository.updateStatus(project, issue, statusOption.id);
    if (snapshot?.isActive() === true) await snapshot.refreshIssue(issueUrl);
  }

  private loadProjectIssues() {
    return loadGraphqlProjectInboundIssues(this.dependencies);
  }
}
