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
    const { project, issueRepository, projectId, issue } =
      await this.loadProjectIssue(issueUrl);
    if (issue === null) return false;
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
    const reloadedIssue = await issueRepository.getIssueByUrl(issueUrl, {
      bypassCache: true,
    });
    if (
      reloadedIssue !== null &&
      reloadedIssue.projectId === projectId &&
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
    const { issueRepository, projectId } = await this.loadProject();
    const issues = await Promise.all(
      issueUrls.map((issueUrl) =>
        issueRepository.getIssueByUrl(issueUrl, { bypassCache: true }),
      ),
    );
    return issueUrls.filter((issueUrl, index) => {
      const issue = issues[index];
      return (
        issue !== null &&
        issue.projectId === projectId &&
        ((issue.nextActionDate !== null &&
          issue.nextActionDate !== undefined) ||
          (issue.nextActionHour !== null && issue.nextActionHour !== undefined))
      );
    });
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

  private async loadProject(): Promise<{
    project: GraphqlProjectSource;
    issueRepository: GraphqlProjectRepositories['issueRepository'];
    projectId: string;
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
    return { project, issueRepository, projectId };
  }

  private async loadProjectIssue(issueUrl: string): Promise<{
    project: GraphqlProjectSource;
    issueRepository: GraphqlProjectRepositories['issueRepository'];
    projectId: string;
    issue: GraphqlProjectIssueSource | null;
  }> {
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
