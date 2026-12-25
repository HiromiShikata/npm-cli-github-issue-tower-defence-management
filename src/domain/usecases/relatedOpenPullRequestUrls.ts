import type { Issue } from '../entities/Issue';
import { pullRequestReferencedIssueUrls } from './pullRequestReferencedIssueUrls';

export const buildRelatedOpenPullRequestUrlsByIssueUrl = (
  issues: Issue[],
): Map<string, string[]> => {
  const urlsByIssueUrl = new Map<string, string[]>();
  for (const issue of issues) {
    if (!issue.isPr || issue.isClosed) {
      continue;
    }
    for (const referencedIssueUrl of pullRequestReferencedIssueUrls(issue)) {
      const existing = urlsByIssueUrl.get(referencedIssueUrl);
      if (existing === undefined) {
        urlsByIssueUrl.set(referencedIssueUrl, [issue.url]);
        continue;
      }
      if (!existing.includes(issue.url)) {
        existing.push(issue.url);
      }
    }
  }
  return urlsByIssueUrl;
};
