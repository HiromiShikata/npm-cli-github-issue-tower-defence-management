import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

type WarmIssue = Pick<Issue, 'url' | 'isPr' | 'isClosed' | 'body'>;

export type PreviousConsoleRelatedPullRequestRecord = {
  body: string;
  relatedOpenPullRequestUrls: string[];
};

export const newRelatedPullRequestUrlsToWarm = (
  relatedOpenPullRequestUrlsByIssueUrl: Readonly<
    Record<string, readonly string[] | undefined>
  >,
  previousBuild: Readonly<
    Record<string, PreviousConsoleRelatedPullRequestRecord | undefined>
  >,
): string[] => {
  const previousRelatedPullRequestUrls = new Set(
    Object.values(previousBuild).flatMap(
      (record) => record?.relatedOpenPullRequestUrls ?? [],
    ),
  );
  const relatedPullRequestUrlsToWarm = new Set<string>();

  for (const relatedPullRequestUrls of Object.values(
    relatedOpenPullRequestUrlsByIssueUrl,
  )) {
    if (relatedPullRequestUrls === undefined) continue;
    for (const relatedPullRequestUrl of relatedPullRequestUrls) {
      if (!previousRelatedPullRequestUrls.has(relatedPullRequestUrl)) {
        relatedPullRequestUrlsToWarm.add(relatedPullRequestUrl);
      }
    }
  }

  return [...relatedPullRequestUrlsToWarm];
};

export const warmConsoleRelatedOpenPullRequests = async (
  issues: readonly WarmIssue[],
  repository: IssueRepository,
  previousBuild: Record<string, PreviousConsoleRelatedPullRequestRecord> = {},
): Promise<Record<string, string[]>> => {
  const relatedOpenPullRequestUrlsByIssueUrl: Record<string, string[]> = {};
  const failures: { url: string; error: unknown }[] = [];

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
    } catch (error) {
      failures.push({ url: issue.url, error });
    }
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures.map(({ error }) => error),
      `Failed to look up related open pull requests for tasks: ${failures
        .map(({ url }) => url)
        .join(', ')}`,
    );
  }

  return relatedOpenPullRequestUrlsByIssueUrl;
};
