import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { RateLimitQueuedWrite } from './rateLimitWriteQueue';

export const isCreatedAtOrAfterAttempt = (
  createdAt: string,
  attemptedAt: string,
): boolean => {
  const createdAtMs = Date.parse(createdAt);
  const attemptedAtMs = Date.parse(attemptedAt);
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(attemptedAtMs)) {
    return false;
  }
  return Math.floor(attemptedAtMs / 1000) * 1000 <= createdAtMs;
};

const isQueuedWriteRecord = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const confirmAcceptedConsoleCreate = async (
  item: RateLimitQueuedWrite,
  resolveIssueRepository: (tokenKey: string) => IssueRepository,
): Promise<boolean> => {
  if (item.attemptedAt === undefined) return false;
  const attemptedAt = item.attemptedAt;
  const attemptedAtMs = Date.parse(attemptedAt);
  if (!Number.isFinite(attemptedAtMs)) {
    throw new Error(`invalid attemptedAt for queued ${item.method}`);
  }
  const repository = resolveIssueRepository(item.tokenKey);
  if (item.method === 'createNewIssue') {
    const owner = item.args[0];
    const repo = item.args[1];
    const title = item.args[2];
    if (
      typeof owner !== 'string' ||
      typeof repo !== 'string' ||
      typeof title !== 'string'
    ) {
      throw new Error('queued createNewIssue has invalid arguments');
    }
    const matches = await repository.searchIssue({
      owner,
      repositoryName: repo,
      type: 'issue',
      state: 'all',
      title,
      createdFrom: new Date(attemptedAtMs).toISOString(),
    });
    for (const match of matches) {
      if (match.title !== title) continue;
      const issue = await repository.getIssueByUrl(match.url, {
        bypassCache: true,
      });
      if (
        issue !== null &&
        issue.title === title &&
        isCreatedAtOrAfterAttempt(issue.createdAt.toISOString(), attemptedAt)
      ) {
        return true;
      }
    }
    return false;
  }
  const issueUrl =
    item.method === 'createComment'
      ? isQueuedWriteRecord(item.args[0]) &&
        typeof item.args[0].url === 'string'
        ? item.args[0].url
        : null
      : typeof item.args[0] === 'string'
        ? item.args[0]
        : null;
  if (item.method === 'createPullRequestReviewComment') {
    const [pullRequestUrl, path, line, side, commentBody] = item.args;
    if (
      typeof pullRequestUrl !== 'string' ||
      typeof path !== 'string' ||
      typeof line !== 'number' ||
      typeof side !== 'string' ||
      typeof commentBody !== 'string'
    ) {
      throw new Error(`queued ${item.method} has invalid arguments`);
    }
    const comments =
      await repository.listPullRequestReviewComments(pullRequestUrl);
    return comments.some(
      (comment) =>
        comment.path === path &&
        comment.line === line &&
        comment.side === side &&
        comment.body === commentBody &&
        isCreatedAtOrAfterAttempt(comment.createdAt.toISOString(), attemptedAt),
    );
  }
  const commentBody = item.args[1];
  if (issueUrl === null || typeof commentBody !== 'string') {
    throw new Error(`queued ${item.method} has invalid arguments`);
  }
  const comments = await repository.getIssueOrPullRequestComments(issueUrl);
  return comments.some(
    (comment) =>
      comment.body === commentBody &&
      isCreatedAtOrAfterAttempt(comment.createdAt.toISOString(), attemptedAt),
  );
};
