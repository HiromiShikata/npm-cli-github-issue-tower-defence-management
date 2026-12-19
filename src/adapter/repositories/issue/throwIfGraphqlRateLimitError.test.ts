import {
  GraphqlRateLimitError,
  throwIfGraphqlRateLimitError,
} from './throwIfGraphqlRateLimitError';

describe('throwIfGraphqlRateLimitError', () => {
  it('throws GraphqlRateLimitError for the existing RATE_LIMIT response', () => {
    expect(() =>
      throwIfGraphqlRateLimitError({
        errors: [{ type: 'RATE_LIMIT', message: 'limit reached' }],
      }),
    ).toThrow(GraphqlRateLimitError);
  });

  it('throws GraphqlRateLimitError for a RATE_LIMITED response', () => {
    expect(() =>
      throwIfGraphqlRateLimitError({
        errors: [{ type: 'RATE_LIMITED', message: 'limit reached' }],
      }),
    ).toThrow(GraphqlRateLimitError);
  });
});
