import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
  defaultConsoleAccessTokenReplacementRecordFilePath,
  isConsoleAccessTokenInReplacementGrace,
  loadConsoleAccessTokenReplacementRecord,
  saveConsoleAccessTokenReplacementRecord,
  sha256Hex,
  updateConsoleAccessTokenReplacementRecord,
} from './consoleAccessTokenReplacementRecord';

describe('sha256Hex', () => {
  it.each([
    [
      'test-current-token',
      '3e340455970104ef945eb13eb4584a2e8c6b984ead58b63c623aed56826e7e2d',
    ],
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ])('returns a lowercase SHA-256 digest for %j', (value, expected) => {
    expect(sha256Hex(value)).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(value)).toBe(expected);
  });
});

describe('updateConsoleAccessTokenReplacementRecord', () => {
  const now = new Date('2026-12-31T00:00:00.000Z');
  const currentToken = 'test-current-token';
  const previousToken = 'test-previous-token';

  it.each([
    {
      name: 'starts an empty record',
      record: { currentTokenSha256: null, replacedTokens: [] },
      token: currentToken,
      expected: {
        currentTokenSha256: sha256Hex(currentToken),
        replacedTokens: [],
      },
    },
    {
      name: 'records the replaced current token at startup',
      record: {
        currentTokenSha256: sha256Hex(previousToken),
        replacedTokens: [],
      },
      token: currentToken,
      expected: {
        currentTokenSha256: sha256Hex(currentToken),
        replacedTokens: [
          { tokenSha256: sha256Hex(previousToken), replacedAt: now },
        ],
      },
    },
  ])('$name', ({ record, token, expected }) => {
    expect(
      updateConsoleAccessTokenReplacementRecord({
        record,
        currentToken: token,
        now,
      }),
    ).toEqual(expected);
  });

  it('drops entries older than the grace period and removes a restored current hash', () => {
    const tokenA = 'test-token-a';
    const tokenB = 'test-token-b';
    const result = updateConsoleAccessTokenReplacementRecord({
      record: {
        currentTokenSha256: sha256Hex(tokenB),
        replacedTokens: [
          {
            tokenSha256: sha256Hex(tokenA),
            replacedAt: new Date(
              now.getTime() - CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
            ),
          },
          {
            tokenSha256: sha256Hex('test-expired-token'),
            replacedAt: new Date(
              now.getTime() - CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS - 1,
            ),
          },
        ],
      },
      currentToken: tokenA,
      now,
    });

    expect(result).toEqual({
      currentTokenSha256: sha256Hex(tokenA),
      replacedTokens: [{ tokenSha256: sha256Hex(tokenB), replacedAt: now }],
    });
  });
});

describe('isConsoleAccessTokenInReplacementGrace', () => {
  const now = new Date('2026-12-31T00:00:00.000Z');
  const tokenSha256 = sha256Hex('test-previous-token');
  const record = {
    currentTokenSha256: sha256Hex('test-current-token'),
    replacedTokens: [
      {
        tokenSha256,
        replacedAt: new Date(
          now.getTime() - CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
        ),
      },
    ],
  };

  it.each([
    [0, true],
    [CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS, true],
    [CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS + 1, false],
    [-1, false],
  ])('returns %s for an age of %s milliseconds', (age, expected) => {
    expect(
      isConsoleAccessTokenInReplacementGrace({
        record,
        presentedTokenSha256: tokenSha256,
        now: new Date(
          now.getTime() - CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS + age,
        ),
      }),
    ).toBe(expected);
  });
});

describe('loadConsoleAccessTokenReplacementRecord', () => {
  let directory: string;
  const now = new Date('2026-12-31T00:00:00.000Z');
  const validRecord = {
    currentTokenSha256: sha256Hex('test-current-token'),
    replacedTokens: [
      {
        tokenSha256: sha256Hex('test-previous-token'),
        replacedAt: '2026-12-30T00:00:00.000Z',
      },
    ],
  };

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('falls back to a valid backup after a corrupt main file and reports the main error', () => {
    const filePath = path.join(directory, 'record.json');
    fs.writeFileSync(filePath, '{');
    fs.writeFileSync(`${filePath}.bak`, JSON.stringify(validRecord));
    const reportError = jest.fn();

    expect(
      loadConsoleAccessTokenReplacementRecord({ filePath, now, reportError }),
    ).toEqual({
      currentTokenSha256: validRecord.currentTokenSha256,
      replacedTokens: [
        {
          tokenSha256: validRecord.replacedTokens[0].tokenSha256,
          replacedAt: new Date(validRecord.replacedTokens[0].replacedAt),
        },
      ],
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing main and backup files', () => undefined],
    [
      'invalid backup JSON',
      (filePath: string) => fs.writeFileSync(`${filePath}.bak`, '{'),
    ],
    [
      'wrong-shaped main and backup files',
      (filePath: string) => {
        fs.writeFileSync(
          filePath,
          JSON.stringify({
            currentTokenSha256: 'not-a-digest',
            replacedTokens: [],
          }),
        );
        fs.writeFileSync(
          `${filePath}.bak`,
          JSON.stringify({
            currentTokenSha256: null,
            replacedTokens: [
              {
                tokenSha256: 'not-a-digest',
                replacedAt: '2026-12-30T00:00:00.000Z',
              },
            ],
          }),
        );
      },
    ],
  ])(
    'returns an empty record and reports both failures when %s',
    (_name, prepare) => {
      const filePath = path.join(directory, 'record.json');
      prepare(filePath);
      const reportError = jest.fn();

      expect(
        loadConsoleAccessTokenReplacementRecord({ filePath, now, reportError }),
      ).toEqual({ currentTokenSha256: null, replacedTokens: [] });
      expect(reportError).toHaveBeenCalledTimes(2);
    },
  );

  it('drops records older than seven days while loading', () => {
    const filePath = path.join(directory, 'record.json');
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        ...validRecord,
        replacedTokens: [
          validRecord.replacedTokens[0],
          {
            tokenSha256: sha256Hex('test-old-token'),
            replacedAt: new Date(
              now.getTime() - CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS - 1,
            ).toISOString(),
          },
        ],
      }),
    );

    expect(
      loadConsoleAccessTokenReplacementRecord({
        filePath,
        now,
        reportError: jest.fn(),
      }).replacedTokens,
    ).toHaveLength(1);
  });
});

describe('saveConsoleAccessTokenReplacementRecord', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-save-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('writes mode 600 JSON without any token value', () => {
    const filePath = path.join(directory, 'record.json');
    const record = {
      currentTokenSha256: sha256Hex('test-current-token'),
      replacedTokens: [
        {
          tokenSha256: sha256Hex('test-previous-token'),
          replacedAt: new Date('2026-12-30T00:00:00.000Z'),
        },
      ],
    };

    expect(
      saveConsoleAccessTokenReplacementRecord({
        filePath,
        record,
        reportError: jest.fn(),
      }),
    ).toBe(true);
    expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain(
      'test-current-token',
    );
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain(
      'test-previous-token',
    );
  });

  it('copies the existing record to the backup before replacing it', () => {
    const filePath = path.join(directory, 'record.json');
    fs.writeFileSync(
      filePath,
      JSON.stringify({ currentTokenSha256: null, replacedTokens: [] }),
    );

    expect(
      saveConsoleAccessTokenReplacementRecord({
        filePath,
        record: {
          currentTokenSha256: sha256Hex('test-current-token'),
          replacedTokens: [],
        },
        reportError: jest.fn(),
      }),
    ).toBe(true);
    expect(fs.existsSync(`${filePath}.bak`)).toBe(true);
  });

  it('reports a write failure and returns false without throwing', () => {
    const filePath = path.join(directory, 'unwritable-directory');
    fs.mkdirSync(filePath);
    const reportError = jest.fn();

    const result = saveConsoleAccessTokenReplacementRecord({
      filePath,
      record: { currentTokenSha256: null, replacedTokens: [] },
      reportError,
    });
    expect(result).toBe(false);
    expect(reportError).toHaveBeenCalled();
  });
});

describe('defaultConsoleAccessTokenReplacementRecordFilePath', () => {
  it.each([
    [
      { XDG_STATE_HOME: '/state' },
      '/state/github-issue-tower-defence-management/console-access-token-replacement-record.json',
    ],
    [
      { XDG_STATE_HOME: '' },
      '/home/test/.local/state/github-issue-tower-defence-management/console-access-token-replacement-record.json',
    ],
    [
      {},
      '/home/test/.local/state/github-issue-tower-defence-management/console-access-token-replacement-record.json',
    ],
  ])('selects the state path for %j', (env, expected) => {
    expect(
      defaultConsoleAccessTokenReplacementRecordFilePath({
        env,
        homeDirectory: '/home/test',
      }),
    ).toBe(expected);
  });
});
