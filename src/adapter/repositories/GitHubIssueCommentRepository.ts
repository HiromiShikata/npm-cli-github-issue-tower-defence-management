import {
  captureRestCallSite,
  logGithubRestRateLimit,
  sanitizeRestPath,
} from './githubRestClient';
import { IssueCommentRepository } from '../../domain/usecases/adapter-interfaces/IssueCommentRepository';
import { Issue } from '../../domain/entities/Issue';
import { Comment } from '../../domain/entities/Comment';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import {
  checkSecondaryRateLimitBreaker,
  secondaryRateLimitStateFilePath,
  writeSecondaryRateLimitState,
} from './issue/githubSecondaryRateLimitBreaker';
import {
  computeBoundedBackoffMs,
  computeRateLimitResetIso,
  computeSecondaryRateLimitBackoffMs,
  GitHubRateLimitError,
  hasRateLimitSignals,
  isSecondaryRateLimit,
  isTransientServerErrorStatus,
  RATE_LIMIT_MAX_RETRIES,
  realSleep,
  Sleep,
} from './issue/githubRateLimitRetry';
import { isDeepStrictEqual } from 'node:util';

export const FETCH_COMMENTS_TRANSIENT_ERROR_MAX_RETRIES = 3;
export const FETCH_COMMENTS_TRANSIENT_ERROR_BASE_BACKOFF_MS = 1000;

export class GitHubCommentFetchHttpError extends Error {
  readonly name = 'GitHubCommentFetchHttpError';
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export class GitHubCommentCreateHttpError extends Error {
  readonly name = 'GitHubCommentCreateHttpError';
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

type RestCommentPayload = {
  id: number;
  user: { login: string } | null;
  body: string;
  created_at: string;
  updated_at: string;
};

type SerializedComment = {
  author: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  id?: string;
};

type PageCacheEntry = {
  etag: string;
  comments: SerializedComment[];
  hasNextPage: boolean;
};

type CommentPageCache = {
  pages: Record<string, PageCacheEntry>;
};

type CommentCacheRepository = Pick<
  LocalStorageCacheRepository,
  'getSingle' | 'setSingle' | 'withLock'
>;

const commentCacheWriteQueues = new WeakMap<
  CommentCacheRepository,
  Map<string, Promise<void>>
>();

function isRestCommentPayloadArray(
  value: unknown,
): value is RestCommentPayload[] {
  if (!Array.isArray(value)) return false;
  return true;
}

function isPageCacheEntry(value: unknown): value is PageCacheEntry {
  if (typeof value !== 'object' || value === null) return false;
  if (!('etag' in value) || typeof value.etag !== 'string') return false;
  if (!('comments' in value) || !Array.isArray(value.comments)) return false;
  if (!('hasNextPage' in value) || typeof value.hasNextPage !== 'boolean')
    return false;
  return value.comments.every(
    (c: unknown) =>
      typeof c === 'object' &&
      c !== null &&
      'author' in c &&
      typeof c.author === 'string' &&
      'content' in c &&
      typeof c.content === 'string' &&
      'createdAt' in c &&
      typeof c.createdAt === 'string' &&
      'updatedAt' in c &&
      typeof c.updatedAt === 'string' &&
      (!('id' in c) || typeof c.id === 'string'),
  );
}

function isCommentPageCache(value: unknown): value is CommentPageCache {
  if (typeof value !== 'object' || value === null) return false;
  if (
    !('pages' in value) ||
    typeof value.pages !== 'object' ||
    value.pages === null
  )
    return false;
  return Object.values(value.pages).every(isPageCacheEntry);
}

export class GitHubIssueCommentRepository implements IssueCommentRepository {
  constructor(
    private readonly token: string,
    private readonly commentCacheRepository: CommentCacheRepository | null = null,
    private readonly sleep: Sleep = realSleep,
  ) {}

  private parseIssueUrl(issue: Pick<Issue, 'url'>): {
    owner: string;
    repo: string;
    issueNumber: number;
    isPr: boolean;
  } {
    const urlMatch = issue.url.match(
      /github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/,
    );
    if (!urlMatch) {
      throw new Error(`Invalid GitHub issue URL: ${issue.url}`);
    }
    return {
      owner: urlMatch[1],
      repo: urlMatch[2],
      issueNumber: parseInt(urlMatch[4], 10),
      isPr: urlMatch[3] === 'pull',
    };
  }

  private commentCacheKey(
    owner: string,
    repo: string,
    issueNumber: number,
  ): string {
    return `comments/${owner}/${repo}/${issueNumber}`;
  }

  private async readCommentPageCache(
    owner: string,
    repo: string,
    issueNumber: number,
  ): Promise<CommentPageCache | null> {
    if (!this.commentCacheRepository) return null;
    const raw = await this.commentCacheRepository.getSingle(
      this.commentCacheKey(owner, repo, issueNumber),
    );
    return isCommentPageCache(raw) ? raw : null;
  }

  private async writeCommentPageCache(
    owner: string,
    repo: string,
    issueNumber: number,
    pages: Record<string, PageCacheEntry>,
  ): Promise<void> {
    if (!this.commentCacheRepository) return;
    await this.commentCacheRepository.setSingle(
      this.commentCacheKey(owner, repo, issueNumber),
      { pages },
    );
  }

  private async withCommentCacheLock(
    key: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    if (this.commentCacheRepository) {
      await this.commentCacheRepository.withLock(key, fn);
      return;
    }
    await fn();
  }

  private queueCommentCacheWrite(
    key: string,
    write: () => Promise<void>,
  ): Promise<void> {
    if (!this.commentCacheRepository) return write();
    let queue = commentCacheWriteQueues.get(this.commentCacheRepository);
    if (!queue) {
      queue = new Map();
      commentCacheWriteQueues.set(this.commentCacheRepository, queue);
    }
    const previous = queue.get(key);
    const run = (
      previous ? previous.catch(() => undefined) : Promise.resolve()
    ).then(write);
    queue.set(key, run);
    const removeQueueEntry = (): void => {
      if (queue?.get(key) === run) queue.delete(key);
    };
    void run.then(removeQueueEntry, removeQueueEntry);
    return run;
  }

  private async fetchCommentsPage(
    url: string,
    headers: Record<string, string>,
  ): Promise<Response> {
    let attempt = 0;
    for (;;) {
      const response = await fetch(url, { headers });
      if (response.ok || response.status === 304) return response;
      const isTransient = response.status === 404 || response.status >= 500;
      if (
        !isTransient ||
        attempt >= FETCH_COMMENTS_TRANSIENT_ERROR_MAX_RETRIES
      ) {
        return response;
      }
      await this.sleep(
        FETCH_COMMENTS_TRANSIENT_ERROR_BASE_BACKOFF_MS * Math.pow(2, attempt),
      );
      attempt++;
    }
  }

  async getCommentsFromIssue(issue: Pick<Issue, 'url'>): Promise<Comment[]> {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issue);

    const stateFilePath = secondaryRateLimitStateFilePath();
    const breaker = checkSecondaryRateLimitBreaker(Date.now(), stateFilePath);
    if (breaker.isBlocked && breaker.resetTimeMs !== null) {
      throw new GitHubRateLimitError(
        `GitHub secondary rate limit is active until ${new Date(breaker.resetTimeMs).toISOString()}`,
        new Date(breaker.resetTimeMs).toISOString(),
      );
    }

    const existingCache = await this.readCommentPageCache(
      owner,
      repo,
      issueNumber,
    );
    const cachedPages: Record<string, PageCacheEntry> = existingCache
      ? { ...existingCache.pages }
      : {};

    const PER_PAGE = 100;
    const comments: Comment[] = [];
    const newlyFetchedPages: Record<string, PageCacheEntry> = {};
    let page = 1;
    let hasNextPage = true;

    while (hasNextPage) {
      const pageKey = String(page);
      const url = `https://api.github.com/repos/${owner}/${repo}/issues/${issueNumber}/comments?per_page=${PER_PAGE}&page=${page}`;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
      };

      const cachedPage = cachedPages[pageKey];
      if (cachedPage) {
        headers['If-None-Match'] = cachedPage.etag;
      }

      const response = await this.fetchCommentsPage(url, headers);

      if (response.status === 304 && cachedPage) {
        for (const c of cachedPage.comments) {
          comments.push({
            author: c.author,
            content: c.content,
            createdAt: new Date(c.createdAt),
            updatedAt: new Date(c.updatedAt),
            id: c.id,
          });
        }
        hasNextPage =
          cachedPage.hasNextPage || cachedPage.comments.length >= PER_PAGE;
        page++;
        continue;
      }

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        const nowMs = Date.now();
        if (isSecondaryRateLimit(response.headers, bodyText)) {
          const backoffMs = computeSecondaryRateLimitBackoffMs(
            response.headers,
            nowMs,
          );
          writeSecondaryRateLimitState(nowMs + backoffMs, nowMs, stateFilePath);
          throw new GitHubRateLimitError(
            `HTTP ${response.status} GitHub API secondary rate limit exceeded`,
            new Date(nowMs + backoffMs).toISOString(),
          );
        }
        if (hasRateLimitSignals(response.status, response.headers, bodyText)) {
          throw new GitHubRateLimitError(
            `HTTP ${response.status} GitHub API primary rate limit exceeded`,
            computeRateLimitResetIso(response.headers),
          );
        }
        throw new GitHubCommentFetchHttpError(
          response.status,
          `Failed to fetch comments from GitHub REST API: ${response.status} ${response.statusText}`,
        );
      }

      const responseData: unknown = await response.json();
      if (!isRestCommentPayloadArray(responseData)) {
        throw new Error(
          'Unexpected response shape when fetching comments from GitHub REST API',
        );
      }

      const pageComments: Comment[] = responseData.map((payload) => ({
        author: payload.user?.login ?? '',
        content: payload.body,
        createdAt: new Date(payload.created_at),
        updatedAt: new Date(payload.updated_at),
        id: String(payload.id),
      }));

      for (const c of pageComments) {
        comments.push(c);
      }

      const linkHeader = response.headers.get('Link') ?? '';
      hasNextPage = linkHeader.includes('rel="next"');

      const etag = response.headers.get('ETag');
      if (etag) {
        newlyFetchedPages[pageKey] = {
          etag,
          comments: pageComments.map((c) => ({
            author: c.author,
            content: c.content,
            createdAt: c.createdAt.toISOString(),
            updatedAt: c.updatedAt.toISOString(),
            id: c.id,
          })),
          hasNextPage,
        };
      }

      page++;
    }

    if (Object.keys(newlyFetchedPages).length > 0) {
      await this.queueCommentCacheWrite(
        this.commentCacheKey(owner, repo, issueNumber),
        () =>
          this.withCommentCacheLock(
            this.commentCacheKey(owner, repo, issueNumber),
            async () => {
              const freshCache = await this.readCommentPageCache(
                owner,
                repo,
                issueNumber,
              );
              const freshPages = freshCache ? freshCache.pages : {};
              const merged = {
                ...freshPages,
                ...newlyFetchedPages,
              };
              if (
                isDeepStrictEqual(freshPages, merged) ||
                JSON.stringify(freshPages) === JSON.stringify(merged)
              )
                return;
              await this.writeCommentPageCache(
                owner,
                repo,
                issueNumber,
                merged,
              );
            },
          ),
      );
    }

    return comments;
  }

  async createComment(issue: Issue, commentContent: string): Promise<void> {
    const { owner, repo, issueNumber } = this.parseIssueUrl(issue);

    const caller = captureRestCallSite();
    const stateFilePath = secondaryRateLimitStateFilePath();
    const nowMsBeforePost = Date.now();
    const breaker = checkSecondaryRateLimitBreaker(
      nowMsBeforePost,
      stateFilePath,
    );
    if (breaker.isBlocked && breaker.resetTimeMs !== null) {
      throw new GitHubRateLimitError(
        `GitHub secondary rate limit is active until ${new Date(breaker.resetTimeMs).toISOString()}`,
        new Date(breaker.resetTimeMs).toISOString(),
      );
    }

    const commentUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${issueNumber}/comments`;
    const response = await fetch(commentUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ body: commentContent }),
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      const nowMs = Date.now();
      if (isSecondaryRateLimit(response.headers, bodyText)) {
        const backoffMs = computeSecondaryRateLimitBackoffMs(
          response.headers,
          nowMs,
        );
        writeSecondaryRateLimitState(nowMs + backoffMs, nowMs, stateFilePath);
        throw new GitHubRateLimitError(
          `HTTP ${response.status} GitHub API secondary rate limit exceeded`,
          new Date(nowMs + backoffMs).toISOString(),
        );
      }
      if (hasRateLimitSignals(response.status, response.headers, bodyText)) {
        throw new GitHubRateLimitError(
          `HTTP ${response.status} GitHub API primary rate limit exceeded`,
          computeRateLimitResetIso(response.headers),
        );
      }
      throw new GitHubCommentCreateHttpError(
        response.status,
        `Failed to create comment via GitHub REST API: ${response.status} ${response.statusText}`,
      );
    }
    logGithubRestRateLimit({
      headers: response.headers,
      method: 'POST',
      path: sanitizeRestPath(commentUrl),
      caller,
    });
  }

  async updateComment(
    issue: Issue,
    commentId: string,
    commentContent: string,
  ): Promise<void> {
    const { owner, repo } = this.parseIssueUrl(issue);

    const caller = captureRestCallSite();
    const stateFilePath = secondaryRateLimitStateFilePath();
    const nowMsBeforePost = Date.now();
    const breaker = checkSecondaryRateLimitBreaker(
      nowMsBeforePost,
      stateFilePath,
    );
    if (breaker.isBlocked && breaker.resetTimeMs !== null) {
      throw new GitHubRateLimitError(
        `GitHub secondary rate limit is active until ${new Date(breaker.resetTimeMs).toISOString()}`,
        new Date(breaker.resetTimeMs).toISOString(),
      );
    }

    const commentUrl = `https://api.github.com/repos/${owner}/${repo}/issues/comments/${commentId}`;
    const startMs = Date.now();
    let attempt = 0;
    for (;;) {
      const response = await fetch(commentUrl, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ body: commentContent }),
      });

      if (response.ok) {
        logGithubRestRateLimit({
          headers: response.headers,
          method: 'PATCH',
          path: sanitizeRestPath(commentUrl),
          caller,
        });
        return;
      }

      const bodyText = await response.text().catch(() => '');
      const nowMs = Date.now();
      if (isSecondaryRateLimit(response.headers, bodyText)) {
        const backoffMs = computeSecondaryRateLimitBackoffMs(
          response.headers,
          nowMs,
        );
        writeSecondaryRateLimitState(nowMs + backoffMs, nowMs, stateFilePath);
        throw new GitHubRateLimitError(
          `HTTP ${response.status} GitHub API secondary rate limit exceeded`,
          new Date(nowMs + backoffMs).toISOString(),
        );
      }

      if (hasRateLimitSignals(response.status, response.headers, bodyText)) {
        throw new GitHubRateLimitError(
          `HTTP ${response.status} GitHub API primary rate limit exceeded`,
          computeRateLimitResetIso(response.headers),
        );
      }

      if (
        isTransientServerErrorStatus(response.status) &&
        attempt < RATE_LIMIT_MAX_RETRIES
      ) {
        const elapsedMs = nowMs - startMs;
        const backoffMs = computeBoundedBackoffMs(
          response.headers,
          attempt,
          elapsedMs,
        );
        if (backoffMs > 0) {
          await this.sleep(backoffMs);
        }
        attempt++;
        continue;
      }

      throw new Error(
        `Failed to update comment via GitHub REST API: ${response.status} ${response.statusText}`,
      );
    }
  }
}
