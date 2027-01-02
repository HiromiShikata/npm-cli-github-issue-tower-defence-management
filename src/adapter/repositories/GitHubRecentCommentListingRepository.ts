import type { RecentComment } from '../../domain/usecases/RecentlyUpdatedAgentCommentWakeUseCase';

const commentListingUrlOf = (repository: string): string =>
  `https://api.github.com/repos/${repository}/issues/comments?sort=updated&direction=desc&per_page=100`;

const MAXIMUM_LISTING_PAGES = 50;

const nextPageUrlOf = (linkHeader: string | null): string | null => {
  if (linkHeader === null) return null;
  for (const part of linkHeader.split(',')) {
    const match = /^\s*<([^>]+)>(.*)$/.exec(part);
    if (match !== null && /;\s*rel="next"/.test(match[2])) return match[1];
  }
  return null;
};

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
    sinceMs: number,
  ): Promise<RecentComment[] | null> => {
    const previousEtag = this.etagByRepository.get(repository);
    const comments: RecentComment[] = [];
    let firstPageEtag: string | null = null;
    let url: string | null = commentListingUrlOf(repository);
    for (let page = 0; url !== null; page++) {
      if (page >= MAXIMUM_LISTING_PAGES)
        throw new Error(
          `listing comments of ${repository} has more than ${MAXIMUM_LISTING_PAGES} pages`,
        );
      const response: Response = await this.fetchFn(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(page === 0 && previousEtag !== undefined
            ? { 'If-None-Match': previousEtag }
            : {}),
        },
      });
      if (page === 0 && response.status === 304) return null;
      if (!response.ok)
        throw new Error(
          `listing comments of ${repository} failed (HTTP ${response.status})`,
        );
      const pageComments = recentCommentsOf(await response.json(), repository);
      comments.push(...pageComments);
      if (page === 0) firstPageEtag = response.headers.get('etag');
      const oldestUpdatedAtMs =
        pageComments.length > 0
          ? Math.min(
              ...pageComments.map((comment) => comment.updatedAt.getTime()),
            )
          : null;
      url =
        oldestUpdatedAtMs !== null && oldestUpdatedAtMs < sinceMs
          ? null
          : nextPageUrlOf(response.headers.get('link'));
    }
    if (firstPageEtag !== null)
      this.etagByRepository.set(repository, firstPageEtag);
    return comments;
  };
}
