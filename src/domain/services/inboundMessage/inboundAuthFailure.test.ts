import { isAuthFailure } from './inboundAuthFailure';

describe('isAuthFailure', () => {
  it.each([
    {
      name: 'invalid_grant message',
      error: new Error('invalid_grant: Bad'),
      expected: true,
    },
    {
      name: 'invalid_client message',
      error: new Error('invalid_client: Bad'),
      expected: true,
    },
    {
      name: 'unauthorized_client message',
      error: new Error('unauthorized_client: Bad'),
      expected: true,
    },
    {
      name: 'response 401',
      error: { message: 'x', response: { status: 401 } },
      expected: true,
    },
    {
      name: 'response 403',
      error: { message: 'x', response: { status: 403 } },
      expected: true,
    },
    {
      name: 'numeric code 403',
      error: { message: 'x', code: 403 },
      expected: true,
    },
    {
      name: '403 without a quota reason',
      error: {
        message: 'forbidden',
        response: {
          status: 403,
          data: { error: { errors: [{ reason: 'insufficientPermissions' }] } },
        },
      },
      expected: true,
    },
    {
      name: 'quota message with 403 response',
      error: {
        message: 'Quota exceeded for quota metric',
        response: { status: 403 },
      },
      expected: false,
    },
    {
      name: 'quota project message with accessNotConfigured reason and 403 response',
      error: {
        message:
          'The gmail.googleapis.com API requires a quota project, which is not set by default.',
        response: {
          status: 403,
          data: { error: { errors: [{ reason: 'accessNotConfigured' }] } },
        },
      },
      expected: true,
    },
    {
      name: 'quotaExceeded reason with 403 response',
      error: {
        response: {
          status: 403,
          data: { error: { errors: [{ reason: 'quotaExceeded' }] } },
        },
      },
      expected: false,
    },
    {
      name: 'dailyLimitExceeded reason with 403 response',
      error: {
        response: {
          status: 403,
          data: { error: { errors: [{ reason: 'dailyLimitExceeded' }] } },
        },
      },
      expected: false,
    },
    {
      name: 'rate limit message with 429 response',
      error: {
        message: 'Too many requests: rate limit exceeded',
        response: { status: 429 },
      },
      expected: false,
    },
    {
      name: 'rate limit message with 403 response',
      error: {
        message: 'Rate Limit Exceeded',
        response: { status: 403 },
      },
      expected: false,
    },
    {
      name: 'rate limit reason with 403 response',
      error: {
        response: {
          status: 403,
          data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } },
        },
      },
      expected: false,
    },
    {
      name: 'rate limit reason with 429 response',
      error: {
        response: {
          status: 429,
          data: {
            error: {
              details: [{ reason: 'RATE_LIMIT_EXCEEDED' }],
            },
          },
        },
      },
      expected: false,
    },
    {
      name: 'response 500',
      error: { message: 'x', response: { status: 500 } },
      expected: false,
    },
    { name: 'plain error', error: new Error('network down'), expected: false },
    { name: 'string', error: 'boom', expected: false },
  ])('$name', ({ error, expected }) => {
    expect(isAuthFailure(error)).toBe(expected);
  });
});
