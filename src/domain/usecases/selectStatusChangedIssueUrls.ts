import type { IssueStatusEntry } from './adapter-interfaces/StatusTransitionSyncStateRepository';
import type { IssueStatusSnapshot } from './issueStatusSnapshotOf';

export const selectStatusChangedIssueUrls = (input: {
  issues: IssueStatusSnapshot[];
  statusByIssueUrl: Record<string, IssueStatusEntry>;
}): string[] => {
  const storedByIssueUrl = new Map(Object.entries(input.statusByIssueUrl));
  return input.issues
    .filter((issue) => {
      const stored = storedByIssueUrl.get(issue.issueUrl);
      return (
        stored === undefined ||
        stored.status !== issue.status ||
        stored.statusEnteredAt !== issue.statusEnteredAt
      );
    })
    .map((issue) => issue.issueUrl);
};
