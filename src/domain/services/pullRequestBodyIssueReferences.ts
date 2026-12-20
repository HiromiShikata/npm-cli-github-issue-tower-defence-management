const REPOSITORY_NAME_PATTERN = String.raw`[A-Za-z0-9_.-]+`;

const PULL_REQUEST_URL_REGEX = new RegExp(
  String.raw`^https:\/\/github\.com\/(${REPOSITORY_NAME_PATTERN})\/(${REPOSITORY_NAME_PATTERN})\/pull\/\d+$`,
  'i',
);

const ISSUE_REFERENCE_REGEX = new RegExp(
  String.raw`https:\/\/github\.com\/(${REPOSITORY_NAME_PATTERN})\/(${REPOSITORY_NAME_PATTERN})\/issues\/(\d+)(?![\w])|(?<![A-Za-z0-9_./-])(${REPOSITORY_NAME_PATTERN})\/(${REPOSITORY_NAME_PATTERN})#(\d+)(?!\d)|(?<![A-Za-z0-9_/&#-])#(\d+)(?!\d)`,
  'g',
);

export const issueUrlOf = (
  owner: string,
  repo: string,
  issueNumber: string,
): string => `https://github.com/${owner}/${repo}/issues/${issueNumber}`;

/**
 * Lists every issue URL a pull request body mentions, as a full URL, as owner/repo#N, or as #N in the pull request's own repository.
 * It is a superset of the issues the pull request relates to: a mention is only a candidate until the related pull request lookup decides.
 */
export const issueUrlsMentionedByPullRequestBody = (
  pullRequestUrl: string,
  pullRequestBody: string | null,
): string[] => {
  if (pullRequestBody === null || pullRequestBody === '') return [];
  const repositoryMatch = PULL_REQUEST_URL_REGEX.exec(pullRequestUrl);
  const mentioned = new Set<string>();
  for (const match of pullRequestBody.matchAll(ISSUE_REFERENCE_REGEX)) {
    const [
      ,
      urlOwner,
      urlRepo,
      urlNumber,
      qualifiedOwner,
      qualifiedRepo,
      qualifiedNumber,
      shorthandNumber,
    ] = match;
    if (urlNumber !== undefined) {
      mentioned.add(issueUrlOf(urlOwner, urlRepo, urlNumber));
    } else if (qualifiedNumber !== undefined) {
      mentioned.add(issueUrlOf(qualifiedOwner, qualifiedRepo, qualifiedNumber));
    } else if (shorthandNumber !== undefined && repositoryMatch !== null) {
      mentioned.add(
        issueUrlOf(repositoryMatch[1], repositoryMatch[2], shorthandNumber),
      );
    }
  }
  return [...mentioned];
};
