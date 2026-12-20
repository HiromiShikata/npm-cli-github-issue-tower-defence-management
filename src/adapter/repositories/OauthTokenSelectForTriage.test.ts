import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hashToken } from '../proxy/RateLimitCache';
import { OauthTokenSelectForTriage } from './OauthTokenSelectForTriage';

const NOW = 1_800_000_000;
const HOUR = 3600;
const DAY = 86400;

const writeCache = (
  cacheDirectory: string,
  token: string,
  input: {
    fiveHourUtilization?: number;
    sevenDayUtilization?: number;
    unifiedStatus?: string;
    fiveHourStatus?: string;
    sevenDayStatus?: string;
    subscriptionDisabledEpoch?: number;
    authFailureBlockedUntilEpoch?: number;
    fableRejected?: boolean;
  } = {},
): void => {
  const payload = {
    ts: NOW,
    headers: {
      'anthropic-ratelimit-unified-status': input.unifiedStatus ?? 'allowed',
      'anthropic-ratelimit-unified-5h-status':
        input.fiveHourStatus ?? 'allowed',
      'anthropic-ratelimit-unified-5h-reset': String(NOW + 5 * HOUR),
      'anthropic-ratelimit-unified-5h-utilization': String(
        input.fiveHourUtilization ?? 0.1,
      ),
      'anthropic-ratelimit-unified-7d-status':
        input.sevenDayStatus ?? 'allowed',
      'anthropic-ratelimit-unified-7d-reset': String(NOW + 7 * DAY),
      'anthropic-ratelimit-unified-7d-utilization': String(
        input.sevenDayUtilization ?? 0.1,
      ),
    },
    modelWeeklyLimits: input.fableRejected
      ? { seven_day_fable: { rejected: true, resetsAt: NOW + DAY } }
      : {},
    ...(input.subscriptionDisabledEpoch === undefined
      ? {}
      : { subscriptionDisabledEpoch: input.subscriptionDisabledEpoch }),
    ...(input.authFailureBlockedUntilEpoch === undefined
      ? {}
      : { authFailureBlockedUntilEpoch: input.authFailureBlockedUntilEpoch }),
  };
  fs.mkdirSync(cacheDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDirectory, `${hashToken(token)}.json`),
    JSON.stringify(payload),
  );
};

describe('OauthTokenSelectForTriage', () => {
  let temporaryDirectory: string;
  beforeEach(() => {
    temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'triage-token-'),
    );
  });
  afterEach(() => {
    delete process.env.TDPM_RATELIMIT_CACHE_DIR;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it('throws the fixed error when no token source is configured', () => {
    expect(() => new OauthTokenSelectForTriage(null).selectToken()).toThrow(
      'inbound triage OAuth token source is not configured',
    );
  });

  it('selects a token from the environment token list path', () => {
    const token = 'TEST-TOKEN-FROM-ENV';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    fs.writeFileSync(tokenListPath, JSON.stringify([{ name: 'env', token }]));
    process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = tokenListPath;

    expect(
      new OauthTokenSelectForTriage(null, () => 1_800_000_000).selectToken(),
    ).toBe(token);
  });

  it('returns a token selected from the token list', () => {
    const tokenA = 'TEST-TOKEN-A';
    const tokenB = 'TEST-TOKEN-B';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    fs.writeFileSync(
      tokenListPath,
      JSON.stringify([
        { name: 'test-a', token: tokenA },
        { name: 'test-b', token: tokenB },
      ]),
    );
    const selectedToken = new OauthTokenSelectForTriage(
      tokenListPath,
      () => 1_800_000_000,
    ).selectToken();
    expect([tokenA, tokenB]).toContain(selectedToken);
  });

  it('honors the configured cache directory and rejects tokens recorded in worker logs', () => {
    const token = 'TEST-TOKEN-REJECTED';
    const activeToken = 'TEST-TOKEN-ACTIVE';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    const cacheDirectory = path.join(temporaryDirectory, 'configured-cache');
    const logsDirectory = path.join(temporaryDirectory, 'logs-aw');
    fs.mkdirSync(logsDirectory);
    fs.writeFileSync(
      tokenListPath,
      JSON.stringify([
        { name: 'rejected', token },
        { name: 'active', token: activeToken },
      ]),
    );
    process.env.TDPM_RATELIMIT_CACHE_DIR = cacheDirectory;
    const logPath = path.join(logsDirectory, 'worker_1_20261213_000000.log');
    fs.writeFileSync(
      logPath,
      JSON.stringify({
        [`sha256_prefix=${hashToken(token).slice(0, 8)}`]: true,
        type: 'rate_limit_event',
        rate_limit_info: {
          rateLimitType: 'five_hour',
          status: 'rejected',
          resetsAt: 1_800_000_100,
        },
      }) + '\n',
    );
    fs.utimesSync(logPath, 1_800_000_000, 1_800_000_000);
    const selected = new OauthTokenSelectForTriage(
      tokenListPath,
      () => 1_800_000_000,
      logsDirectory,
    ).selectToken();
    expect(selected).toBe(activeToken);
  });

  it('returns an allowed_warning token below the seven-day ratio threshold', () => {
    const token = 'TEST-TOKEN-LOW-7D-FREE';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    const cacheDirectory = path.join(temporaryDirectory, 'cache');
    fs.writeFileSync(
      tokenListPath,
      JSON.stringify([{ name: 'low-7d', token }]),
    );
    process.env.TDPM_RATELIMIT_CACHE_DIR = cacheDirectory;
    writeCache(cacheDirectory, token, {
      sevenDayUtilization: 0.97,
      sevenDayStatus: 'allowed_warning',
    });

    expect(
      new OauthTokenSelectForTriage(tokenListPath, () => NOW).selectToken(),
    ).toBe(token);
  });

  it('returns a token below the five-hour ratio threshold', () => {
    const token = 'TEST-TOKEN-LOW-5H-FREE';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    const cacheDirectory = path.join(temporaryDirectory, 'cache');
    fs.writeFileSync(
      tokenListPath,
      JSON.stringify([{ name: 'low-5h', token }]),
    );
    process.env.TDPM_RATELIMIT_CACHE_DIR = cacheDirectory;
    writeCache(cacheDirectory, token, { fiveHourUtilization: 0.7 });

    expect(
      new OauthTokenSelectForTriage(tokenListPath, () => NOW).selectToken(),
    ).toBe(token);
  });

  it.each([
    {
      name: 'subscription-disabled',
      cache: { subscriptionDisabledEpoch: NOW + HOUR },
    },
    { name: 'unified-rejected', cache: { unifiedStatus: 'rejected' } },
    { name: 'five-hour-rejected', cache: { fiveHourStatus: 'rejected' } },
    { name: 'fable-rejected', cache: { fableRejected: true } },
    {
      name: 'auth-blocked',
      cache: { authFailureBlockedUntilEpoch: NOW + HOUR },
    },
  ])('$name is never selected', ({ name, cache }) => {
    const excludedToken = `TEST-TOKEN-${name}`;
    const activeToken = `TEST-TOKEN-${name}-ACTIVE`;
    const tokenListPath = path.join(temporaryDirectory, `${name}.json`);
    const cacheDirectory = path.join(temporaryDirectory, `${name}-cache`);
    fs.writeFileSync(
      tokenListPath,
      JSON.stringify([
        { name: 'excluded', token: excludedToken },
        { name: 'active', token: activeToken },
      ]),
    );
    process.env.TDPM_RATELIMIT_CACHE_DIR = cacheDirectory;
    writeCache(cacheDirectory, excludedToken, cache);
    writeCache(cacheDirectory, activeToken);

    expect(
      new OauthTokenSelectForTriage(tokenListPath, () => NOW).selectToken(),
    ).toBe(activeToken);
  });

  it('selects the greatest five-hour free ratio, then the greatest seven-day free ratio', () => {
    const tokenListPath = path.join(temporaryDirectory, 'ranking.json');
    const cacheDirectory = path.join(temporaryDirectory, 'ranking-cache');
    const tokens = [
      { name: 'highest-7d-tiebreak', token: 'TEST-TOKEN-HIGHEST-7D' },
      { name: 'highest-5h', token: 'TEST-TOKEN-HIGHEST-5H' },
      { name: 'hard-excluded', token: 'TEST-TOKEN-HARD-EXCLUDED' },
      { name: 'lower-5h', token: 'TEST-TOKEN-LOWER-5H' },
    ];
    fs.writeFileSync(tokenListPath, JSON.stringify(tokens));
    process.env.TDPM_RATELIMIT_CACHE_DIR = cacheDirectory;
    writeCache(cacheDirectory, tokens[0].token, {
      fiveHourUtilization: 0.1,
      sevenDayUtilization: 0.1,
    });
    writeCache(cacheDirectory, tokens[1].token, {
      fiveHourUtilization: 0.1,
      sevenDayUtilization: 0.2,
    });
    writeCache(cacheDirectory, tokens[2].token, {
      fiveHourUtilization: 0,
      sevenDayUtilization: 0,
      fiveHourStatus: 'rejected',
    });
    writeCache(cacheDirectory, tokens[3].token, {
      fiveHourUtilization: 0.4,
      sevenDayUtilization: 0.1,
    });
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.999999);
    try {
      expect(
        new OauthTokenSelectForTriage(tokenListPath, () => NOW).selectToken(),
      ).toBe(tokens[0].token);
    } finally {
      random.mockRestore();
    }
  });

  it.each([
    {
      name: 'subscription-disabled',
      cache: { subscriptionDisabledEpoch: NOW + HOUR },
    },
    { name: 'unified-rejected', cache: { unifiedStatus: 'rejected' } },
    { name: 'five-hour-rejected', cache: { fiveHourStatus: 'rejected' } },
    { name: 'fable-rejected', cache: { fableRejected: true } },
    {
      name: 'auth-blocked',
      cache: { authFailureBlockedUntilEpoch: NOW + HOUR },
    },
  ])('throws when every token is $name', ({ name, cache }) => {
    const tokenListPath = path.join(
      temporaryDirectory,
      `${name}-excluded.json`,
    );
    const cacheDirectory = path.join(
      temporaryDirectory,
      `${name}-excluded-cache`,
    );
    const token = `TEST-TOKEN-ALL-${name.toUpperCase()}`;
    fs.writeFileSync(
      tokenListPath,
      JSON.stringify([{ name: 'excluded', token }]),
    );
    process.env.TDPM_RATELIMIT_CACHE_DIR = cacheDirectory;
    writeCache(cacheDirectory, token, cache);

    expect(() =>
      new OauthTokenSelectForTriage(tokenListPath, () => NOW).selectToken(),
    ).toThrow('no usable OAuth token for inbound triage');
  });

  it.each([
    { name: 'missing file', contents: null },
    { name: 'empty list', contents: '[]' },
  ])('$name throws without leaking token values', ({ contents }) => {
    const tokenA = 'TEST-TOKEN-A';
    const tokenB = 'TEST-TOKEN-B';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    if (contents !== null) fs.writeFileSync(tokenListPath, contents);
    let error: unknown;
    try {
      new OauthTokenSelectForTriage(
        tokenListPath,
        () => 1_800_000_000,
      ).selectToken();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).not.toContain(tokenA);
    expect(message).not.toContain(tokenB);
  });
});
