export interface InboundNextActionRepository {
  clearNextActionIfSet(issueUrl: string): Promise<boolean>;
  findIssueUrlsWithNextActionSet?(issueUrls: string[]): Promise<string[]>;
}
