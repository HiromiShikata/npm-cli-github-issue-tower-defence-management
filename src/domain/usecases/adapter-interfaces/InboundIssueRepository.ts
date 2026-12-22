export interface InboundIssueRepository {
  readOpenIssueTitle(issueUrl: string): Promise<string | null>;
}
