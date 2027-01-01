import type { RecentComment } from '../../domain/usecases/RecentlyUpdatedAgentCommentWakeUseCase';
import {
  noReadTokens,
  ReadTokenSource,
  withGithubReadToken,
} from './BaseGitHubRepository';
import {
  computeRateLimitResetIso,
  GitHubAppReadRefusedError,
  GitHubRateLimitError,
  hasRateLimitSignals,
} from './issue/githubRateLimitRetry';

const commentListingUrlOf = (repository: string): string =>
  `https://api.github.com/repos/${repository}/issues/comments?sort=updated&direction=desc&per_page=100`;

const issueUrlOfCommentUrl = (commentUrl: string): string =>
  commentUrl.split('#')[0];

const recentCommentsOf = (
  body: unknown,
  repository: string,
): RecentComment[] => {
  if (!Array.isArray(body))
    throw new Error(`listing comments of ${repository} returned no array`);
  return body.map((entry: unknown): RecentComment => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('html_url' in entry) ||
      typeof entry.html_url !== 'string' ||
      !('updated_at' in entry) ||
      typeof entry.updated_at !== 'string'
    )
      throw new Error(
        `listing comments of ${repository} returned an entry without html_url or updated_at`,
      );
    const updatedAt = new Date(entry.updated_at);
    if (!Number.isFinite(updatedAt.getTime()))
      throw new Error(
        `listing comments of ${repository} returned an invalid updated_at`,
      );
    return {
      issueUrl: issueUrlOfCommentUrl(entry.html_url),
      updatedAt,
    };
  });
};

export class GitHubRecentCommentListingRepository {
  private readonly etagByRepository = new Map<string, string>();

  constructor(
    private readonly token: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly readTokenSource: ReadTokenSource = noReadTokens,
  ) {}

  listRecentComments = async (
    repository: string,
  ): Promise<RecentComment[] | null> => {
    const previousEtag = this.etagByRepository.get(repository);
    return withGithubReadToken(
      'core',
      this.readTokenSource,
      this.token,
      async (token) => {
        const url = commentListingUrlOf(repository);
        const response = await this.fetchFn(url, {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            ...(previousEtag === undefined
              ? {}
              : { 'If-None-Match': previousEtag }),
          },
        });
        if (response.status === 304) return null;
        if (!response.ok) {
          const bodyText = await response
            .clone()
            .text()
            .catch(() => '');
          if (
            response.status === 429 ||
            hasRateLimitSignals(response.status, response.headers, bodyText)
          )
            throw new GitHubRateLimitError(
              `HTTP ${response.status} GitHub API primary rate limit exceeded`,
              computeRateLimitResetIso(response.headers),
            );
          if (token !== this.token && [401, 403, 404].includes(response.status))
            throw new GitHubAppReadRefusedError(response.status, url);
          throw new Error(
            `listing comments of ${repository} failed (HTTP ${response.status})`,
          );
        }
        const comments = recentCommentsOf(await response.json(), repository);
        const etag = response.headers.get('etag');
        if (etag !== null) this.etagByRepository.set(repository, etag);
        return comments;
      },
      'rate-limit-error',
    );
  };
}
