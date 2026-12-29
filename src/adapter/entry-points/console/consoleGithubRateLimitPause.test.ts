import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

describe('console GitHub rate-limit pause', () => {
  it('pauses through the GitHub reset and then allows the next request', () => {
    let now = 1_700_000_000_000;
    const pause = createConsoleGithubRateLimitPause(() => now);
    pause.recordFailure('acme', new GitHubRateLimitError('rate limit', new Date(now + 60_000).toISOString()));
    expect(pause.isPaused('acme')).toBe(true);
    now += 60_001;
    expect(pause.isPaused('acme')).toBe(false);
  });

  it('uses Retry-After when the failure exposes a retry-after response header', () => {
    let now = 1_700_000_000_000;
    const pause = createConsoleGithubRateLimitPause(() => now);
    pause.recordFailure('acme', { response: { headers: new Headers({ 'retry-after': '30' }) } });
    expect(pause.isPaused('acme')).toBe(true);
    now += 30_001;
    expect(pause.isPaused('acme')).toBe(false);
  });
});
