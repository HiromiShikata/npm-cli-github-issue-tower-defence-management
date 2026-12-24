export interface InboundNextActionRepository {
  beginCycle?(): void;
  endCycle?(): void;
  clearNextActionIfSet(issueUrl: string): Promise<boolean>;
  findIssueUrlsWithNextActionSet?(issueUrls: string[]): Promise<string[]>;
}
