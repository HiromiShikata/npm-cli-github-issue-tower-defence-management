import { isAuthFailure } from './inboundAuthFailure';

describe('isAuthFailure', () => {
  it.each([
    {
      name: 'invalid_grant message',
      error: new Error('invalid_grant: Bad'),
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
