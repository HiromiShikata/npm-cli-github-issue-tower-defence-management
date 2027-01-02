import {
  MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS,
  reportPreviousConsoleAccessTokenWarnings,
  resolvePreviousConsoleAccessToken,
  resolvePreviousConsoleAccessTokens,
} from './previousConsoleAccessToken';
import { authorizeConsoleRequest } from './webServer';
import { sha256Hex } from './consoleAccessTokenReplacementRecord';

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

  it('clamps an expiry more than seven days after startup to seven days', () => {
    const result = resolvePreviousConsoleAccessToken({
      currentToken,
      previousToken,
      previousExpiresAt: new Date(
        now.getTime() + MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS + 1,
      ).toISOString(),
      now,
    });

    expect(result.previous).toEqual({
      token: previousToken,
      expiresAt: new Date(
        now.getTime() + MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS,
      ),
    });
    expect(result.warning).toBe(
      'previousConsoleAccessTokenExpiresAt is more than 7 days ahead of startup and was shortened to 7 days after startup.',
    );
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

describe('resolvePreviousConsoleAccessTokens', () => {
  const now = new Date('2026-11-29T00:00:00.000Z');
  const currentToken = 'current-token';
  const firstPreviousToken = 'first-previous-token';
  const secondPreviousToken = 'second-previous-token';
  const validExpiry = new Date(
    now.getTime() + 24 * 60 * 60 * 1000,
  ).toISOString();

  it.each([
    {
      name: 'two valid entries',
      input: {
        entries: [
          { token: firstPreviousToken, expiresAt: validExpiry },
          { token: secondPreviousToken, expiresAt: validExpiry },
        ],
      },
      expectedPrevious: [firstPreviousToken, secondPreviousToken],
      warningCount: 0,
    },
    {
      name: 'legacy pair plus one entry',
      input: {
        previousToken: firstPreviousToken,
        previousExpiresAt: validExpiry,
        entries: [{ token: secondPreviousToken, expiresAt: validExpiry }],
      },
      expectedPrevious: [firstPreviousToken, secondPreviousToken],
      warningCount: 0,
    },
    {
      name: 'entry with a missing token',
      input: { entries: [{ token: undefined, expiresAt: validExpiry }] },
      expectedPrevious: [],
      warningCount: 1,
    },
    {
      name: 'entry with a missing expiry',
      input: { entries: [{ token: firstPreviousToken, expiresAt: undefined }] },
      expectedPrevious: [],
      warningCount: 1,
    },
    {
      name: 'entry with neither token nor expiry',
      input: { entries: [{ token: undefined, expiresAt: undefined }] },
      expectedPrevious: [],
      warningCount: 1,
    },
    {
      name: 'entry with neither token nor expiry alongside a valid entry',
      input: {
        entries: [
          { token: undefined, expiresAt: undefined },
          { token: firstPreviousToken, expiresAt: validExpiry },
        ],
      },
      expectedPrevious: [firstPreviousToken],
      warningCount: 1,
    },
    {
      name: 'entry with a non-UTC ISO expiry',
      input: {
        entries: [
          { token: firstPreviousToken, expiresAt: '2026-11-29T09:00:00+09:00' },
        ],
      },
      expectedPrevious: [],
      warningCount: 1,
    },
    {
      name: 'entry more than seven days after now is clamped',
      input: {
        entries: [
          {
            token: firstPreviousToken,
            expiresAt: new Date(
              now.getTime() + MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS + 1,
            ).toISOString(),
          },
        ],
      },
      expectedPrevious: [firstPreviousToken],
      warningCount: 1,
    },
    {
      name: 'already expired entry',
      input: {
        entries: [
          {
            token: firstPreviousToken,
            expiresAt: new Date(now.getTime() - 1).toISOString(),
          },
        ],
      },
      expectedPrevious: [],
      warningCount: 0,
    },
    {
      name: 'entry equal to the current token',
      input: { entries: [{ token: currentToken, expiresAt: validExpiry }] },
      expectedPrevious: [],
      warningCount: 1,
    },
    {
      name: 'no previous token and no entries',
      input: {},
      expectedPrevious: [],
      warningCount: 0,
    },
  ])(
    '$name resolves the configured previous token list',
    ({ input, expectedPrevious, warningCount }) => {
      const result = resolvePreviousConsoleAccessTokens({
        currentToken,
        now,
        ...input,
      });

      expect(result.previous.map(({ token }) => token)).toEqual(
        expectedPrevious,
      );
      expect(result.warnings).toHaveLength(warningCount);
    },
  );
});

describe('reportPreviousConsoleAccessTokenWarnings', () => {
  it('reports every warning in order at error level', () => {
    const warnings = ['first warning', 'second warning'];
    const reportError = jest.fn<void, [string]>();

    reportPreviousConsoleAccessTokenWarnings({ warnings, reportError });

    expect(reportError).toHaveBeenCalledTimes(warnings.length);
    expect(reportError.mock.calls.map(([message]) => message)).toEqual(
      warnings,
    );
    expect(reportError).toHaveBeenCalledWith(warnings[0]);
    expect(reportError).toHaveBeenCalledWith(warnings[1]);
  });

  it('does not report when there are no warnings', () => {
    const reportError = jest.fn();

    reportPreviousConsoleAccessTokenWarnings({ warnings: [], reportError });

    expect(reportError).toHaveBeenCalledTimes(0);
  });
});

describe('authorizeConsoleRequest', () => {
  const now = new Date('2026-11-29T00:00:00.000Z');
  const currentToken = 'current-token';
  const previousToken = 'previous-token';
  const revokedPreviousToken = 'revoked-previous-token';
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
        handoff: true,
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

  it('accepts a replacement-record token over HTTPS without configured previous settings', () => {
    expect(
      authorizeConsoleRequest({
        ...inputFor('query', previousToken),
        previousAccessToken: null,
        consoleAccessTokenReplacementRecord: {
          currentTokenSha256: sha256Hex(currentToken),
          replacedTokens: [
            {
              tokenSha256: sha256Hex(previousToken),
              replacedAt: new Date(now.getTime() - 1),
            },
          ],
        },
      }),
    ).toEqual({ outcome: 'previous', via: 'query', handoff: false });
  });

  it('rejects a replacement-record token over plain HTTP', () => {
    expect(
      authorizeConsoleRequest({
        ...inputFor('query', previousToken),
        previousAccessToken: null,
        secure: false,
        consoleAccessTokenReplacementRecord: {
          currentTokenSha256: sha256Hex(currentToken),
          replacedTokens: [
            {
              tokenSha256: sha256Hex(previousToken),
              replacedAt: new Date(now.getTime() - 1),
            },
          ],
        },
      }),
    ).toEqual({ outcome: 'rejected' });
  });

  it.each([
    {
      name: 'current token',
      token: currentToken,
      previousAccessToken,
      record: undefined,
    },
    {
      name: 'configured previous token',
      token: previousToken,
      previousAccessToken,
      record: undefined,
    },
    {
      name: 'replacement-record token',
      token: previousToken,
      previousAccessToken: null,
      record: {
        currentTokenSha256: sha256Hex(currentToken),
        replacedTokens: [
          {
            tokenSha256: sha256Hex(previousToken),
            replacedAt: new Date(now.getTime() - 1),
          },
        ],
      },
    },
  ])(
    'rejects a revoked $name',
    ({ token, previousAccessToken: configuredPrevious, record }) => {
      expect(
        authorizeConsoleRequest({
          ...inputFor('query', token),
          previousAccessToken: configuredPrevious,
          consoleAccessTokenReplacementRecord: record,
          revokedConsoleAccessTokenSha256: [sha256Hex(token)],
        }),
      ).toEqual({ outcome: 'rejected' });
    },
  );

  it.each([
    {
      name: 'a revoked query value beside a live cookie',
      queryToken: revokedPreviousToken,
      headerToken: undefined,
      cookieToken: currentToken,
    },
    {
      name: 'a revoked header value beside a live query value',
      queryToken: currentToken,
      headerToken: revokedPreviousToken,
      cookieToken: null,
    },
    {
      name: 'a revoked cookie value beside a live header value',
      queryToken: null,
      headerToken: currentToken,
      cookieToken: revokedPreviousToken,
    },
  ])(
    'accepts the current token with $name among revoked values',
    (presented) => {
      expect(
        authorizeConsoleRequest({
          accessToken: currentToken,
          previousAccessToken,
          secure: true,
          now,
          ...presented,
          revokedConsoleAccessTokenSha256: [sha256Hex(revokedPreviousToken)],
        }),
      ).toEqual({ outcome: 'current' });
    },
  );

  it.each([
    {
      name: 'a revoked query value',
      queryToken: revokedPreviousToken,
      headerToken: undefined,
      cookieToken: null,
    },
    {
      name: 'a revoked header value',
      queryToken: null,
      headerToken: revokedPreviousToken,
      cookieToken: null,
    },
    {
      name: 'a revoked cookie value',
      queryToken: null,
      headerToken: undefined,
      cookieToken: revokedPreviousToken,
    },
  ])('rejects only $name', (presented) => {
    expect(
      authorizeConsoleRequest({
        accessToken: currentToken,
        previousAccessToken,
        secure: true,
        now,
        ...presented,
        revokedConsoleAccessTokenSha256: [sha256Hex(revokedPreviousToken)],
      }),
    ).toEqual({ outcome: 'rejected' });
  });

  it('accepts a request that presents the revoked current token beside a live previous token', () => {
    expect(
      authorizeConsoleRequest({
        accessToken: currentToken,
        previousAccessToken,
        secure: true,
        now,
        queryToken: previousToken,
        headerToken: undefined,
        cookieToken: currentToken,
        revokedConsoleAccessTokenSha256: [sha256Hex(currentToken)],
      }),
    ).toEqual({ outcome: 'previous', via: 'query', handoff: true });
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
      name: 'current cookie wins over a previous query token',
      queryToken: previousToken,
      cookieToken: currentToken,
      expected: { outcome: 'current' } as const,
    },
    {
      name: 'current cookie wins over a wrong query token',
      queryToken: 'wrong-token',
      cookieToken: currentToken,
      expected: { outcome: 'current' } as const,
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
