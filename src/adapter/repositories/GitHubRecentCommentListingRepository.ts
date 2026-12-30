import type { RecentComment } from '../../domain/usecases/RecentlyUpdatedAgentCommentWakeUseCase';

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
  ) {}

  listRecentComments = async (
    repository: string,
  ): Promise<RecentComment[] | null> => {
    const previousEtag = this.etagByRepository.get(repository);
    const response = await this.fetchFn(commentListingUrlOf(repository), {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(previousEtag === undefined
          ? {}
          : { 'If-None-Match': previousEtag }),
      },
    });
    if (response.status === 304) return null;
    if (!response.ok)
      throw new Error(
        `listing comments of ${repository} failed (HTTP ${response.status})`,
      );
    const comments = recentCommentsOf(await response.json(), repository);
    const etag = response.headers.get('etag');
    if (etag !== null) this.etagByRepository.set(repository, etag);
    return comments;
  };
}
