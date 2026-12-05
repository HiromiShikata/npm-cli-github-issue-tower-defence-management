import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  LIVE_SESSION_OAUTH_TOKEN_BY_SESSION_FILE_NAME,
  previousDispatchRecordPathOf,
  readPreviousDispatchRecord,
  recordDispatchEnd,
  tokenFingerprintOf,
  writeSelectedTokenFingerprint,
} from './previousDispatchOauthToken';

const NOW = 2_000_000;
const SEVEN_DAYS = 604800;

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

  it('derives the first 16 lowercase hexadecimal characters of the token hash', () => {
    const token = 'fake-token-for-fingerprint';
    const expected = crypto
      .createHash('sha256')
      .update(token)
      .digest('hex')
      .slice(0, 16);

    expect(tokenFingerprintOf(token)).toBe(expected);
    expect(tokenFingerprintOf(token)).toMatch(/^[0-9a-f]{16}$/);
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
        },
      }),
    );

    expect(readPreviousDispatchRecord(recordPath, 'session')).toEqual({
      tokenFingerprint: tokenFingerprintOf('record-token'),
      lastDispatchEndedAtEpochSeconds: NOW + 10,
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
});
