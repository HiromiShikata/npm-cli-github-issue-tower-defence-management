import type {
  GraphqlProjectIssueSource,
  GraphqlProjectRepositories,
  GraphqlProjectSource,
} from './GraphqlProjectInboundIssueStatusRepository';

export type LoadedProjectIssues = {
  project: GraphqlProjectSource;
  issueRepository: GraphqlProjectRepositories['issueRepository'];
  issues: GraphqlProjectIssueSource[];
};

export const loadGraphqlProjectInboundIssues = async (dependencies: {
  projectUrl: string;
  githubRepositories: () => GraphqlProjectRepositories;
}): Promise<LoadedProjectIssues> => {
  const { projectRepository, issueRepository } =
    dependencies.githubRepositories();
  const projectId = await projectRepository.findProjectIdByUrl(
    dependencies.projectUrl,
  );
  if (projectId === null)
    throw new Error(`project not found: ${dependencies.projectUrl}`);
  const project = await projectRepository.getProject(projectId);
  if (project === null)
    throw new Error(`project not found: ${dependencies.projectUrl}`);
  const { issues } = await issueRepository.getAllIssues(projectId);
  return { project, issueRepository, issues };
};

export class GraphqlProjectInboundIssueCycleSnapshot {
  private cycleCount = 0;
  private loadedProjectIssuesPromise: Promise<LoadedProjectIssues> | undefined;

  constructor(
    private readonly dependencies: {
      projectUrl: string;
      githubRepositories: () => GraphqlProjectRepositories;
    },
  ) {}

  beginCycle(): void {
    if (this.cycleCount === 0) this.loadedProjectIssuesPromise = undefined;
    this.cycleCount += 1;
  }

  endCycle(): void {
    if (this.cycleCount === 0) return;
    this.cycleCount -= 1;
    if (this.cycleCount === 0) this.loadedProjectIssuesPromise = undefined;
  }

  isActive(): boolean {
    return this.cycleCount > 0;
  }

  async loadProjectIssues(): Promise<LoadedProjectIssues> {
    if (!this.isActive()) return this.loadProjectIssuesFromSource();
    if (this.loadedProjectIssuesPromise === undefined) {
      const load = this.loadProjectIssuesFromSource();
      this.loadedProjectIssuesPromise = load.catch((error: unknown) => {
        this.loadedProjectIssuesPromise = undefined;
        throw error;
      });
    }
    return this.loadedProjectIssuesPromise;
  }

  async refreshIssue(
    issueUrl: string,
  ): Promise<GraphqlProjectIssueSource | null> {
    if (!this.isActive()) return null;
    const loaded =
      this.loadedProjectIssuesPromise === undefined
        ? null
        : await this.loadedProjectIssuesPromise;
    const issueRepository =
      loaded?.issueRepository ??
      this.dependencies.githubRepositories().issueRepository;
    if (issueRepository.getIssueByUrl === undefined)
      throw new Error('issue repository cannot read a single issue');
    const issue = await issueRepository.getIssueByUrl(issueUrl, {
      bypassCache: true,
    });
    if (loaded === null) return issue;
    const issueIndex = loaded.issues.findIndex((item) => item.url === issueUrl);
    if (issue === null) {
      if (issueIndex >= 0) loaded.issues.splice(issueIndex, 1);
    } else if (issueIndex >= 0) {
      loaded.issues[issueIndex] = issue;
    } else {
      loaded.issues.push(issue);
    }
    return issue;
  }

  private loadProjectIssuesFromSource(): Promise<LoadedProjectIssues> {
    return loadGraphqlProjectInboundIssues(this.dependencies);
  }
}
