export type IssueStatusEntry = {
  status: string | null;
  statusEnteredAt: string | null;
};

export type StatusTransitionSyncState = {
  pendingIssueUrls: string[];
  statusByIssueUrl: Record<string, IssueStatusEntry>;
  lastGraphqlRemainingCount?: number | null;
};

export interface StatusTransitionSyncStateRepository {
  read: () => Promise<StatusTransitionSyncState>;
  write: (state: StatusTransitionSyncState) => Promise<void>;
}
