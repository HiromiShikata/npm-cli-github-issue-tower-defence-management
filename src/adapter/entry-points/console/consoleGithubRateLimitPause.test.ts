import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

describe('console GitHub rate-limit pause', () => {
  it('pauses through the GitHub reset and then allows the next request', () => {
    let now = 1_700_000_000_000;
    const pause = createConsoleGithubRateLimitPause(() => now);
    pause.recordFailure(
      'acme',
      new GitHubRateLimitError(
        'rate limit',
        new Date(now + 60_000).toISOString(),
      ),
    );
    expect(pause.isPaused('acme')).toBe(true);
    now += 60_001;
    expect(pause.isPaused('acme')).toBe(false);
  });

  it('uses Retry-After when the failure exposes a retry-after response header', () => {
    const now = 1_700_000_000_000;
    const pause = createConsoleGithubRateLimitPause(() => now);
    pause.recordFailure('acme', {
      response: {
        status: 429,
        headers: new Headers({ 'retry-after': '30' }),
      },
    });
    expect(pause.isPaused('acme')).toBe(true);
    now += 30_001;
    expect(pause.isPaused('acme')).toBe(false);
  });

  it('uses x-ratelimit-reset for a zero-quota response but ignores remaining quota', () => {
    const now = 1_700_000_000_000;
    const pause = createConsoleGithubRateLimitPause(() => now);
    pause.recordFailure('acme', {
      response: {
        status: 403,
        headers: new Headers({
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String((now + 30_000) / 1000),
        }),
      },
    });
    expect(pause.isPaused('acme')).toBe(true);
    pause.recordFailure('globex', {
      response: {
        status: 403,
        headers: new Headers({
          'x-ratelimit-remaining': '10',
          'x-ratelimit-reset': String((now + 30_000) / 1000),
        }),
      },
    });
    expect(pause.isPaused('globex')).toBe(false);
  });

  it('pauses on a rate-limit response handed over directly by the watch', () => {
    const pause = createConsoleGithubRateLimitPause(() => 0);
    pause.recordFailure(
      'acme',
      new Response(null, { status: 429, headers: { 'retry-after': '30' } }),
    );
    expect(pause.isPaused('acme')).toBe(true);
  });
});
