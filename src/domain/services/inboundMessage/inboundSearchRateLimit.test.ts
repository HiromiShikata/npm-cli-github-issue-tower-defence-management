import {
  isSearchRateLimitStderr,
  rateLimitResetEpochSecondsOf,
} from './inboundSearchRateLimit';

describe('isSearchRateLimitStderr', () => {
  it.each([
    {
      name: 'recognizes the GitHub REST core quota wrapper refusal',
      stderr:
        'gh comment failed with exit code 1: gh wrapper: GitHub REST core quota for the owner account has 611 left (< 1000 reserved for the owner\'s console); refusing until 2026-12-17T02:30:21Z. Wait until then.',
      expected: true,
    },
    {
      name: 'recognizes an API rate limit refusal',
      stderr: 'gh: API rate limit exceeded for installation ID 1.',
      expected: true,
    },
    {
      name: 'recognizes an HTTP 429 refusal',
      stderr: 'gh: Too Many Requests (HTTP 429)',
      expected: true,
    },
    {
      name: 'does not recognize a repository resolution failure',
      stderr:
        'gh comment failed with exit code 1: Could not resolve to a Repository',
      expected: false,
    },
  ])('$name', ({ stderr, expected }) => {
    expect(isSearchRateLimitStderr(stderr)).toBe(expected);
  });
});

describe('rateLimitResetEpochSecondsOf', () => {
  it.each([
    {
      name: 'parses the wrapper reset time',
      stderr: 'refusing until 2026-12-17T02:30:21Z',
      expected: Date.parse('2026-12-17T02:30:21Z') / 1000,
    },
    {
      name: 'returns null without a wrapper reset time',
      stderr: 'gh: API rate limit exceeded',
      expected: null,
    },
    {
      name: 'returns null for an invalid wrapper reset time',
      stderr: 'refusing until not-a-date',
      expected: null,
    },
  ])('$name', ({ stderr, expected }) => {
    expect(rateLimitResetEpochSecondsOf(stderr)).toBe(expected);
  });
});
