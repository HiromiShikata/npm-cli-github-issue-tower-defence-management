export interface InboundStallIssueRepository {
  findOpenStallIssueUrl(repo: string, title: string): Promise<string | null>;
  createStallIssue(input: {
    taskRepository: string;
    title: string;
    body: string;
  }): Promise<string>;
}
