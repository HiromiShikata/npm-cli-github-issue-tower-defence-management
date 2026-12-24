export type InboundIssueStatusSnapshot = {
  status: string | null;
  isClosed: boolean;
};

export interface InboundIssueStatusRepository {
  beginCycle?(): void;
  endCycle?(): void;
  readIssueStatus(issueUrl: string): Promise<InboundIssueStatusSnapshot | null>;
  updateIssueStatus(issueUrl: string, statusName: string): Promise<void>;
}
