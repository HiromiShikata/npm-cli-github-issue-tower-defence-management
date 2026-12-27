import type { Issue } from '../entities/Issue';

export type IssueStatusSnapshot = {
  issueUrl: string;
  status: string | null;
  statusEnteredAt: string | null;
};

export const issueStatusSnapshotOf = (issue: Issue): IssueStatusSnapshot => ({
  issueUrl: issue.url,
  status: issue.status,
  statusEnteredAt: issue.statusEnteredAt
    ? issue.statusEnteredAt.toISOString()
    : null,
});
