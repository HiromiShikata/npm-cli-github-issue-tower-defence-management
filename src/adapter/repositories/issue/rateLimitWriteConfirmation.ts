import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { RateLimitQueuedWrite } from './rateLimitWriteQueue';

export type ConsoleCreateConfirmationRepository = Partial<
  Pick<
    IssueRepository,
    | 'searchIssue'
    | 'getIssueByUrl'
    | 'getIssueOrPullRequestComments'
    | 'listPullRequestReviewComments'
  >
>;

export type ConfirmedConsoleCreate = {
  accepted: true;
  result: unknown;
};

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

export const findAcceptedConsoleCreate = async (
  item: RateLimitQueuedWrite,
  resolveIssueRepository: (
    tokenKey: string,
  ) => ConsoleCreateConfirmationRepository,
): Promise<ConfirmedConsoleCreate | null> => {
  if (item.attemptedAt === undefined) return null;
  const attemptedAt = item.attemptedAt;
  const attemptedAtMs = Date.parse(attemptedAt);
  if (!Number.isFinite(attemptedAtMs)) {
    throw new Error(`invalid attemptedAt for queued ${item.method}`);
  }
  const repository = resolveIssueRepository(item.tokenKey);
  if (item.method === 'createNewIssue') {
    if (
      repository.searchIssue === undefined ||
      repository.getIssueByUrl === undefined
    ) {
      throw new Error('createNewIssue confirmation reads are unavailable');
    }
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
        return { accepted: true, result: issue.number };
      }
    }
    return null;
  }
  const issueUrl =
    item.method === 'createComment' && isQueuedWriteRecord(item.args[0])
      ? typeof item.args[0].url === 'string'
        ? item.args[0].url
        : null
      : typeof item.args[0] === 'string'
        ? item.args[0]
        : null;
  if (item.method === 'createPullRequestReviewComment') {
    if (repository.listPullRequestReviewComments === undefined) {
      throw new Error(
        'createPullRequestReviewComment confirmation reads are unavailable',
      );
    }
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
    const comment = comments.find(
      (candidate) =>
        candidate.path === path &&
        candidate.line === line &&
        candidate.side === side &&
        candidate.body === commentBody &&
        isCreatedAtOrAfterAttempt(
          candidate.createdAt.toISOString(),
          attemptedAt,
        ),
    );
    return comment === undefined ? null : { accepted: true, result: undefined };
  }
  if (repository.getIssueOrPullRequestComments === undefined) {
    throw new Error(`${item.method} confirmation reads are unavailable`);
  }
  const commentBody = item.args[1];
  if (issueUrl === null || typeof commentBody !== 'string') {
    throw new Error(`queued ${item.method} has invalid arguments`);
  }
  const comments = await repository.getIssueOrPullRequestComments(issueUrl);
  const comment = comments.find(
    (candidate) =>
      candidate.body === commentBody &&
      isCreatedAtOrAfterAttempt(candidate.createdAt.toISOString(), attemptedAt),
  );
  if (comment === undefined) return null;
  return {
    accepted: true,
    result: item.method === 'createCommentByUrl' ? comment : undefined,
  };
};

export const confirmAcceptedConsoleCreate = async (
  item: RateLimitQueuedWrite,
  resolveIssueRepository: (
    tokenKey: string,
  ) => ConsoleCreateConfirmationRepository,
): Promise<boolean> =>
  (await findAcceptedConsoleCreate(item, resolveIssueRepository)) !== null;
