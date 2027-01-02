import * as crypto from 'crypto';
import { Worker } from 'node:worker_threads';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  dispatchTokenFingerprintFromEnvironment,
  LIVE_SESSION_OAUTH_TOKEN_BY_SESSION_FILE_NAME,
  previousDispatchRecordPathOf,
  readPreviousDispatchRecord,
  recordDispatchEnd,
  tokenFingerprintOf,
  writeApiErrorTokenFingerprint,
  writeSelectedTokenFingerprint,
} from './previousDispatchOauthToken';

const NOW = 2_000_000;
const SEVEN_DAYS = 604800;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const runWriterInWorker = (
  sourcePath: string,
  recordPath: string,
  sessionName: string,
  tokenFingerprint: string,
  nowEpochSeconds: number,
): Promise<string | null> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(
      `
        const { parentPort, workerData } = require('node:worker_threads');
        const fs = require('node:fs');
        const typescript = require('typescript');
        const source = fs.readFileSync(workerData.sourcePath, 'utf8');
        const output = typescript.transpileModule(source, {
          compilerOptions: {
            module: typescript.ModuleKind.CommonJS,
            target: typescript.ScriptTarget.ES2022,
          },
        }).outputText;
        const module = { exports: {} };
        new Function('require', 'exports', 'module', output)(
          require,
          module.exports,
          module,
        );
        parentPort.postMessage(
          module.exports.writeSelectedTokenFingerprint(
            ...workerData.writerArguments,
          ),
        );
      `,
      {
        eval: true,
        workerData: {
          sourcePath,
          writerArguments: [
            recordPath,
            sessionName,
            tokenFingerprint,
            nowEpochSeconds,
          ],
        },
      },
    );
    worker.once('message', (result: string | null) => {
      void worker.terminate().then(() => resolve(result), reject);
    });
    worker.once('error', reject);
  });

describe('previousDispatchOauthToken', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'previous-dispatch-token-'),
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('derives a deterministic 16-character lowercase hexadecimal fingerprint', () => {
    const token = 'fake-token-for-fingerprint';

    expect(tokenFingerprintOf(token)).toBe(tokenFingerprintOf(token));
    expect(tokenFingerprintOf(token)).toMatch(/^[0-9a-f]{16}$/);
    expect(tokenFingerprintOf('another-token')).not.toBe(
      tokenFingerprintOf(token),
    );
  });

  it('does not derive the fingerprint from the legacy sha256 value', () => {
    const token = 'fake-token-for-fingerprint';
    const legacyFingerprint = crypto
      .createHash('sha256')
      .update(token)
      .digest('hex')
      .slice(0, 16);

    expect(tokenFingerprintOf(token)).not.toBe(legacyFingerprint);
  });

  it('derives the fingerprint with the specified scrypt parameters', () => {
    const token = 'fake-token-for-fingerprint';
    const expected = crypto
      .scryptSync(
        token,
        'tdpm-previous-dispatch-oauth-token-fingerprint-v1',
        8,
        { N: 4096 },
      )
      .toString('hex');

    expect(tokenFingerprintOf(token)).toBe(expected);
  });

  it('derives the record path from the cache directory and canonical filename', () => {
    expect(previousDispatchRecordPathOf(tempDir)).toBe(
      path.join(tempDir, LIVE_SESSION_OAUTH_TOKEN_BY_SESSION_FILE_NAME),
    );
  });

  it('returns no preference without a record file', () => {
    expect(
      readPreviousDispatchRecord(path.join(tempDir, 'missing.json'), 'session'),
    ).toEqual({
      tokenFingerprint: null,
      lastDispatchEndedAtEpochSeconds: null,
      diagnostic: null,
    });
  });

  it('reads the fingerprint and dispatch end time from a valid record', () => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        session: {
          tokenFingerprint: tokenFingerprintOf('record-token'),
          selectedAtEpochSeconds: NOW,
          lastDispatchEndedAtEpochSeconds: NOW + 10,
          apiErrorTokenFingerprint: tokenFingerprintOf('record-token'),
          apiErrorEndedAtEpochSeconds: NOW + 20,
        },
      }),
    );

    expect(readPreviousDispatchRecord(recordPath, 'session')).toEqual({
      tokenFingerprint: tokenFingerprintOf('record-token'),
      lastDispatchEndedAtEpochSeconds: NOW + 10,
      apiErrorTokenFingerprint: tokenFingerprintOf('record-token'),
      apiErrorEndedAtEpochSeconds: NOW + 20,
      diagnostic: null,
    });
  });

  it('treats an absent dispatch end time as null', () => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        session: {
          tokenFingerprint: tokenFingerprintOf('record-token'),
          selectedAtEpochSeconds: NOW,
        },
      }),
    );

    expect(
      readPreviousDispatchRecord(recordPath, 'session')
        .lastDispatchEndedAtEpochSeconds,
    ).toBeNull();
  });

  it.each([
    ['unparseable JSON', '{'],
    [
      'wrong record shape',
      JSON.stringify({ session: tokenFingerprintOf('record-token') }),
    ],
    [
      'wrong fingerprint shape',
      JSON.stringify({
        session: { tokenFingerprint: 'bad-value', selectedAtEpochSeconds: NOW },
      }),
    ],
    [
      'wrong end-time shape',
      JSON.stringify({
        session: {
          tokenFingerprint: tokenFingerprintOf('record-token'),
          selectedAtEpochSeconds: NOW,
          lastDispatchEndedAtEpochSeconds: 'bad-value',
        },
      }),
    ],
  ])('reports the record path for %s', (_description, content) => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.writeFileSync(recordPath, content);

    const result = readPreviousDispatchRecord(recordPath, 'session');

    expect(result.tokenFingerprint).toBeNull();
    expect(result.lastDispatchEndedAtEpochSeconds).toBeNull();
    expect(result.diagnostic).toContain(recordPath);
  });

  it('reports the path when the record is unreadable', () => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.mkdirSync(recordPath);

    expect(
      readPreviousDispatchRecord(recordPath, 'session').diagnostic,
    ).toEqual(expect.stringContaining(recordPath));
  });

  it('writes a fingerprint without the token and clears the dispatch end time', () => {
    const recordPath = path.join(tempDir, 'record.json');
    const token = 'secret-token-value';
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        session: {
          tokenFingerprint: tokenFingerprintOf('old-token'),
          selectedAtEpochSeconds: NOW - 1,
          lastDispatchEndedAtEpochSeconds: NOW - 20,
        },
      }),
    );

    expect(
      writeSelectedTokenFingerprint(
        recordPath,
        'session',
        tokenFingerprintOf(token),
        NOW,
      ),
    ).toBeNull();
    const content = fs.readFileSync(recordPath, 'utf8');
    expect(content).not.toContain(token);
    expect(JSON.parse(content)).toEqual({
      session: {
        tokenFingerprint: tokenFingerprintOf(token),
        selectedAtEpochSeconds: NOW,
        lastDispatchEndedAtEpochSeconds: null,
      },
    });
  });

  it('prunes entries older than seven days by selected time', () => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        retained: {
          tokenFingerprint: tokenFingerprintOf('retained-token'),
          selectedAtEpochSeconds: NOW - SEVEN_DAYS,
        },
        expired: {
          tokenFingerprint: tokenFingerprintOf('expired-token'),
          selectedAtEpochSeconds: NOW - SEVEN_DAYS - 1,
        },
      }),
    );

    expect(
      writeSelectedTokenFingerprint(
        recordPath,
        'new',
        tokenFingerprintOf('new-token'),
        NOW,
      ),
    ).toBeNull();
    expect(JSON.parse(fs.readFileSync(recordPath, 'utf8'))).toEqual({
      retained: {
        tokenFingerprint: tokenFingerprintOf('retained-token'),
        selectedAtEpochSeconds: NOW - SEVEN_DAYS,
      },
      new: {
        tokenFingerprint: tokenFingerprintOf('new-token'),
        selectedAtEpochSeconds: NOW,
        lastDispatchEndedAtEpochSeconds: null,
      },
    });
  });

  it('prunes a legacy fingerprint older than seven days on the next write', () => {
    const recordPath = path.join(tempDir, 'record.json');
    const legacyFingerprint = crypto
      .createHash('sha256')
      .update('expired-token')
      .digest('hex')
      .slice(0, 16);
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        expired: {
          tokenFingerprint: legacyFingerprint,
          selectedAtEpochSeconds: NOW - SEVEN_DAYS - 1,
          lastDispatchEndedAtEpochSeconds: NOW - 1,
        },
      }),
    );

    expect(
      writeSelectedTokenFingerprint(
        recordPath,
        'new',
        tokenFingerprintOf('new-token'),
        NOW,
      ),
    ).toBeNull();
    expect(JSON.parse(fs.readFileSync(recordPath, 'utf8'))).toEqual({
      new: {
        tokenFingerprint: tokenFingerprintOf('new-token'),
        selectedAtEpochSeconds: NOW,
        lastDispatchEndedAtEpochSeconds: null,
      },
    });
  });

  it('records dispatch end for an existing selection without changing its fingerprint or selection time', () => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        session: {
          tokenFingerprint: tokenFingerprintOf('record-token'),
          selectedAtEpochSeconds: NOW - 20,
        },
      }),
    );

    expect(recordDispatchEnd(recordPath, 'session', NOW)).toBeNull();
    expect(JSON.parse(fs.readFileSync(recordPath, 'utf8'))).toEqual({
      session: {
        tokenFingerprint: tokenFingerprintOf('record-token'),
        selectedAtEpochSeconds: NOW - 20,
        lastDispatchEndedAtEpochSeconds: NOW,
      },
    });
  });

  it('reports that no token selection is recorded when ending an unknown session', () => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        other: {
          tokenFingerprint: tokenFingerprintOf('record-token'),
          selectedAtEpochSeconds: NOW,
        },
      }),
    );

    expect(recordDispatchEnd(recordPath, 'missing', NOW)).toEqual(
      expect.stringContaining('missing'),
    );
    expect(JSON.parse(fs.readFileSync(recordPath, 'utf8'))).toEqual({
      other: {
        tokenFingerprint: tokenFingerprintOf('record-token'),
        selectedAtEpochSeconds: NOW,
      },
    });
  });

  it('reports a write error when the record path cannot be replaced', () => {
    const recordPath = path.join(tempDir, 'record.json');
    fs.mkdirSync(recordPath);

    expect(
      writeSelectedTokenFingerprint(
        recordPath,
        'session',
        tokenFingerprintOf('record-token'),
        NOW,
      ),
    ).toEqual(expect.stringContaining(recordPath));
    expect(fs.readdirSync(recordPath)).toEqual([]);
  });

  it('preserves both session records when concurrent writers read the same initial file', async () => {
    const recordPath = path.join(tempDir, 'concurrent.json');
    fs.writeFileSync(recordPath, '{}');

    const lockPath = `${recordPath}.lock`;
    fs.mkdirSync(lockPath);
    const firstWriter = runWriterInWorker(
      path.resolve(__dirname, 'previousDispatchOauthToken.ts'),
      recordPath,
      'session-a',
      tokenFingerprintOf('token-a'),
      NOW,
    );
    let firstWriterFinished = false;
    void firstWriter.then(() => {
      firstWriterFinished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(firstWriterFinished).toBe(false);
    fs.rmSync(lockPath, { recursive: true, force: true });
    await expect(firstWriter).resolves.toBeNull();

    expect(
      writeSelectedTokenFingerprint(
        recordPath,
        'session-b',
        tokenFingerprintOf('token-b'),
        NOW,
      ),
    ).toBeNull();

    const records: unknown = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    expect(isRecord(records)).toBe(true);
    if (!isRecord(records)) throw new Error('Expected a record object');
    expect(Object.keys(records)).toEqual(
      expect.arrayContaining(['session-a', 'session-b']),
    );
  });
});

const SESSION_NAME =
  'https://github.com/example-org/example-repo/issues/1/developer';
const NOW_EPOCH_SECONDS = 1_800_000_000;

describe('dispatchTokenFingerprintFromEnvironment', () => {
  it.each([
    {
      name: 'the environment names a token',
      environment: { CLAUDE_CODE_OAUTH_TOKEN: 'fake-token-used' },
      expected: tokenFingerprintOf('fake-token-used'),
    },
    {
      name: 'the token variable is absent',
      environment: {},
      expected: null,
    },
    {
      name: 'the token variable is empty',
      environment: { CLAUDE_CODE_OAUTH_TOKEN: '' },
      expected: null,
    },
  ])(
    'returns the TDPM fingerprint of the token when $name',
    ({ environment, expected }) => {
      expect(dispatchTokenFingerprintFromEnvironment(environment)).toEqual(
        expected,
      );
    },
  );
});

describe('API error token fingerprint across two hosts with separate records', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'tdpm-previous-dispatch-token-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('marks the token that ended the dispatch on the starting host record from the environment fingerprint', () => {
    const classifyingRecordPath = path.join(
      directory,
      'classifying',
      'record.json',
    );
    const startingRecordPath = path.join(directory, 'starting', 'record.json');
    expect(
      writeSelectedTokenFingerprint(
        classifyingRecordPath,
        SESSION_NAME,
        tokenFingerprintOf('fake-token-stale-on-classifying-host'),
        NOW_EPOCH_SECONDS - 3600,
      ),
    ).toBeNull();
    expect(
      writeSelectedTokenFingerprint(
        startingRecordPath,
        SESSION_NAME,
        tokenFingerprintOf('fake-token-selected-on-starting-host'),
        NOW_EPOCH_SECONDS - 60,
      ),
    ).toBeNull();

    const commentFingerprint = dispatchTokenFingerprintFromEnvironment({
      CLAUDE_CODE_OAUTH_TOKEN: 'fake-token-used',
    });
    expect(commentFingerprint).toEqual(tokenFingerprintOf('fake-token-used'));

    expect(
      writeApiErrorTokenFingerprint(
        startingRecordPath,
        SESSION_NAME,
        commentFingerprint,
        NOW_EPOCH_SECONDS,
        NOW_EPOCH_SECONDS - 10,
      ),
    ).toBeNull();
    expect(
      readPreviousDispatchRecord(startingRecordPath, SESSION_NAME)
        .apiErrorTokenFingerprint,
    ).toEqual(tokenFingerprintOf('fake-token-used'));
    expect(
      readPreviousDispatchRecord(startingRecordPath, SESSION_NAME)
        .apiErrorEndedAtEpochSeconds,
    ).toBe(NOW_EPOCH_SECONDS - 10);
    expect(
      readPreviousDispatchRecord(classifyingRecordPath, SESSION_NAME)
        .apiErrorTokenFingerprint,
    ).toBeUndefined();
  });

  it('clears the mark when the last dispatch end carries no API error token fingerprint', () => {
    const recordPath = previousDispatchRecordPathOf(directory);
    writeSelectedTokenFingerprint(
      recordPath,
      SESSION_NAME,
      tokenFingerprintOf('fake-token-selected'),
      NOW_EPOCH_SECONDS - 60,
    );
    writeApiErrorTokenFingerprint(
      recordPath,
      SESSION_NAME,
      tokenFingerprintOf('fake-token-failed'),
      NOW_EPOCH_SECONDS - 30,
      NOW_EPOCH_SECONDS - 40,
    );

    writeApiErrorTokenFingerprint(
      recordPath,
      SESSION_NAME,
      null,
      NOW_EPOCH_SECONDS,
      null,
    );

    expect(
      readPreviousDispatchRecord(recordPath, SESSION_NAME)
        .apiErrorTokenFingerprint,
    ).toBeUndefined();
  });

  it('records the failed token as the mark when this host holds no record for the session', () => {
    const recordPath = previousDispatchRecordPathOf(directory);
    const failedFingerprint = tokenFingerprintOf('fake-token-failed');

    expect(
      writeApiErrorTokenFingerprint(
        recordPath,
        SESSION_NAME,
        failedFingerprint,
        NOW_EPOCH_SECONDS,
        NOW_EPOCH_SECONDS,
      ),
    ).toBeNull();

    const read = readPreviousDispatchRecord(recordPath, SESSION_NAME);
    expect(read.apiErrorTokenFingerprint).toEqual(failedFingerprint);
    expect(read.apiErrorEndedAtEpochSeconds).toBe(NOW_EPOCH_SECONDS);
    expect(read.lastDispatchEndedAtEpochSeconds).toBeNull();
  });

  it('writes nothing when this host holds no record and the last dispatch end has no API error', () => {
    const recordPath = previousDispatchRecordPathOf(directory);

    expect(
      writeApiErrorTokenFingerprint(
        recordPath,
        SESSION_NAME,
        null,
        NOW_EPOCH_SECONDS,
        null,
      ),
    ).toBeNull();

    expect(fs.existsSync(recordPath)).toBe(false);
  });
});
