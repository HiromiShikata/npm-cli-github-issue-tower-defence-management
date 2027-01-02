import {
  combineGithubReadQuotaWithObservation,
  readGithubRateLimitObservation,
  recordGithubRateLimitObservation,
} from './githubRateLimitObservation';

describe('github rate-limit observation store', () => {
  it('records observations, expires them at reset, and lets the latest write win', () => {
    const cases = [
      {
        token: 'token-future',
        bucket: 'core' as const,
        first: { remaining: 12, resetAtMs: 2_000 },
        second: null,
        nowMs: 1_000,
        expected: { remaining: 12, resetAtMs: 2_000 },
      },
      {
        token: 'token-reset',
        bucket: 'graphql' as const,
        first: { remaining: 7, resetAtMs: 1_000 },
        second: null,
        nowMs: 1_000,
        expected: null,
      },
      {
        token: 'token-latest',
        bucket: 'core' as const,
        first: { remaining: 20, resetAtMs: 5_000 },
        second: { remaining: 3, resetAtMs: 6_000 },
        nowMs: 1_000,
        expected: { remaining: 3, resetAtMs: 6_000 },
      },
    ];

    for (const testCase of cases) {
      recordGithubRateLimitObservation(
        testCase.token,
        testCase.bucket,
        testCase.first,
      );
      if (testCase.second !== null) {
        recordGithubRateLimitObservation(
          testCase.token,
          testCase.bucket,
          testCase.second,
        );
      }
      expect(
        readGithubRateLimitObservation(
          testCase.token,
          testCase.bucket,
          testCase.nowMs,
        ),
      ).toEqual(testCase.expected);
    }
  });
});

describe('combineGithubReadQuotaWithObservation', () => {
  it('chooses the lower future observation per bucket without replacing null quota', () => {
    const cases = [
      {
        name: 'lower observed remaining wins',
        quota: { core: 100, graphql: 200 },
        observed: {
          core: { remaining: 40, resetAtMs: 2_000 },
          graphql: null,
        },
        expected: { core: 40, graphql: 200 },
      },
      {
        name: 'higher observed remaining is ignored',
        quota: { core: 100, graphql: 200 },
        observed: {
          core: { remaining: 120, resetAtMs: 2_000 },
          graphql: { remaining: 250, resetAtMs: 2_000 },
        },
        expected: { core: 100, graphql: 200 },
      },
      {
        name: 'null quota returns null',
        quota: null,
        observed: {
          core: { remaining: 40, resetAtMs: 2_000 },
          graphql: null,
        },
        expected: null,
      },
      {
        name: 'null observed quota remains unchanged',
        quota: { core: 100, graphql: 200 },
        observed: { core: null, graphql: null },
        expected: { core: 100, graphql: 200 },
      },
    ];

    for (const testCase of cases) {
      expect(
        combineGithubReadQuotaWithObservation(
          testCase.quota,
          testCase.observed,
        ),
      ).toEqual(testCase.expected);
    }
  });

  it('does not use an observed value whose reset has passed', () => {
    recordGithubRateLimitObservation('expired-token', 'core', {
      remaining: 1,
      resetAtMs: 1_000,
    });
    const observed = readGithubRateLimitObservation(
      'expired-token',
      'core',
      1_000,
    );

    expect(observed).toBeNull();
    expect(
      combineGithubReadQuotaWithObservation(
        { core: 100, graphql: 200 },
        { core: observed, graphql: null },
      ),
    ).toEqual({ core: 100, graphql: 200 });
  });
});
