import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  rateLimitedStopMessage,
  readUnlessRateLimited,
  rateLimitResetDescription,
} from './commentReadRateLimit';

describe('readUnlessRateLimited', () => {
  it('returns the value when the read succeeds', async () => {
    const result = await readUnlessRateLimited(async () => 'comments');

    expect(result).toEqual({ deferred: false, value: 'comments' });
  });

  it('returns the rate-limit error as deferred instead of throwing it', async () => {
    const error = new GitHubRateLimitError(
      'All GitHub App read tokens are exhausted',
      '2027-01-01T12:00:00Z',
    );

    const result = await readUnlessRateLimited(async () => {
      throw error;
    });

    expect(result).toEqual({ deferred: true, error });
  });

  it('rethrows every other error', async () => {
    const failure = new Error('GitHub returned 500');

    await expect(
      readUnlessRateLimited(async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});

describe('rateLimitResetDescription', () => {
  it('names the reset time carried by the error', () => {
    const error = new GitHubRateLimitError('exhausted', '2027-01-01T12:00:00Z');

    expect(rateLimitResetDescription(error)).toBe('after 2027-01-01T12:00:00Z');
  });

  it('says the reset time is unknown when the error carries none', () => {
    const error = new GitHubRateLimitError('exhausted', null);

    expect(rateLimitResetDescription(error)).toBe('at an unknown time');
  });
});

describe('rateLimitedStopMessage', () => {
  it('names the command, the reset time and the original reason', () => {
    const error = new GitHubRateLimitError(
      'All GitHub App read tokens are exhausted for the core bucket',
      '2027-01-01T12:00:00Z',
    );

    expect(rateLimitedStopMessage('checkIssueReviewReadiness', error)).toBe(
      'checkIssueReviewReadiness rate-limited, run it again after 2027-01-01T12:00:00Z: All GitHub App read tokens are exhausted for the core bucket',
    );
  });
});
