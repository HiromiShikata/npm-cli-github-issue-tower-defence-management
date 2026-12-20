import { isCreatedAtOrAfterAttempt } from './rateLimitWriteConfirmation';

describe('isCreatedAtOrAfterAttempt', () => {
  it.each([
    {
      createdAt: '2026-12-20T15:00:00Z',
      attemptedAt: '2026-12-20T15:00:00.700Z',
      expected: true,
    },
    {
      createdAt: '2026-12-20T14:59:59Z',
      attemptedAt: '2026-12-20T15:00:00.000Z',
      expected: false,
    },
    {
      createdAt: '2026-12-20T15:00:00Z',
      attemptedAt: '2026-12-20T15:00:00.000Z',
      expected: true,
    },
    {
      createdAt: '2026-12-20T15:00:01Z',
      attemptedAt: '2026-12-20T15:00:00.999Z',
      expected: true,
    },
    {
      createdAt: 'not a date',
      attemptedAt: '2026-12-20T15:00:00.000Z',
      expected: false,
    },
    {
      createdAt: '2026-12-20T15:00:00Z',
      attemptedAt: 'not a date',
      expected: false,
    },
  ])(
    'returns $expected for createdAt=$createdAt and attemptedAt=$attemptedAt',
    ({ createdAt, attemptedAt, expected }) => {
      expect(isCreatedAtOrAfterAttempt(createdAt, attemptedAt)).toBe(expected);
    },
  );
});
