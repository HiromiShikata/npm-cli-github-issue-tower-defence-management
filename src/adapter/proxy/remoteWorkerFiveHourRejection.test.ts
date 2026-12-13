import fs from 'fs';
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
      fs.writeFileSync(path.join(logsDirectory, 'worker.log'), text);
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
    const symlinkPath = path.join(logsDirectory, 'x_20261213_100000.log');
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
    const logPath = path.join(logsDirectory, 'y_20261213_100000.log');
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
    const logPath = path.join(logsDirectory, 'z_20261213_100000.log');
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

  it('ignores a log older than five hours', () => {
    const logsDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-logs-'),
    );
    const cacheBaseDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'worker-cache-'),
    );
    try {
      const logPath = path.join(logsDirectory, 'old.log');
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

      expect(fs.readdirSync(cacheBaseDirectory)).toEqual([]);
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
      const logPath = path.join(logsDirectory, 'worker.log');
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
