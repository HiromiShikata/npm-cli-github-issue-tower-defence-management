import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

type WarmIssue = Pick<Issue, 'url' | 'isPr' | 'isClosed' | 'body'>;

export type PreviousConsoleRelatedPullRequestRecord = {
  body: string;
  relatedOpenPullRequestUrls: string[];
};

export const warmConsoleRelatedOpenPullRequests = async (
  issues: readonly WarmIssue[],
  repository: IssueRepository,
  previousBuild: Record<string, PreviousConsoleRelatedPullRequestRecord> = {},
): Promise<Record<string, string[]>> => {
  const relatedOpenPullRequestUrlsByIssueUrl: Record<string, string[]> = {};
  const failures: string[] = [];

  for (const issue of issues) {
    if (issue.isPr || issue.isClosed) continue;

    const previous = previousBuild[issue.url];
    if (previous !== undefined && previous.body === issue.body) {
      relatedOpenPullRequestUrlsByIssueUrl[issue.url] = [
        ...previous.relatedOpenPullRequestUrls,
      ];
      continue;
    }

    try {
      const relatedPullRequests = await repository.findRelatedOpenPRs(
        issue.url,
      );
      relatedOpenPullRequestUrlsByIssueUrl[issue.url] = relatedPullRequests.map(
        (pullRequest) => pullRequest.url,
      );
    } catch {
      failures.push(issue.url);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `Failed to look up related open pull requests for tasks: ${failures.join(', ')}`,
    );
  }

  return relatedOpenPullRequestUrlsByIssueUrl;
};
