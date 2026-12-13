import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hashToken } from '../proxy/RateLimitCache';
import { OauthTokenSelectForTriage } from './OauthTokenSelectForTriage';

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
