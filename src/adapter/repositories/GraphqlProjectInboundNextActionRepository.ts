import type { InboundNextActionRepository } from '../../domain/usecases/adapter-interfaces/InboundNextActionRepository';
import type {
  GraphqlProjectIssueSource,
  GraphqlProjectRepositories,
  GraphqlProjectSource,
} from './GraphqlProjectInboundIssueStatusRepository';

export class GraphqlProjectInboundNextActionRepository implements InboundNextActionRepository {
  constructor(
    private readonly dependencies: {
      projectUrl: string;
      githubRepositories: () => GraphqlProjectRepositories;
    },
  ) {}

  async clearNextActionIfSet(issueUrl: string): Promise<boolean> {
    const { project, issueRepository, issues } = await this.loadProjectIssues();
    const issue = issues.find((item) => item.url === issueUrl);
    if (issue === undefined) return false;
    const dateSet =
      issue.nextActionDate !== null && issue.nextActionDate !== undefined;
    const hourSet =
      issue.nextActionHour !== null && issue.nextActionHour !== undefined;
    if (!dateSet && !hourSet) return false;
    if (
      dateSet &&
      project.nextActionDate !== null &&
      project.nextActionDate !== undefined
    )
      await this.clearProjectField(
        issueRepository,
        project,
        project.nextActionDate.fieldId,
        issue,
      );
    if (
      hourSet &&
      project.nextActionHour !== null &&
      project.nextActionHour !== undefined
    )
      await this.clearProjectField(
        issueRepository,
        project,
        project.nextActionHour.fieldId,
        issue,
      );
    const reloaded = await this.loadProjectIssues();
    const reloadedIssue = reloaded.issues.find((item) => item.url === issueUrl);
    if (
      reloadedIssue !== undefined &&
      ((dateSet &&
        reloadedIssue.nextActionDate !== null &&
        reloadedIssue.nextActionDate !== undefined) ||
        (hourSet &&
          reloadedIssue.nextActionHour !== null &&
          reloadedIssue.nextActionHour !== undefined))
    )
      throw new Error(`next action fields remain set for issue ${issueUrl}`);
    return true;
  }

  async findIssueUrlsWithNextActionSet(issueUrls: string[]): Promise<string[]> {
    if (issueUrls.length === 0) return [];
    const { issues } = await this.loadProjectIssues();
    const waitingIssueUrls = new Set(
      issues
        .filter(
          (issue) =>
            (issue.nextActionDate !== null &&
              issue.nextActionDate !== undefined) ||
            (issue.nextActionHour !== null &&
              issue.nextActionHour !== undefined),
        )
        .map((issue) => issue.url),
    );
    return issueUrls.filter((issueUrl) => waitingIssueUrls.has(issueUrl));
  }

  private async clearProjectField(
    issueRepository: GraphqlProjectRepositories['issueRepository'],
    project: GraphqlProjectSource,
    fieldId: string,
    issue: GraphqlProjectIssueSource,
  ): Promise<void> {
    if (issueRepository.clearProjectField === undefined)
      throw new Error('issue repository cannot clear project fields');
    await issueRepository.clearProjectField(project, fieldId, issue);
  }

  private async loadProjectIssues(): Promise<{
    project: GraphqlProjectSource;
    issueRepository: GraphqlProjectRepositories['issueRepository'];
    issues: GraphqlProjectIssueSource[];
  }> {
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
