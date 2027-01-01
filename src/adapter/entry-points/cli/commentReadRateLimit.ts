import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';

export type CommentReadOutcome<T> =
  | { deferred: false; value: T }
  | { deferred: true; error: GitHubRateLimitError };

// Runs a comment read and hands a GitHubRateLimitError back as a deferred
// outcome, so the caller can end its run and read again after the reset.
// Every other error is rethrown unchanged.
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

// The line a command that ends on a rate-limited read prints before it exits
// non-zero, so the person or agent running it knows when to run it again.
export const rateLimitedStopMessage = (
  commandName: string,
  error: GitHubRateLimitError,
): string =>
  `${commandName} rate-limited, run it again ${rateLimitResetDescription(error)}: ${error.message}`;
