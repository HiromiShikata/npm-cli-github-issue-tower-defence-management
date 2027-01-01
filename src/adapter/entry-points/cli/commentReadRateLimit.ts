import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';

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
