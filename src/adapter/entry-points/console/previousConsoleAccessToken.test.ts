import {
  MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS,
  resolvePreviousConsoleAccessToken,
} from './previousConsoleAccessToken';
import { authorizeConsoleRequest } from './webServer';

describe('resolvePreviousConsoleAccessToken', () => {
  const now = new Date('2026-11-29T00:00:00.000Z');
  const currentToken = 'current-token';
  const previousToken = 'previous-token';
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

  it.each([
    {
      name: 'no previous settings',
      previousToken: undefined,
      previousExpiresAt: undefined,
      expectedPrevious: null,
      warningExpected: false,
    },
    {
      name: 'valid previous settings',
      previousToken,
      previousExpiresAt: expiresAt,
      expectedPrevious: {
        token: previousToken,
        expiresAt: new Date(expiresAt),
      },
      warningExpected: false,
    },
    {
      name: 'expiry exactly seven days after now',
      previousToken,
      previousExpiresAt: new Date(
        now.getTime() + MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS,
      ).toISOString(),
      expectedPrevious: {
        token: previousToken,
        expiresAt: new Date(
          now.getTime() + MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS,
        ),
      },
      warningExpected: false,
    },
  ])(
    '$name resolves the configured token',
    ({
      previousToken: configuredPreviousToken,
      previousExpiresAt: configuredPreviousExpiresAt,
      expectedPrevious,
      warningExpected,
    }) => {
      const result = resolvePreviousConsoleAccessToken({
        currentToken,
        previousToken: configuredPreviousToken,
        previousExpiresAt: configuredPreviousExpiresAt,
        now,
      });

      expect(result.previous).toEqual(expectedPrevious);
      expect(result.warning !== null).toBe(warningExpected);
    },
  );

  it('rejects an expiry more than seven days after now without exposing either token', () => {
    const result = resolvePreviousConsoleAccessToken({
      currentToken,
      previousToken,
      previousExpiresAt: new Date(
        now.getTime() + MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS + 1,
      ).toISOString(),
      now,
    });

    expect(result.previous).toBeNull();
    expect(result.warning).toEqual(expect.any(String));
    expect(result.warning).not.toContain(previousToken);
    expect(result.warning).not.toContain(currentToken);
  });

  it.each([
    {
      name: 'token without expiry',
      previousToken,
      previousExpiresAt: undefined,
    },
    {
      name: 'expiry without token',
      previousToken: undefined,
      previousExpiresAt: expiresAt,
    },
    {
      name: 'non-UTC ISO-8601 expiry',
      previousToken,
      previousExpiresAt: '2026-12-01T00:00:00+09:00',
    },
    {
      name: 'non-date expiry',
      previousToken,
      previousExpiresAt: 'not-a-date',
    },
  ])(
    '$name returns a warning without token text',
    ({
      previousToken: configuredPreviousToken,
      previousExpiresAt: configuredPreviousExpiresAt,
    }) => {
      const result = resolvePreviousConsoleAccessToken({
        currentToken,
        previousToken: configuredPreviousToken,
        previousExpiresAt: configuredPreviousExpiresAt,
        now,
      });

      expect(result.previous).toBeNull();
      expect(result.warning).toEqual(expect.any(String));
      expect(result.warning).not.toContain(previousToken);
      expect(result.warning).not.toContain(currentToken);
    },
  );
});

describe('authorizeConsoleRequest', () => {
  const now = new Date('2026-11-29T00:00:00.000Z');
  const currentToken = 'current-token';
  const previousToken = 'previous-token';
  const previousAccessToken = {
    token: previousToken,
    expiresAt: new Date('2026-12-01T00:00:00.000Z'),
  };

  const inputFor = (source: 'query' | 'header' | 'cookie', token: string) => ({
    accessToken: currentToken,
    previousAccessToken,
    secure: true,
    now,
    queryToken: source === 'query' ? token : null,
    headerToken: source === 'header' ? token : undefined,
    cookieToken: source === 'cookie' ? token : null,
  });

  it.each([
    { source: 'query' as const, secure: true },
    { source: 'query' as const, secure: false },
    { source: 'header' as const, secure: true },
    { source: 'header' as const, secure: false },
    { source: 'cookie' as const, secure: true },
    { source: 'cookie' as const, secure: false },
  ])(
    'accepts the current token from $source over secure=$secure',
    ({ source, secure }) => {
      expect(
        authorizeConsoleRequest({ ...inputFor(source, currentToken), secure }),
      ).toEqual({ outcome: 'current' });
    },
  );

  it('accepts the current token when no previous token is configured', () => {
    expect(
      authorizeConsoleRequest({
        ...inputFor('query', currentToken),
        previousAccessToken: null,
      }),
    ).toEqual({ outcome: 'current' });
  });

  it.each([
    { source: 'query' as const },
    { source: 'header' as const },
    { source: 'cookie' as const },
  ])(
    'accepts the previous token from $source before expiry over HTTPS',
    ({ source }) => {
      expect(authorizeConsoleRequest(inputFor(source, previousToken))).toEqual({
        outcome: 'previous',
        via: source,
      });
    },
  );

  it('rejects the previous token over plain HTTP', () => {
    expect(
      authorizeConsoleRequest({
        ...inputFor('query', previousToken),
        secure: false,
      }),
    ).toEqual({ outcome: 'rejected' });
  });

  it.each([
    new Date('2026-12-01T00:00:00.000Z'),
    new Date('2026-12-01T00:00:00.001Z'),
  ])('rejects the previous token at or after expiry: %s', (expiryNow) => {
    expect(
      authorizeConsoleRequest({
        ...inputFor('query', previousToken),
        now: expiryNow,
      }),
    ).toEqual({ outcome: 'rejected' });
  });

  it.each([
    {
      name: 'no previous token',
      previousAccessToken: null,
      token: 'other-token',
    },
    {
      name: 'unusable previous token',
      previousAccessToken: null,
      token: previousToken,
    },
  ])('rejects $name', ({ previousAccessToken: configuredPrevious, token }) => {
    expect(
      authorizeConsoleRequest({
        ...inputFor('query', token),
        previousAccessToken: configuredPrevious,
      }),
    ).toEqual({ outcome: 'rejected' });
  });

  it.each([
    {
      name: 'previous query beats current cookie',
      queryToken: previousToken,
      cookieToken: currentToken,
      expected: { outcome: 'previous', via: 'query' } as const,
    },
    {
      name: 'wrong query beats current cookie',
      queryToken: 'wrong-token',
      cookieToken: currentToken,
      expected: { outcome: 'rejected' } as const,
    },
  ])('$name', ({ queryToken, cookieToken, expected }) => {
    expect(
      authorizeConsoleRequest({
        accessToken: currentToken,
        previousAccessToken,
        secure: true,
        now,
        queryToken,
        headerToken: currentToken,
        cookieToken,
      }),
    ).toEqual(expected);
  });
});
