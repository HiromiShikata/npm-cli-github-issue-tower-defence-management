import fs from 'fs';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import {
  hashToken,
  isFiveHourRejectionActive,
  readRateLimit,
} from './RateLimitCache';
import {
  ingestFiveHourRejectionsFromWorkerLogs,
  parseFiveHourRejectionFromWorkerLog,
} from './remoteWorkerFiveHourRejection';

const TOKEN = 'remote-worker-token';
const NOW = 1_800_000_000;

const rejectionLine = (resetsAt: number, status = 'rejected'): string =>
  JSON.stringify({
    type: 'rate_limit_event',
    rate_limit_info: {
      status,
      resetsAt,
      rateLimitType: 'five_hour',
      overageStatus: 'rejected',
    },
  });

const logText = (body: string, token = TOKEN): string =>
  `aw_resolve_oauth_token: using inherited CLAUDE_CODE_OAUTH_TOKEN (sha256_prefix=${hashToken(token).slice(0, 8)})\n${body}`;

const isObjectRecord = (
  value: unknown,
): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readWorkerLogOffset = (indexPath: string, logPath: string): number => {
  const parsed: unknown = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  if (!isObjectRecord(parsed)) {
    throw new Error('Expected a worker log scan index object');
  }
  const entry = parsed[logPath];
  if (!isObjectRecord(entry)) {
    throw new Error('Expected a worker log scan index entry');
  }
  const offset = entry.offset;
  if (typeof offset !== 'number') {
    throw new Error('Expected a worker log scan index offset');
  }
  return offset;
};

describe('remote worker five-hour rejection', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    {
      description: 'returns the latest rejected five-hour reset',
      text: logText(rejectionLine(NOW + 100)),
      expected: {
        fingerprintPrefix: hashToken(TOKEN).slice(0, 8),
        resetsAt: NOW + 100,
      },
    },
    {
      description: 'ignores an allowed window with rejected overage',
      text: logText(rejectionLine(NOW + 100, 'allowed')),
      expected: null,
    },
    {
      description: 'ignores an allowed warning window',
      text: logText(rejectionLine(NOW + 100, 'allowed_warning')),
      expected: null,
    },
    {
      description: 'ignores a rejected seven-day event',
      text: logText(
        JSON.stringify({
          type: 'rate_limit_event',
          rate_limit_info: {
            status: 'rejected',
            resetsAt: NOW + 100,
            rateLimitType: 'seven_day',
          },
        }),
      ),
      expected: null,
    },
    {
      description: 'requires a token fingerprint prefix',
      text: rejectionLine(NOW + 100),
      expected: null,
    },
    {
      description: 'ignores malformed JSON lines',
      text: logText(`not-json\n${rejectionLine(NOW + 100)}`),
      expected: {
        fingerprintPrefix: hashToken(TOKEN).slice(0, 8),
        resetsAt: NOW + 100,
      },
    },
    {
      description: 'returns the maximum reset from multiple events',
      text: logText(`${rejectionLine(NOW + 100)}\n${rejectionLine(NOW + 300)}`),
      expected: {
        fingerprintPrefix: hashToken(TOKEN).slice(0, 8),
        resetsAt: NOW + 300,
      },
    },
  ])('parser $description', ({ text, expected }) => {
    expect(
      Reflect.apply(parseFiveHourRejectionFromWorkerLog, null, [text]),
    ).toEqual(expected);
  });

  it.each([
    {
      description: 'does not write when the fingerprint does not match',
      text: logText(rejectionLine(NOW + 100), 'different-token'),
      expected: null,
    },
    {
      description: 'does not write a rejection whose reset is past',
      text: logText(rejectionLine(NOW - 1)),
      expected: null,
    },
  ])('ingestion $description', ({ text, expected }) => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    try {
      const logPath = path.join(logsDirectory, 'x_1_20261213_100000.log');
      fs.writeFileSync(logPath, text);
      fs.utimesSync(logPath, NOW, NOW);
      Reflect.apply(ingestFiveHourRejectionsFromWorkerLogs, null, [
        {
          tokens: [TOKEN],
          logsDirectory,
          nowEpochSeconds: NOW,
          cacheBaseDirectory,
        },
      ]);

      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toBe(expected);
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('ignores files that are not worker logs', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    try {
      const logPath = path.join(logsDirectory, 'reap-orphan-browsers.log');
      fs.writeFileSync(logPath, logText(rejectionLine(NOW + 100)));
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      expect(
        fs.existsSync(
          path.join(cacheBaseDirectory, `${hashToken(TOKEN)}.json`),
        ),
      ).toBe(false);
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('reads only bytes appended since the previous scan', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'o_r_1_20261213_100000.log');
    const appendedText = `${rejectionLine(NOW + 100)}\n`;
    try {
      fs.writeFileSync(logPath, logText(''));
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      fs.appendFileSync(logPath, appendedText);
      fs.utimesSync(logPath, NOW, NOW);
      const readSyncSpy = jest.spyOn(fs, 'readSync');
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      const bytesRead = readSyncSpy.mock.results.reduce(
        (total, result) =>
          total + (result.type === 'return' ? result.value : 0),
        0,
      );
      expect(bytesRead).toBe(Buffer.byteLength(appendedText));
      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 100,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('does not reread an unchanged log from the start after five hours', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'o_r_1_20261213_100000.log');
    try {
      const body = Array.from(
        { length: 200 },
        () => `${'x'.repeat(100)}\n`,
      ).join('');
      fs.writeFileSync(logPath, logText(body));
      fs.utimesSync(logPath, NOW - 6 * 3600, NOW - 6 * 3600);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      const readSyncSpy = jest.spyOn(fs, 'readSync');
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      const bytesRead = readSyncSpy.mock.results.reduce(
        (total, result) =>
          total + (result.type === 'return' ? result.value : 0),
        0,
      );
      expect(bytesRead).toBeLessThanOrEqual(8192);
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it.each([
    {
      description: 'keeps the index entry when verification fails',
      injectFailure: (error: Error & { code: string }) =>
        jest.spyOn(fs, 'openSync').mockImplementation(() => {
          throw error;
        }),
    },
    {
      description: 'keeps the index entry when scanning fails',
      injectFailure: (error: Error & { code: string }) =>
        jest.spyOn(fs, 'readSync').mockImplementation(() => {
          throw error;
        }),
    },
  ])(
    '$description for an old worker log and reaches the same state on retry',
    ({ injectFailure }) => {
      const logsDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'worker-logs-'),
      );
      const failedCacheBaseDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'worker-cache-'),
      );
      const controlCacheBaseDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'worker-cache-'),
      );
      const logPath = path.join(logsDirectory, 'o_r_1_20261213_100000.log');
      const initialText = logText('initial line\n');
      const appendedText = `${rejectionLine(NOW + 100)}\n`;
      const indexPath = (cacheBaseDirectory: string): string =>
        path.join(cacheBaseDirectory, 'worker-log-scan-index.json');
      try {
        fs.writeFileSync(logPath, initialText);
        fs.utimesSync(logPath, NOW - 6 * 3600, NOW - 6 * 3600);
        const input = {
          tokens: [TOKEN],
          logsDirectory,
          nowEpochSeconds: NOW,
        };
        ingestFiveHourRejectionsFromWorkerLogs({
          ...input,
          cacheBaseDirectory: failedCacheBaseDirectory,
        });
        ingestFiveHourRejectionsFromWorkerLogs({
          ...input,
          cacheBaseDirectory: controlCacheBaseDirectory,
        });
        const initialOffset = readWorkerLogOffset(
          indexPath(failedCacheBaseDirectory),
          logPath,
        );

        fs.appendFileSync(logPath, appendedText);
        fs.utimesSync(logPath, NOW - 6 * 3600, NOW - 6 * 3600);
        const consoleErrorSpy = jest.spyOn(console, 'error');
        const error = Object.assign(new Error('I/O failure'), { code: 'EIO' });
        const failureSpy = injectFailure(error);
        ingestFiveHourRejectionsFromWorkerLogs({
          ...input,
          cacheBaseDirectory: failedCacheBaseDirectory,
        });

        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining(logPath),
          expect.objectContaining({ code: 'EIO' }),
        );
        expect(readRateLimit(TOKEN, failedCacheBaseDirectory)).toBeNull();
        expect(
          readWorkerLogOffset(indexPath(failedCacheBaseDirectory), logPath),
        ).toBe(initialOffset);

        failureSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        ingestFiveHourRejectionsFromWorkerLogs({
          ...input,
          cacheBaseDirectory: failedCacheBaseDirectory,
        });
        ingestFiveHourRejectionsFromWorkerLogs({
          ...input,
          cacheBaseDirectory: controlCacheBaseDirectory,
        });
        expect(
          fs.readFileSync(indexPath(failedCacheBaseDirectory), 'utf8'),
        ).toBe(fs.readFileSync(indexPath(controlCacheBaseDirectory), 'utf8'));
        expect(readRateLimit(TOKEN, failedCacheBaseDirectory)).toBe(
          readRateLimit(TOKEN, controlCacheBaseDirectory),
        );
      } finally {
        jest.restoreAllMocks();
        fs.rmSync(logsDirectory, { recursive: true, force: true });
        fs.rmSync(failedCacheBaseDirectory, { recursive: true, force: true });
        fs.rmSync(controlCacheBaseDirectory, {
          recursive: true,
          force: true,
        });
      }
    },
  );

  it('applies a rejection that lies beyond the first chunk', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'b_1_20261213_100000.log');
    try {
      const filler = Array.from(
        { length: 1500 },
        () => `${'x'.repeat(1000)}\n`,
      ).join('');
      fs.writeFileSync(
        logPath,
        `${logText(filler)}${rejectionLine(NOW + 100)}\n`,
      );
      fs.utimesSync(logPath, NOW, NOW);
      const readSyncSpy = jest.spyOn(fs, 'readSync');

      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });

      expect(readSyncSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 100,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('keeps a rejection line that straddles a chunk boundary', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'b_1_20261213_100000.log');
    try {
      const header = logText('');
      const rejection = `${rejectionLine(NOW + 200)}\n`;
      const rejectionStart = 1024 * 1024 - 40;
      const filler = `${'x'.repeat(
        rejectionStart - Buffer.byteLength(header) - 1,
      )}\n`;
      expect(Buffer.byteLength(`${header}${filler}`)).toBe(rejectionStart);
      fs.writeFileSync(logPath, `${header}${filler}${rejection}`);
      fs.utimesSync(logPath, NOW, NOW);
      const readSyncSpy = jest.spyOn(fs, 'readSync');

      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });

      expect(readSyncSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 200,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('reuses the fingerprint found in an earlier scan for a rejection appended later', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'o_r_1_20261213_100000.log');
    const appendedText = `${rejectionLine(NOW + 100)}\n`;
    try {
      fs.writeFileSync(logPath, logText(''));
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      fs.appendFileSync(logPath, appendedText);
      fs.utimesSync(logPath, NOW, NOW);
      const readSyncSpy = jest.spyOn(fs, 'readSync');
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      const bytesRead = readSyncSpy.mock.results.reduce(
        (total, result) =>
          total + (result.type === 'return' ? result.value : 0),
        0,
      );
      expect(bytesRead).toBe(Buffer.byteLength(appendedText));
      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 100,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('keeps a partial last line until it is completed', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'o_r_1_20261213_100000.log');
    const rejection = rejectionLine(NOW + 100);
    const splitAt = Math.floor(rejection.length / 2);
    try {
      fs.writeFileSync(logPath, `${logText('')}${rejection.slice(0, splitAt)}`);
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      expect(
        fs.existsSync(
          path.join(cacheBaseDirectory, `${hashToken(TOKEN)}.json`),
        ),
      ).toBe(false);
      fs.appendFileSync(logPath, `${rejection.slice(splitAt)}\n`);
      fs.utimesSync(logPath, NOW, NOW);
      const readSyncSpy = jest.spyOn(fs, 'readSync');
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      const bytesRead = readSyncSpy.mock.results.reduce(
        (total, result) =>
          total + (result.type === 'return' ? result.value : 0),
        0,
      );
      expect(bytesRead).toBe(
        Buffer.byteLength(rejection.slice(0, splitAt)) +
          Buffer.byteLength(`${rejection.slice(splitAt)}\n`),
      );
      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 100,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('rescans from the start when the file is truncated', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'o_r_1_20261213_100000.log');
    try {
      fs.writeFileSync(
        logPath,
        `${logText(rejectionLine(NOW + 100))}${'x'.repeat(1000)}`,
      );
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      fs.writeFileSync(logPath, logText(rejectionLine(NOW + 200)));
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 200,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('rescans a worker log that was truncated and then grew past the stored offset', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 't_1_20261213_100000.log');
    try {
      const oldFiller = Array.from(
        { length: 40 },
        (_, index) => `old filler ${index} ${'x'.repeat(40)}\n`,
      ).join('');
      fs.writeFileSync(logPath, `${logText('')}${oldFiller}`);
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });

      const rewrittenHeader = logText('').replace(
        'aw_resolve_oauth_token',
        'rewritten_aw_resolve_oauth_token',
      );
      const newFiller = 'new filler '.repeat(400);
      fs.writeFileSync(
        logPath,
        `${rewrittenHeader}${rejectionLine(NOW + 400)}\n${newFiller}`,
      );
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });

      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 400,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('rescans from the start when the file is replaced by a new inode', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'o_r_1_20261213_100000.log');
    const replacementPath = path.join(logsDirectory, 'replacement.log');
    try {
      fs.writeFileSync(logPath, logText(rejectionLine(NOW + 100)));
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      fs.writeFileSync(
        replacementPath,
        `${logText(rejectionLine(NOW + 300))}\n${'x'.repeat(100)}`,
      );
      fs.utimesSync(replacementPath, NOW, NOW);
      fs.renameSync(replacementPath, logPath);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 300,
      });
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('prunes index entries for files that are gone or older than seven days', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const firstLogPath = path.join(logsDirectory, 'a_r_1_20261213_100000.log');
    const secondLogPath = path.join(logsDirectory, 'b_r_2_20261213_100000.log');
    const thirdLogPath = path.join(logsDirectory, 'c_r_3_20261213_100000.log');
    const indexPath = path.join(
      cacheBaseDirectory,
      'worker-log-scan-index.json',
    );
    try {
      for (const logPath of [firstLogPath, secondLogPath, thirdLogPath]) {
        fs.writeFileSync(logPath, logText(''));
        fs.utimesSync(logPath, NOW, NOW);
      }
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      fs.unlinkSync(firstLogPath);
      fs.utimesSync(secondLogPath, NOW - 6 * 3600, NOW - 6 * 3600);
      fs.utimesSync(thirdLogPath, NOW - 8 * 24 * 3600, NOW - 8 * 24 * 3600);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });
      const parsedIndex: unknown = JSON.parse(
        fs.readFileSync(indexPath, 'utf8'),
      );
      if (typeof parsedIndex !== 'object' || parsedIndex === null) {
        throw new Error('Expected a worker log scan index object');
      }
      expect(Object.keys(parsedIndex)).not.toContain(firstLogPath);
      expect(Object.keys(parsedIndex)).toContain(secondLogPath);
      expect(Object.keys(parsedIndex)).not.toContain(thirdLogPath);
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('does nothing when the logs directory is missing', () => {
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    try {
      Reflect.apply(ingestFiveHourRejectionsFromWorkerLogs, null, [
        {
          tokens: [TOKEN],
          logsDirectory: path.join(cacheBaseDirectory, 'missing-logs'),
          nowEpochSeconds: NOW,
          cacheBaseDirectory,
        },
      ]);

      expect(fs.readdirSync(cacheBaseDirectory)).toEqual([]);
    } finally {
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('skips a dangling worker log symlink without logging an error', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const symlinkPath = path.join(logsDirectory, 'x_1_20261213_100000.log');
    const consoleErrorSpy = jest.spyOn(console, 'error');
    try {
      fs.symlinkSync(path.join(logsDirectory, 'missing.log'), symlinkPath);

      expect(() =>
        ingestFiveHourRejectionsFromWorkerLogs({
          tokens: [TOKEN],
          logsDirectory,
          nowEpochSeconds: NOW,
          cacheBaseDirectory,
        }),
      ).not.toThrow();
      expect(
        consoleErrorSpy.mock.calls.some((args) =>
          args.some(
            (argument) =>
              typeof argument === 'string' && argument.includes(symlinkPath),
          ),
        ),
      ).toBe(false);
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('still logs a non-missing worker log read failure', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'y_1_20261213_100000.log');
    const consoleErrorSpy = jest.spyOn(console, 'error');
    try {
      fs.mkdirSync(logPath);
      fs.utimesSync(logPath, NOW, NOW);

      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy.mock.calls[0][0]).toEqual(
        expect.stringContaining(logPath),
      );
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('logs a cache write that fails with ENOENT instead of skipping it', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const logPath = path.join(logsDirectory, 'z_1_20261213_100000.log');
    const consoleErrorSpy = jest.spyOn(console, 'error');
    try {
      fs.writeFileSync(logPath, logText(rejectionLine(NOW + 100)));
      fs.utimesSync(logPath, NOW, NOW);
      const writeError = Object.assign(
        new Error('ENOENT: cache file vanished'),
        { code: 'ENOENT' },
      );
      jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {
        throw writeError;
      });

      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(logPath),
        writeError,
      );
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('does not record a rejection from a log older than five hours', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    try {
      const logPath = path.join(logsDirectory, 'old_1_20261213_100000.log');
      fs.writeFileSync(logPath, logText(rejectionLine(NOW + 100)));
      fs.utimesSync(logPath, NOW - 5 * 3600 - 1, NOW - 5 * 3600 - 1);
      Reflect.apply(ingestFiveHourRejectionsFromWorkerLogs, null, [
        {
          tokens: [TOKEN],
          logsDirectory,
          nowEpochSeconds: NOW,
          cacheBaseDirectory,
        },
      ]);

      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toBeNull();
    } finally {
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });

  it('keeps a worker-log rejection until its reset and then expires it', () => {
    const resetsAt = NOW + 100;
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    try {
      const logPath = path.join(logsDirectory, 'x_1_20261213_100000.log');
      fs.writeFileSync(logPath, logText(rejectionLine(resetsAt)));
      fs.utimesSync(logPath, NOW, NOW);
      ingestFiveHourRejectionsFromWorkerLogs({
        tokens: [TOKEN],
        logsDirectory,
        nowEpochSeconds: NOW,
        cacheBaseDirectory,
      });

      const snapshot = readRateLimit(TOKEN, cacheBaseDirectory);
      if (snapshot === null) throw new Error('Expected a rate limit snapshot');
      expect(isFiveHourRejectionActive(snapshot, NOW)).toBe(true);

      nowSpy.mockReturnValue((resetsAt + 1) * 1000);
      expect(
        isFiveHourRejectionActive(
          readRateLimit(TOKEN, cacheBaseDirectory) ?? {
            fiveHourRejected: false,
            fiveHourReset: 0,
          },
          resetsAt + 1,
        ),
      ).toBe(false);
    } finally {
      nowSpy.mockRestore();
      fs.rmSync(logsDirectory, { recursive: true, force: true });
      fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
    }
  });
});

const OTHER_TOKEN = 'remote-worker-other-token';

const sevenDayRejectionLine = (resetsAt: number, status = 'rejected'): string =>
  JSON.stringify({
    type: 'rate_limit_event',
    rate_limit_info: {
      status,
      resetsAt,
      rateLimitType: 'seven_day',
    },
  });

type SevenDayLimit = { rejected: boolean; resetsAt: number } | null;

const sevenDayLimitOf = (
  token: string,
  cacheBaseDirectory: string,
): SevenDayLimit => {
  const snapshot = readRateLimit(token, cacheBaseDirectory);
  if (snapshot === null) return null;
  const limit: { rejected: boolean; resetsAt: number } | undefined =
    snapshot.modelWeeklyLimits.seven_day;
  return limit ?? null;
};

const withWorkerLogDirectories = (
  callback: (directories: {
    logsDirectory: string;
    cacheBaseDirectory: string;
  }) => void,
): void => {
  const logsDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-logs-'));
  const cacheBaseDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'worker-cache-'),
  );
  try {
    callback({ logsDirectory, cacheBaseDirectory });
  } finally {
    fs.rmSync(logsDirectory, { recursive: true, force: true });
    fs.rmSync(cacheBaseDirectory, { recursive: true, force: true });
  }
};

const writeWorkerLog = (
  logsDirectory: string,
  fileName: string,
  text: string,
): void => {
  const logPath = path.join(logsDirectory, fileName);
  fs.writeFileSync(logPath, text);
  fs.utimesSync(logPath, NOW, NOW);
};

const ingestWorkerLogs = (
  logsDirectory: string,
  cacheBaseDirectory: string,
  tokens: string[],
): void => {
  ingestFiveHourRejectionsFromWorkerLogs({
    tokens,
    logsDirectory,
    nowEpochSeconds: NOW,
    cacheBaseDirectory,
  });
};

describe('remote worker seven-day rejection', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    {
      description: 'records a rejection whose reset is after now',
      resetsAt: NOW + 100,
      expected: { rejected: true, resetsAt: NOW + 100 },
    },
    {
      description: 'records nothing when the reset is before now',
      resetsAt: NOW - 1,
      expected: null,
    },
    {
      description: 'records nothing when the reset equals now',
      resetsAt: NOW,
      expected: null,
    },
  ])('ingestion $description', ({ resetsAt, expected }) => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      writeWorkerLog(
        logsDirectory,
        'x_1_20261213_100000.log',
        logText(sevenDayRejectionLine(resetsAt)),
      );

      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]);

      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toEqual(expected);
    });
  });

  it('records the rejection only on the account whose fingerprint matches the log', () => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      writeWorkerLog(
        logsDirectory,
        'x_1_20261213_100000.log',
        logText(sevenDayRejectionLine(NOW + 100), TOKEN),
      );

      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN, OTHER_TOKEN]);

      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toEqual({
        rejected: true,
        resetsAt: NOW + 100,
      });
      expect(sevenDayLimitOf(OTHER_TOKEN, cacheBaseDirectory)).toBeNull();
    });
  });

  it('lands each rejection on the account named by its own log file', () => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      writeWorkerLog(
        logsDirectory,
        'a_1_20261213_100000.log',
        logText(sevenDayRejectionLine(NOW + 100), TOKEN),
      );
      writeWorkerLog(
        logsDirectory,
        'b_2_20261213_100000.log',
        logText(sevenDayRejectionLine(NOW + 200), OTHER_TOKEN),
      );

      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN, OTHER_TOKEN]);

      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toEqual({
        rejected: true,
        resetsAt: NOW + 100,
      });
      expect(sevenDayLimitOf(OTHER_TOKEN, cacheBaseDirectory)).toEqual({
        rejected: true,
        resetsAt: NOW + 200,
      });
    });
  });

  it('ignores a malformed rate_limit_event line and still records a later valid seven-day event', () => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      const malformedLine =
        '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected"';
      writeWorkerLog(
        logsDirectory,
        'x_1_20261213_100000.log',
        logText(`${malformedLine}\n${sevenDayRejectionLine(NOW + 100)}`),
      );

      expect(() =>
        ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]),
      ).not.toThrow();
      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toEqual({
        rejected: true,
        resetsAt: NOW + 100,
      });
    });
  });

  it('records a five-hour rejection as before and writes no seven-day entry', () => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      writeWorkerLog(
        logsDirectory,
        'x_1_20261213_100000.log',
        logText(rejectionLine(NOW + 100)),
      );

      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]);

      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 100,
      });
      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toBeNull();
    });
  });

  it('keeps recording five-hour rejections from an index that has no seven-day fields', () => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      const fileName = 'o_r_1_20261213_100000.log';
      const logPath = path.join(logsDirectory, fileName);
      writeWorkerLog(
        logsDirectory,
        fileName,
        logText(`${rejectionLine(NOW + 100)}\n`),
      );
      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]);
      const indexPath = path.join(
        cacheBaseDirectory,
        'worker-log-scan-index.json',
      );
      expect(fs.existsSync(indexPath)).toBe(true);

      fs.appendFileSync(logPath, `${rejectionLine(NOW + 200)}\n`);
      fs.utimesSync(logPath, NOW, NOW);
      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]);

      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toMatchObject({
        fiveHourRejectedUntilEpoch: NOW + 200,
      });
      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toBeNull();
    });
  });

  it('records the seven-day rejection of a log scanned under an index written before sevenDayResetsAt existed', () => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      const fileName = 'o_r_2_20261213_100000.log';
      const logPath = path.join(logsDirectory, fileName);
      writeWorkerLog(
        logsDirectory,
        fileName,
        logText(`${sevenDayRejectionLine(NOW + 100)}\n`),
      );
      const logBytes = fs.readFileSync(logPath);
      const digest = createHash('sha256').update(logBytes).digest('hex');
      const indexPath = path.join(
        cacheBaseDirectory,
        'worker-log-scan-index.json',
      );
      fs.writeFileSync(
        indexPath,
        JSON.stringify({
          [logPath]: {
            inode: fs.statSync(logPath).ino,
            size: logBytes.length,
            offset: logBytes.length,
            headHash: digest,
            anchorHash: digest,
            fingerprintPrefix: hashToken(TOKEN).slice(0, 8),
            resetsAt: 0,
          },
        }),
      );

      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]);

      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toEqual({
        rejected: true,
        resetsAt: NOW + 100,
      });
    });
  });

  it.each([
    {
      description: 'records a seven-day rejection from a log 6 days old',
      mtimeAgeSeconds: 6 * 24 * 3600,
      expected: { rejected: true, resetsAt: NOW + 100 },
    },
    {
      description:
        'records nothing from a seven-day rejection in a log 8 days old',
      mtimeAgeSeconds: 8 * 24 * 3600,
      expected: null,
    },
  ])('ingestion $description', ({ mtimeAgeSeconds, expected }) => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      const fileName = 'x_1_20261213_100000.log';
      writeWorkerLog(
        logsDirectory,
        fileName,
        logText(sevenDayRejectionLine(NOW + 100)),
      );
      const logPath = path.join(logsDirectory, fileName);
      fs.utimesSync(logPath, NOW - mtimeAgeSeconds, NOW - mtimeAgeSeconds);

      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]);

      expect(sevenDayLimitOf(TOKEN, cacheBaseDirectory)).toEqual(expected);
    });
  });

  it('records nothing from a five-hour rejection in a log 6 hours old', () => {
    withWorkerLogDirectories(({ logsDirectory, cacheBaseDirectory }) => {
      const fileName = 'x_1_20261213_100000.log';
      writeWorkerLog(
        logsDirectory,
        fileName,
        logText(rejectionLine(NOW + 100)),
      );
      const logPath = path.join(logsDirectory, fileName);
      fs.utimesSync(logPath, NOW - 6 * 3600, NOW - 6 * 3600);

      ingestWorkerLogs(logsDirectory, cacheBaseDirectory, [TOKEN]);

      expect(readRateLimit(TOKEN, cacheBaseDirectory)).toBeNull();
    });
  });
});
