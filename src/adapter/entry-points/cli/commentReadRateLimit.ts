import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';

export type CommentReadOutcome<T> =
  | { deferred: false; value: T }
  | { deferred: true; error: GitHubRateLimitError };

export const readUnlessRateLimited = async <T>(
  read: () => Promise<T>,
): Promise<CommentReadOutcome<T>> => {
  try {
    return { deferred: false, value: await read() };
  } catch (error) {
    if (error instanceof GitHubRateLimitError) {
      return { deferred: true, error };
    }
    throw error;
  }
};

export const rateLimitResetDescription = (
  error: GitHubRateLimitError,
): string =>
  error.rateLimitResetAt === null
    ? 'at an unknown time'
    : `after ${error.rateLimitResetAt}`;

export const rateLimitedStopMessage = (
  commandName: string,
  error: GitHubRateLimitError,
): string =>
  `${commandName} rate-limited, run it again ${rateLimitResetDescription(error)}: ${error.message}`;
