import type { InboundNextActionRepository } from '../../domain/usecases/adapter-interfaces/InboundNextActionRepository';
import type { GraphqlProjectInboundIssueCycleSnapshot } from './GraphqlProjectInboundIssueCycleSnapshot';
import type {
  GraphqlProjectIssueSource,
  GraphqlProjectRepositories,
  GraphqlProjectSource,
} from './GraphqlProjectInboundIssueStatusRepository';
import { loadGraphqlProjectInboundIssues } from './GraphqlProjectInboundIssueCycleSnapshot';

export class GraphqlProjectInboundNextActionRepository implements InboundNextActionRepository {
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

  async clearNextActionIfSet(issueUrl: string): Promise<boolean> {
    const snapshot = this.dependencies.snapshot;
    const loaded =
      snapshot?.isActive() === true
        ? await snapshot.loadProjectIssues()
        : await this.loadProjectIssues();
    const { project, issueRepository, issues } = loaded;
    const issue =
      snapshot?.isActive() === true
        ? await snapshot.refreshIssue(issueUrl)
        : (issues.find((item) => item.url === issueUrl) ?? null);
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
    const reloadedIssue =
      snapshot?.isActive() === true
        ? await snapshot.refreshIssue(issueUrl)
        : ((await this.loadProjectIssues()).issues.find(
            (item) => item.url === issueUrl,
          ) ?? null);
    if (
      reloadedIssue !== null &&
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
    const snapshot = this.dependencies.snapshot;
    if (snapshot?.isActive() === true) {
      const waitingIssueUrls: string[] = [];
      for (const issueUrl of issueUrls) {
        const issue = await snapshot.refreshIssue(issueUrl);
        if (
          issue !== null &&
          ((issue.nextActionDate !== null &&
            issue.nextActionDate !== undefined) ||
            (issue.nextActionHour !== null &&
              issue.nextActionHour !== undefined))
        )
          waitingIssueUrls.push(issueUrl);
      }
      return waitingIssueUrls;
    }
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

  private loadProjectIssues() {
    return loadGraphqlProjectInboundIssues(this.dependencies);
  }
}
