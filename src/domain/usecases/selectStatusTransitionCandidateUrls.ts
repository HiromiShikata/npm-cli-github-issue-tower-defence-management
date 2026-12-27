import type { IssueStatusEntry } from './adapter-interfaces/StatusTransitionSyncStateRepository';
import type { IssueStatusSnapshot } from './issueStatusSnapshotOf';

export const selectStatusTransitionCandidateUrls = (input: {
  issues: IssueStatusSnapshot[];
  statusByIssueUrl: Record<string, IssueStatusEntry>;
}): string[] => {
  const storedByIssueUrl = new Map(Object.entries(input.statusByIssueUrl));
  const issueUrls = new Set(input.issues.map((issue) => issue.issueUrl));
  const candidates = input.issues
    .filter((issue) => {
      const stored = storedByIssueUrl.get(issue.issueUrl);
      return (
        stored === undefined ||
        stored.status !== issue.status ||
        stored.statusEnteredAt !== issue.statusEnteredAt
      );
    })
    .map((issue) => issue.issueUrl);
  return [
    ...new Set([
      ...candidates,
      ...Object.keys(input.statusByIssueUrl).filter(
        (issueUrl) => !issueUrls.has(issueUrl),
      ),
    ]),
  ];
};
