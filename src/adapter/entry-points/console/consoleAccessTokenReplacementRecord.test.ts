import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
  defaultConsoleAccessTokenReplacementRecordBackupFilePath,
  defaultConsoleAccessTokenReplacementRecordFilePath,
  isConsoleAccessTokenInReplacementGrace,
  loadConsoleAccessTokenReplacementRecord,
  saveConsoleAccessTokenReplacementRecord,
  sha256Hex,
  updateConsoleAccessTokenReplacementRecord,
  applyConsoleAccessTokenReplacementRecordAtStartup,
  createConsoleAccessTokenReplacementStore,
  createConsoleAccessTokenReplacementStoreAtStartup,
  loadConsoleAccessTokenReplacementRecordAtStartup,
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
        replacedAt: new Date('2026-12-30T00:00:00.000Z'),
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

  it('loads a replaced token from the mirror after the main record and backup are corrupt', () => {
    const mainDirectory = path.join(directory, 'main');
    const mirrorDirectory = path.join(directory, 'mirror');
    const filePath = path.join(mainDirectory, 'record.json');
    const mirrorFilePath = path.join(mirrorDirectory, 'record.json');
    const reportError = jest.fn();
    saveConsoleAccessTokenReplacementRecord({
      filePath: mirrorFilePath,
      record: {
        currentTokenSha256: validRecord.currentTokenSha256,
        replacedTokens: [
          {
            tokenSha256: validRecord.replacedTokens[0].tokenSha256,
            replacedAt: validRecord.replacedTokens[0].replacedAt,
          },
        ],
      },
      reportError,
    });
    fs.mkdirSync(mainDirectory, { recursive: true });
    fs.writeFileSync(filePath, '{');
    fs.writeFileSync(`${filePath}.bak`, '{');

    const store = createConsoleAccessTokenReplacementStoreAtStartup({
      filePath,
      mirrorFilePath,
      currentToken: 'test-current-token',
      now,
      clock: () => now,
      reportError,
    });

    expect(store.snapshot().replacedTokens).toEqual([
      expect.objectContaining({
        tokenSha256: sha256Hex('test-previous-token'),
      }),
    ]);
  });

  it('loads a replaced token from the mirror after the main record directory is removed', () => {
    const mainDirectory = path.join(directory, 'main');
    const mirrorDirectory = path.join(directory, 'mirror');
    const filePath = path.join(mainDirectory, 'record.json');
    const mirrorFilePath = path.join(mirrorDirectory, 'record.json');
    const reportError = jest.fn();
    saveConsoleAccessTokenReplacementRecord({
      filePath: mirrorFilePath,
      record: {
        currentTokenSha256: validRecord.currentTokenSha256,
        replacedTokens: [
          {
            tokenSha256: validRecord.replacedTokens[0].tokenSha256,
            replacedAt: validRecord.replacedTokens[0].replacedAt,
          },
        ],
      },
      reportError,
    });
    fs.mkdirSync(mainDirectory, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(validRecord));
    fs.writeFileSync(`${filePath}.bak`, JSON.stringify(validRecord));
    fs.rmSync(mainDirectory, { recursive: true, force: true });

    const store = createConsoleAccessTokenReplacementStoreAtStartup({
      filePath,
      mirrorFilePath,
      currentToken: 'test-current-token',
      now,
      clock: () => now,
      reportError,
    });

    expect(store.snapshot().replacedTokens).toEqual([
      expect.objectContaining({
        tokenSha256: sha256Hex('test-previous-token'),
      }),
    ]);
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

  it('writes a mode 600 mirror without either token value', () => {
    const filePath = path.join(directory, 'main', 'record.json');
    const mirrorFilePath = path.join(directory, 'mirror', 'record.json');
    const reportError = jest.fn();
    expect(
      saveConsoleAccessTokenReplacementRecord({
        filePath,
        mirrorFilePath,
        record: {
          currentTokenSha256: sha256Hex('test-current-token'),
          replacedTokens: [
            {
              tokenSha256: sha256Hex('test-previous-token'),
              replacedAt: new Date('2026-12-30T00:00:00.000Z'),
            },
          ],
        },
        reportError,
      }),
    ).toBe(true);
    expect(fs.statSync(mirrorFilePath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(mirrorFilePath, 'utf8')).not.toContain(
      'test-current-token',
    );
    expect(fs.readFileSync(mirrorFilePath, 'utf8')).not.toContain(
      'test-previous-token',
    );
  });

  it('writes the main record when the mirror directory cannot be written', () => {
    const filePath = path.join(directory, 'main', 'record.json');
    const mirrorParent = path.join(directory, 'mirror-parent');
    fs.writeFileSync(mirrorParent, 'not a directory');
    const reportError = jest.fn();

    expect(
      saveConsoleAccessTokenReplacementRecord({
        filePath,
        mirrorFilePath: path.join(mirrorParent, 'record.json'),
        record: { currentTokenSha256: null, replacedTokens: [] },
        reportError,
      }),
    ).toBe(false);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(reportError).toHaveBeenCalled();
  });

  it('writes the mirror when the main record cannot be written', () => {
    const mainParent = path.join(directory, 'main-parent');
    const mirrorFilePath = path.join(directory, 'mirror', 'record.json');
    fs.writeFileSync(mainParent, 'not a directory');
    const reportError = jest.fn();

    expect(
      saveConsoleAccessTokenReplacementRecord({
        filePath: path.join(mainParent, 'record.json'),
        mirrorFilePath,
        record: { currentTokenSha256: null, replacedTokens: [] },
        reportError,
      }),
    ).toBe(false);
    expect(fs.existsSync(mirrorFilePath)).toBe(true);
    expect(reportError).toHaveBeenCalled();
  });
});

describe('applyConsoleAccessTokenReplacementRecordAtStartup', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-startup-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('writes a mode 600 record without the token value on first start', () => {
    const filePath = path.join(directory, 'record.json');
    const currentToken = 'startup-current-token';

    expect(
      applyConsoleAccessTokenReplacementRecordAtStartup({
        filePath,
        currentToken,
        now: new Date('2026-12-31T00:00:00.000Z'),
        reportError: jest.fn(),
      }),
    ).toEqual({
      currentTokenSha256: sha256Hex(currentToken),
      replacedTokens: [],
    });
    expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain(currentToken);
  });

  it('records the old token and keeps it in grace for seven days after a change', () => {
    const filePath = path.join(directory, 'record.json');
    const firstNow = new Date('2026-12-31T00:00:00.000Z');
    const secondNow = new Date('2027-01-01T00:00:00.000Z');
    const oldToken = 'startup-old-token';
    const currentToken = 'startup-new-token';

    applyConsoleAccessTokenReplacementRecordAtStartup({
      filePath,
      currentToken: oldToken,
      now: firstNow,
      reportError: jest.fn(),
    });
    const record = applyConsoleAccessTokenReplacementRecordAtStartup({
      filePath,
      currentToken,
      now: secondNow,
      reportError: jest.fn(),
    });

    expect(record.replacedTokens).toEqual([
      { tokenSha256: sha256Hex(oldToken), replacedAt: secondNow },
    ]);
    expect(
      isConsoleAccessTokenInReplacementGrace({
        record,
        presentedTokenSha256: sha256Hex(oldToken),
        now: new Date(secondNow.getTime() + 24 * 60 * 60 * 1000),
      }),
    ).toBe(true);
    expect(
      isConsoleAccessTokenInReplacementGrace({
        record,
        presentedTokenSha256: sha256Hex(oldToken),
        now: new Date(secondNow.getTime() + 8 * 24 * 60 * 60 * 1000),
      }),
    ).toBe(false);
  });

  it('keeps both old and current token values out of the record file', () => {
    const filePath = path.join(directory, 'record.json');
    const oldToken = 'startup-file-old-token';
    const currentToken = 'startup-file-current-token';

    applyConsoleAccessTokenReplacementRecordAtStartup({
      filePath,
      currentToken: oldToken,
      now: new Date('2026-12-31T00:00:00.000Z'),
      reportError: jest.fn(),
    });
    applyConsoleAccessTokenReplacementRecordAtStartup({
      filePath,
      currentToken,
      now: new Date('2027-01-01T00:00:00.000Z'),
      reportError: jest.fn(),
    });

    const contents = fs.readFileSync(filePath, 'utf8');
    expect(contents).not.toContain(oldToken);
    expect(contents).not.toContain(currentToken);
  });
});

describe('defaultConsoleAccessTokenReplacementRecordFilePath', () => {
  const configFilePath = '/home/test/config.yml';
  const port = 9980;

  it.each([
    [{ XDG_STATE_HOME: '/state' }, '/state'],
    [{ XDG_STATE_HOME: '' }, '/home/test/.local/state'],
    [{}, '/home/test/.local/state'],
  ])('selects the state path for %j', (env, expected) => {
    expect(
      defaultConsoleAccessTokenReplacementRecordFilePath({
        env,
        homeDirectory: '/home/test',
        configFilePath,
        port,
      }),
    ).toBe(
      path.join(
        expected,
        'github-issue-tower-defence-management',
        `console-access-token-replacement-record-${sha256Hex(
          `${configFilePath}\n${port}`,
        ).slice(0, 16)}.json`,
      ),
    );
  });

  it('returns the same path for the same inputs across calls', () => {
    const input = {
      env: { XDG_STATE_HOME: '/state' },
      homeDirectory: '/home/test',
      configFilePath,
      port,
    };
    expect(defaultConsoleAccessTokenReplacementRecordFilePath(input)).toBe(
      defaultConsoleAccessTokenReplacementRecordFilePath(input),
    );
  });

  it.each([
    [{ XDG_DATA_HOME: '/data' }, '/data'],
    [{ XDG_DATA_HOME: '  ' }, '/home/test/.local/share'],
    [{}, '/home/test/.local/share'],
  ])('selects the backup data path for %j', (env, expected) => {
    const input = {
      env,
      homeDirectory: '/home/test',
      configFilePath,
      port,
    };
    expect(
      defaultConsoleAccessTokenReplacementRecordBackupFilePath(input),
    ).toBe(
      path.join(
        expected,
        'github-issue-tower-defence-management',
        path.basename(
          defaultConsoleAccessTokenReplacementRecordFilePath(input),
        ),
      ),
    );
  });

  it.each([
    { configFilePath, port: port + 1 },
    { configFilePath: '/home/test/other-config.yml', port },
  ])('returns a different path when the instance identity changes', (input) => {
    const basePath = defaultConsoleAccessTokenReplacementRecordFilePath({
      env: {},
      homeDirectory: '/home/test',
      configFilePath,
      port,
    });
    expect(
      defaultConsoleAccessTokenReplacementRecordFilePath({
        env: {},
        homeDirectory: '/home/test',
        ...input,
      }),
    ).not.toBe(basePath);
  });

  it('does not load a record saved at another instance path', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-instance-'),
    );
    try {
      const firstPath = defaultConsoleAccessTokenReplacementRecordFilePath({
        env: { XDG_STATE_HOME: directory },
        homeDirectory: '/home/test',
        configFilePath,
        port,
      });
      const secondPath = defaultConsoleAccessTokenReplacementRecordFilePath({
        env: { XDG_STATE_HOME: directory },
        homeDirectory: '/home/test',
        configFilePath,
        port: port + 1,
      });
      const record = {
        currentTokenSha256: sha256Hex('instance-token'),
        replacedTokens: [],
      };
      saveConsoleAccessTokenReplacementRecord({
        filePath: firstPath,
        record,
        reportError: jest.fn(),
      });
      expect(
        loadConsoleAccessTokenReplacementRecord({
          filePath: secondPath,
          now: new Date('2026-12-31T00:00:00.000Z'),
          reportError: jest.fn(),
        }),
      ).toEqual({ currentTokenSha256: null, replacedTokens: [] });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

const dayMilliseconds = 24 * 60 * 60 * 1000;

describe('replacement grace uses the later of replacement and last acceptance', () => {
  const now = new Date('2026-12-31T00:00:00.000Z');
  const daysBefore = (days: number): Date =>
    new Date(now.getTime() - days * dayMilliseconds);
  const tokenSha256 = sha256Hex('grace-token');

  it.each([
    {
      name: 'replaced 8 days ago and accepted 1 day ago',
      replacedAt: daysBefore(8),
      lastAcceptedAt: daysBefore(1),
      expected: true,
    },
    {
      name: 'replaced 1 day ago and never accepted',
      replacedAt: daysBefore(1),
      lastAcceptedAt: undefined,
      expected: true,
    },
    {
      name: 'replaced 8 days ago and never accepted',
      replacedAt: daysBefore(8),
      lastAcceptedAt: undefined,
      expected: false,
    },
    {
      name: 'replaced 8 days ago and last accepted 8 days ago',
      replacedAt: daysBefore(8),
      lastAcceptedAt: daysBefore(8),
      expected: false,
    },
  ])(
    'returns $expected for $name',
    ({ replacedAt, lastAcceptedAt, expected }) => {
      expect(
        isConsoleAccessTokenInReplacementGrace({
          record: {
            currentTokenSha256: null,
            replacedTokens: [{ tokenSha256, replacedAt, lastAcceptedAt }],
          },
          presentedTokenSha256: tokenSha256,
          now,
        }),
      ).toBe(expected);
    },
  );

  it('keeps an entry used within seven days even when it was replaced eight days ago', () => {
    const lastAcceptedAt = daysBefore(1);
    expect(
      updateConsoleAccessTokenReplacementRecord({
        record: {
          currentTokenSha256: sha256Hex('new-current'),
          replacedTokens: [
            { tokenSha256, replacedAt: daysBefore(8), lastAcceptedAt },
          ],
        },
        currentToken: 'new-current',
        now,
      }).replacedTokens,
    ).toEqual([{ tokenSha256, replacedAt: daysBefore(8), lastAcceptedAt }]);
  });

  it('does not record or keep a revoked token', () => {
    const revokedToken = 'revoked-previous';
    expect(
      updateConsoleAccessTokenReplacementRecord({
        record: {
          currentTokenSha256: sha256Hex(revokedToken),
          replacedTokens: [],
        },
        currentToken: 'new-current',
        now,
        revokedTokenSha256s: [sha256Hex(revokedToken)],
      }).replacedTokens,
    ).toEqual([]);
  });
});

type SavedReplacementRecord = {
  currentTokenSha256: string | null;
  replacedTokens: Array<{ tokenSha256: string; lastAcceptedAt: string | null }>;
};

const isSavedReplacementRecord = (
  value: unknown,
): value is SavedReplacementRecord =>
  typeof value === 'object' &&
  value !== null &&
  'replacedTokens' in value &&
  'currentTokenSha256' in value &&
  Array.isArray(value.replacedTokens) &&
  value.replacedTokens.every(
    (entry: unknown) =>
      typeof entry === 'object' &&
      entry !== null &&
      'tokenSha256' in entry &&
      typeof entry.tokenSha256 === 'string' &&
      'lastAcceptedAt' in entry &&
      (typeof entry.lastAcceptedAt === 'string' ||
        entry.lastAcceptedAt === null),
  );

const readSavedRecord = (filePath: string): SavedReplacementRecord => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isSavedReplacementRecord(parsed)) {
    throw new Error('unexpected saved record shape');
  }
  return parsed;
};

describe('replacement record file keeps last accepted time', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-last-accepted-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('writes lastAcceptedAt as an ISO string or null and reads it back', () => {
    const filePath = path.join(directory, 'record.json');
    const acceptedAt = new Date('2026-12-30T12:00:00.000Z');
    const replacedAt = new Date('2026-12-20T00:00:00.000Z');
    const record = {
      currentTokenSha256: sha256Hex('current'),
      replacedTokens: [
        {
          tokenSha256: sha256Hex('used'),
          replacedAt,
          lastAcceptedAt: acceptedAt,
        },
        {
          tokenSha256: sha256Hex('unused'),
          replacedAt: new Date('2026-12-30T00:00:00.000Z'),
          lastAcceptedAt: undefined,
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
    expect(
      readSavedRecord(filePath).replacedTokens.map(
        (entry) => entry.lastAcceptedAt,
      ),
    ).toEqual(['2026-12-30T12:00:00.000Z', null]);
    expect(
      loadConsoleAccessTokenReplacementRecord({
        filePath,
        now: new Date('2026-12-31T00:00:00.000Z'),
        reportError: jest.fn(),
      }).replacedTokens,
    ).toEqual(record.replacedTokens);
  });
});

describe('createConsoleAccessTokenReplacementStore', () => {
  let directory: string;
  let clock: Date;
  const readSavedLastAcceptedAt = (filePath: string, token: string): unknown =>
    readSavedRecord(filePath).replacedTokens.find(
      (entry) => entry.tokenSha256 === sha256Hex(token),
    )?.lastAcceptedAt;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-store-'),
    );
    clock = new Date('2026-12-31T00:00:00.000Z');
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const createStore = (filePath: string, reportError = jest.fn()) =>
    createConsoleAccessTokenReplacementStore({
      filePath,
      record: {
        currentTokenSha256: sha256Hex('current'),
        replacedTokens: [{ tokenSha256: sha256Hex('old'), replacedAt: clock }],
      },
      now: () => clock,
      reportError,
    });

  it('writes the first acceptance of a token at once', () => {
    const filePath = path.join(directory, 'record.json');
    const store = createStore(filePath);
    store.recordAcceptance(sha256Hex('old'));
    expect(readSavedLastAcceptedAt(filePath, 'old')).toBe(clock.toISOString());
  });

  it('updates memory on every acceptance but writes a token at most once an hour', () => {
    const filePath = path.join(directory, 'record.json');
    const store = createStore(filePath);
    store.recordAcceptance(sha256Hex('old'));
    clock = new Date(clock.getTime() + 30 * 60 * 1000);
    store.recordAcceptance(sha256Hex('old'));
    expect(
      store
        .snapshot()
        .replacedTokens.find((entry) => entry.tokenSha256 === sha256Hex('old'))
        ?.lastAcceptedAt,
    ).toEqual(clock);
    expect(readSavedLastAcceptedAt(filePath, 'old')).toBe(
      new Date(clock.getTime() - 30 * 60 * 1000).toISOString(),
    );
    clock = new Date(clock.getTime() + 31 * 60 * 1000);
    store.recordAcceptance(sha256Hex('old'));
    expect(readSavedLastAcceptedAt(filePath, 'old')).toBe(clock.toISOString());
  });

  it('adds a token that is not in the record with its acceptance time as replacedAt', () => {
    const filePath = path.join(directory, 'record.json');
    const store = createStore(filePath);
    store.recordAcceptance(sha256Hex('configured-previous'));
    expect(
      store
        .snapshot()
        .replacedTokens.find(
          (entry) => entry.tokenSha256 === sha256Hex('configured-previous'),
        ),
    ).toEqual({
      tokenSha256: sha256Hex('configured-previous'),
      replacedAt: clock,
      lastAcceptedAt: clock,
    });
  });

  it('reports a write failure and keeps serving from memory', () => {
    const blocker = path.join(directory, 'blocker');
    fs.writeFileSync(blocker, 'not a directory');
    const reportError = jest.fn();
    const store = createStore(path.join(blocker, 'record.json'), reportError);
    expect(() => store.recordAcceptance(sha256Hex('old'))).not.toThrow();
    expect(reportError).toHaveBeenCalled();
    expect(
      store
        .snapshot()
        .replacedTokens.find((entry) => entry.tokenSha256 === sha256Hex('old'))
        ?.lastAcceptedAt,
    ).toEqual(clock);
  });
});

describe('startup keeps in-memory acceptance and applies revocations', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-merge-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('keeps a later in-memory lastAcceptedAt than the saved one', () => {
    const filePath = path.join(directory, 'record.json');
    const now = new Date('2026-12-31T06:00:00.000Z');
    const replacedAt = new Date('2026-12-30T00:00:00.000Z');
    saveConsoleAccessTokenReplacementRecord({
      filePath,
      record: {
        currentTokenSha256: sha256Hex('startup-current'),
        replacedTokens: [
          {
            tokenSha256: sha256Hex('kept'),
            replacedAt,
            lastAcceptedAt: new Date('2026-12-30T01:00:00.000Z'),
          },
        ],
      },
      reportError: jest.fn(),
    });
    const record = applyConsoleAccessTokenReplacementRecordAtStartup({
      filePath,
      currentToken: 'startup-current',
      now,
      reportError: jest.fn(),
      inMemoryRecord: {
        currentTokenSha256: sha256Hex('startup-current'),
        replacedTokens: [
          {
            tokenSha256: sha256Hex('kept'),
            replacedAt,
            lastAcceptedAt: new Date('2026-12-31T05:00:00.000Z'),
          },
        ],
      },
    });
    expect(record.replacedTokens).toEqual([
      {
        tokenSha256: sha256Hex('kept'),
        replacedAt,
        lastAcceptedAt: new Date('2026-12-31T05:00:00.000Z'),
      },
    ]);
  });

  it('drops a revoked digest at startup even when it is in the saved record', () => {
    const filePath = path.join(directory, 'record.json');
    const now = new Date('2026-12-31T00:00:00.000Z');
    saveConsoleAccessTokenReplacementRecord({
      filePath,
      record: {
        currentTokenSha256: sha256Hex('startup-current'),
        replacedTokens: [
          { tokenSha256: sha256Hex('revoked'), replacedAt: now },
        ],
      },
      reportError: jest.fn(),
    });
    expect(
      applyConsoleAccessTokenReplacementRecordAtStartup({
        filePath,
        currentToken: 'startup-current',
        now,
        reportError: jest.fn(),
        revokedTokenSha256s: [sha256Hex('revoked')],
      }).replacedTokens,
    ).toEqual([]);
  });
});

describe('replacement store drops entries unused for seven days while running', () => {
  let directory: string;
  let clock: Date;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-prune-'),
    );
    clock = new Date('2026-12-31T00:00:00.000Z');
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('removes an entry from the snapshot once it is unused for seven days', () => {
    const store = createConsoleAccessTokenReplacementStore({
      filePath: path.join(directory, 'record.json'),
      record: {
        currentTokenSha256: sha256Hex('current'),
        replacedTokens: [{ tokenSha256: sha256Hex('old'), replacedAt: clock }],
      },
      now: () => clock,
      reportError: jest.fn(),
    });
    clock = new Date(clock.getTime() + 8 * 24 * 60 * 60 * 1000);
    expect(store.snapshot().replacedTokens).toEqual([]);
  });
});

describe('createConsoleAccessTokenReplacementStoreAtStartup', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-startup-store-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('loads the saved record, drops revoked digests, and writes the first acceptance at once', () => {
    const filePath = path.join(directory, 'record.json');
    const startupTime = new Date('2026-12-31T06:00:00.000Z');
    const acceptedAt = new Date('2026-12-31T05:00:00.000Z');
    saveConsoleAccessTokenReplacementRecord({
      filePath,
      record: {
        currentTokenSha256: sha256Hex('startup-old'),
        replacedTokens: [
          {
            tokenSha256: sha256Hex('kept'),
            replacedAt: new Date('2026-12-20T00:00:00.000Z'),
            lastAcceptedAt: acceptedAt,
          },
          {
            tokenSha256: sha256Hex('revoked'),
            replacedAt: startupTime,
          },
        ],
      },
      reportError: jest.fn(),
    });
    const store = createConsoleAccessTokenReplacementStoreAtStartup({
      filePath,
      currentToken: 'startup-current',
      now: startupTime,
      clock: () => startupTime,
      reportError: jest.fn(),
      revokedTokenSha256s: [sha256Hex('revoked')],
    });
    expect(store.snapshot()).toEqual({
      currentTokenSha256: sha256Hex('startup-current'),
      replacedTokens: [
        {
          tokenSha256: sha256Hex('kept'),
          replacedAt: new Date('2026-12-20T00:00:00.000Z'),
          lastAcceptedAt: acceptedAt,
        },
        {
          tokenSha256: sha256Hex('startup-old'),
          replacedAt: startupTime,
        },
      ],
    });
    store.recordAcceptance(sha256Hex('kept'));
    const saved = readSavedRecord(filePath);
    expect(
      saved.replacedTokens.find(
        (entry) => entry.tokenSha256 === sha256Hex('kept'),
      )?.lastAcceptedAt,
    ).toBe(startupTime.toISOString());
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain('startup-current');
  });

  it('writes each acceptance to the mirror while applying the one-hour throttle', () => {
    const filePath = path.join(directory, 'main', 'record.json');
    const mirrorFilePath = path.join(directory, 'mirror', 'record.json');
    const startupTime = new Date('2026-12-31T06:00:00.000Z');
    const store = createConsoleAccessTokenReplacementStoreAtStartup({
      filePath,
      mirrorFilePath,
      currentToken: 'startup-current',
      now: startupTime,
      clock: () => startupTime,
      reportError: jest.fn(),
    });

    store.recordAcceptance(sha256Hex('startup-old'));

    expect(readSavedRecord(filePath)).toEqual(readSavedRecord(mirrorFilePath));
    expect(readSavedRecord(mirrorFilePath).replacedTokens).toEqual([
      expect.objectContaining({ tokenSha256: sha256Hex('startup-old') }),
    ]);
  });
});

describe('saveConsoleAccessTokenReplacementRecord keeps a valid previous generation', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-backup-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('does not copy an unreadable main file over a valid backup', () => {
    const filePath = path.join(directory, 'record.json');
    const reportError = jest.fn();
    const firstRecord = {
      currentTokenSha256: sha256Hex('backup-first'),
      replacedTokens: [],
    };
    saveConsoleAccessTokenReplacementRecord({
      filePath,
      record: firstRecord,
      reportError,
    });
    saveConsoleAccessTokenReplacementRecord({
      filePath,
      record: {
        currentTokenSha256: sha256Hex('backup-second'),
        replacedTokens: [],
      },
      reportError,
    });
    fs.writeFileSync(filePath, 'corrupt main file');
    saveConsoleAccessTokenReplacementRecord({
      filePath,
      record: {
        currentTokenSha256: sha256Hex('backup-third'),
        replacedTokens: [],
      },
      reportError,
    });
    expect(readSavedRecord(`${filePath}.bak`).currentTokenSha256).toBe(
      sha256Hex('backup-first'),
    );
  });
});

describe('record recovery inherits the replaced tokens from a sibling record file', () => {
  const currentToken = 'recovery-current-token';
  const previousToken = 'recovery-previous-token';
  const startupTime = new Date('2026-12-31T06:00:00.000Z');
  let directory: string;
  let infoLines: string[];
  let errorLines: string[];

  const siblingName = (port: number): string =>
    `console-access-token-replacement-record-${sha256Hex(String(port)).slice(0, 16)}.json`;

  const writeSibling = (name: string, currentTokenValue: string): void => {
    saveConsoleAccessTokenReplacementRecord({
      filePath: path.join(directory, name),
      record: {
        currentTokenSha256: sha256Hex(currentTokenValue),
        replacedTokens: [
          {
            tokenSha256: sha256Hex(previousToken),
            replacedAt: new Date('2026-12-30T00:00:00.000Z'),
            lastAcceptedAt: new Date('2026-12-31T05:00:00.000Z'),
          },
        ],
      },
      reportError: (message) => errorLines.push(message),
    });
  };

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-inherit-'),
    );
    infoLines = [];
    errorLines = [];
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('inherits the previous tokens when the own record and its backup are absent and a sibling has the same current token', () => {
    writeSibling(siblingName(3000), currentToken);
    const ownPath = path.join(directory, siblingName(3001));

    const record = loadConsoleAccessTokenReplacementRecordAtStartup({
      filePath: ownPath,
      currentToken,
      now: startupTime,
      reportError: (message) => errorLines.push(message),
      reportInfo: (message) => infoLines.push(message),
    });

    expect(record.currentTokenSha256).toBe(sha256Hex(currentToken));
    expect(record.replacedTokens.map((entry) => entry.tokenSha256)).toEqual([
      sha256Hex(previousToken),
    ]);
    expect(errorLines).toEqual([]);
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain(siblingName(3000));
    expect(infoLines[0]).not.toContain(currentToken);
    expect(infoLines[0]).not.toContain(sha256Hex(currentToken));
  });

  it('does not inherit from a sibling whose current token differs and starts with an empty record', () => {
    writeSibling(siblingName(3000), 'another-current-token');

    const record = loadConsoleAccessTokenReplacementRecordAtStartup({
      filePath: path.join(directory, siblingName(3001)),
      currentToken,
      now: startupTime,
      reportError: (message) => errorLines.push(message),
      reportInfo: (message) => infoLines.push(message),
    });

    expect(record).toEqual({ currentTokenSha256: null, replacedTokens: [] });
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain('started with an empty record');
    expect(infoLines[0]).toContain(siblingName(3001));
    expect(errorLines).toEqual([]);
  });

  it('reads only the own record when it exists and does not inherit from siblings', () => {
    writeSibling(siblingName(3000), currentToken);
    const ownPath = path.join(directory, siblingName(3001));
    saveConsoleAccessTokenReplacementRecord({
      filePath: ownPath,
      record: { currentTokenSha256: null, replacedTokens: [] },
      reportError: (message) => errorLines.push(message),
    });

    const record = loadConsoleAccessTokenReplacementRecordAtStartup({
      filePath: ownPath,
      currentToken,
      now: startupTime,
      reportError: (message) => errorLines.push(message),
      reportInfo: (message) => infoLines.push(message),
    });

    expect(record.replacedTokens).toEqual([]);
    expect(infoLines).toEqual([]);
  });

  it('keeps a previous token across a port change at startup', () => {
    writeSibling(siblingName(3000), currentToken);
    const ownPath = path.join(directory, siblingName(3001));

    const record = applyConsoleAccessTokenReplacementRecordAtStartup({
      filePath: ownPath,
      currentToken,
      now: startupTime,
      reportError: (message) => errorLines.push(message),
    });

    expect(record.replacedTokens.map((entry) => entry.tokenSha256)).toContain(
      sha256Hex(previousToken),
    );
    expect(fs.existsSync(ownPath)).toBe(true);
  });

  it('starts with an empty record when the record directory does not exist yet', () => {
    const missingDirectory = path.join(directory, 'not-yet-created');

    const record = loadConsoleAccessTokenReplacementRecordAtStartup({
      filePath: path.join(missingDirectory, siblingName(3001)),
      currentToken,
      now: startupTime,
      reportError: (message) => errorLines.push(message),
      reportInfo: (message) => infoLines.push(message),
    });

    expect(record).toEqual({ currentTokenSha256: null, replacedTokens: [] });
    expect(errorLines).toEqual([]);
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain('started with an empty record');
  });

  it('starts with an empty record and reports errors when the own record and its backup are both corrupt', () => {
    const ownPath = path.join(directory, siblingName(3001));
    fs.writeFileSync(ownPath, '{not json', 'utf8');
    fs.writeFileSync(`${ownPath}.bak`, '{also not json', 'utf8');

    const record = loadConsoleAccessTokenReplacementRecordAtStartup({
      filePath: ownPath,
      currentToken,
      now: startupTime,
      reportError: (message) => errorLines.push(message),
      reportInfo: (message) => infoLines.push(message),
    });

    expect(record).toEqual({ currentTokenSha256: null, replacedTokens: [] });
    expect(errorLines.length).toBeGreaterThanOrEqual(2);
    expect(infoLines).toEqual([]);
  });

  it('starts empty and reports all errors when the main, backup, and mirror are corrupt', () => {
    const ownPath = path.join(directory, siblingName(3001));
    const mirrorDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-mirror-corrupt-'),
    );
    const mirrorPath = path.join(mirrorDirectory, siblingName(3001));
    try {
      fs.writeFileSync(ownPath, '{not json', 'utf8');
      fs.writeFileSync(`${ownPath}.bak`, '{also not json', 'utf8');
      fs.writeFileSync(mirrorPath, '{still not json', 'utf8');

      const record = loadConsoleAccessTokenReplacementRecordAtStartup({
        filePath: ownPath,
        mirrorFilePath: mirrorPath,
        currentToken,
        now: startupTime,
        reportError: (message) => errorLines.push(message),
        reportInfo: (message) => infoLines.push(message),
      });

      expect(record).toEqual({ currentTokenSha256: null, replacedTokens: [] });
      expect(errorLines.length).toBeGreaterThanOrEqual(3);
      expect(infoLines).toEqual([]);
    } finally {
      fs.rmSync(mirrorDirectory, { recursive: true, force: true });
    }
  });

  it('inherits a sibling record from the mirror directory', () => {
    const mirrorDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-access-token-record-mirror-inherit-'),
    );
    const ownPath = path.join(directory, siblingName(3001));
    const mirrorPath = path.join(mirrorDirectory, siblingName(3001));
    const siblingPath = path.join(mirrorDirectory, siblingName(3000));
    try {
      saveConsoleAccessTokenReplacementRecord({
        filePath: siblingPath,
        record: {
          currentTokenSha256: sha256Hex(currentToken),
          replacedTokens: [
            {
              tokenSha256: sha256Hex(previousToken),
              replacedAt: new Date('2026-12-30T00:00:00.000Z'),
            },
          ],
        },
        reportError: (message) => errorLines.push(message),
      });

      const record = loadConsoleAccessTokenReplacementRecordAtStartup({
        filePath: ownPath,
        mirrorFilePath: mirrorPath,
        currentToken,
        now: startupTime,
        reportError: (message) => errorLines.push(message),
        reportInfo: (message) => infoLines.push(message),
      });

      expect(record.replacedTokens.map((entry) => entry.tokenSha256)).toEqual([
        sha256Hex(previousToken),
      ]);
      expect(infoLines).toHaveLength(1);
      expect(infoLines[0]).toContain(path.basename(siblingPath));
    } finally {
      fs.rmSync(mirrorDirectory, { recursive: true, force: true });
    }
  });
});
