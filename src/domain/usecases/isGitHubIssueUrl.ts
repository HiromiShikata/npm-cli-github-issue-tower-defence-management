const GITHUB_ISSUE_URL_PATTERN =
  /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/;

export const isGitHubIssueUrl = (url: string): boolean =>
  GITHUB_ISSUE_URL_PATTERN.test(url);
