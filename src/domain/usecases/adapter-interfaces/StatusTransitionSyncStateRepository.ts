export type StatusTransitionSyncState = {
  pendingIssueUrls: string[];
};

export interface StatusTransitionSyncStateRepository {
  read: () => Promise<StatusTransitionSyncState>;
  write: (state: StatusTransitionSyncState) => Promise<void>;
}
