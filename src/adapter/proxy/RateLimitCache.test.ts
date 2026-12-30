import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OauthTokenSelectUseCase } from '../../domain/usecases/OauthTokenSelectUseCase';
import { buildOauthTokenCandidates } from '../repositories/buildOauthTokenCandidates';
import {
  cacheDir,
  cachePathForToken,
  FABLE_LIMIT_TYPE,
  HEADERLESS_429_DEFAULT_COOLDOWN_SECONDS,
  HEADERLESS_429_MAX_COOLDOWN_SECONDS,
  hashToken,
  isFiveHourRejectionActive,
  isFableModel,
  isSevenDayModelRejectionActive,
  PERMISSION_DISABLED_COOLDOWN_SECONDS,
  parseModelRateLimitsFromBody,
  parseSevenDayRejection,
  readRateLimit,
  writeFableRejection,
  writeFiveHourRejection,
  writeModelRateLimit,
  writeRateLimit,
  writeSevenDayRejection,
  writeSubscriptionDisabled,
} from './RateLimitCache';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const writeSubscriptionDisabledEpoch = (
  token: string,
  epochSeconds: number,
): void => {
  const filePath = cachePathForToken(token);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    JSON.stringify({ subscriptionDisabledEpoch: epochSeconds }),
  );
};

describe('RateLimitCache', () => {
  let tempDir: string;
  const originalXdg = process.env.XDG_CACHE_HOME;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratelimit-cache-'));
    process.env.XDG_CACHE_HOME = tempDir;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalXdg === undefined) {
      delete process.env.XDG_CACHE_HOME;
    } else {
      process.env.XDG_CACHE_HOME = originalXdg;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('hashToken', () => {
    it('should be deterministic for the same input', () => {
      expect(hashToken('token-a')).toBe(hashToken('token-a'));
    });

    it('should differ for different inputs', () => {
      expect(hashToken('token-a')).not.toBe(hashToken('token-b'));
    });

    it('should return a 64-character hex string for sha256', () => {
      const hash = hashToken('token-a');
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('cacheDir', () => {
    it('should honor XDG_CACHE_HOME', () => {
      expect(cacheDir()).toBe(path.join(tempDir, 'tdpm', 'ratelimit'));
    });

    it('should default to ~/.cache when XDG_CACHE_HOME is unset', () => {
      delete process.env.XDG_CACHE_HOME;
      expect(cacheDir()).toBe(
        path.join(os.homedir(), '.cache', 'tdpm', 'ratelimit'),
      );
    });
  });

  describe('cachePathForToken', () => {
    it('should place the file under cacheDir with the token hash as filename', () => {
      const token = 'token-x';
      expect(cachePathForToken(token)).toBe(
        path.join(cacheDir(), `${hashToken(token)}.json`),
      );
    });
  });

  describe('writeRateLimit and readRateLimit', () => {
    it('should round-trip rate limit headers', () => {
      const token = 'roundtrip-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '42',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '17',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot).not.toBeNull();
      if (snapshot === null) return;
      expect(snapshot.fiveHourUtilization).toBe(42);
      expect(snapshot.fiveHourReset).toBe(1700000000);
      expect(snapshot.sevenDayUtilization).toBe(17);
      expect(snapshot.sevenDayReset).toBe(1700100000);
      expect(snapshot.blocked).toBe(false);
      expect(snapshot.rejected).toBe(false);
    });

    it('should mark snapshot as blocked when status header is blocked', () => {
      const token = 'blocked-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'blocked',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '100',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '99',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.blocked).toBe(true);
    });

    it('should mark snapshot as rejected when unified status header is rejected', () => {
      const token = 'rejected-unified-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '100',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '99',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.rejected).toBe(true);
      expect(snapshot?.blocked).toBe(false);
      expect(snapshot?.unifiedRejected).toBe(true);
      expect(snapshot?.fiveHourRejected).toBe(false);
      expect(snapshot?.sevenDayRejected).toBe(false);
    });

    it('should mark snapshot as rejected when 5h status header is rejected', () => {
      jest.spyOn(Date, 'now').mockReturnValue(1699990000000);
      const token = 'rejected-5h-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'rejected',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '100',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '99',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.rejected).toBe(true);
      expect(snapshot?.fiveHourRejected).toBe(true);
      expect(snapshot?.sevenDayRejected).toBe(false);
      expect(snapshot?.unifiedRejected).toBe(false);
    });

    it('does not treat a 5h rejection as active without a reset', () => {
      const token = 'unknown-reset-5h-header-token';
      const nowSpy = jest
        .spyOn(Date, 'now')
        .mockReturnValue(1_800_000_000 * 1000);
      try {
        writeRateLimit(token, {
          'anthropic-ratelimit-unified-status': 'allowed',
          'anthropic-ratelimit-unified-5h-status': 'rejected',
        });

        const snapshot = readRateLimit(token);
        if (snapshot === null)
          throw new Error('Expected a rate limit snapshot');
        expect(snapshot?.fiveHourRejected).toBe(true);
        expect(snapshot?.fiveHourRejectedUntilEpoch).toBe(0);
        expect(isFiveHourRejectionActive(snapshot, 1_800_000_000)).toBe(false);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('expires a 5h rejection at the header reset, not at the cache write', () => {
      const token = 'expired-5h-header-token';
      const reset = 1_700_000_000;
      fs.mkdirSync(cacheDir(), { recursive: true });
      fs.writeFileSync(
        cachePathForToken(token),
        JSON.stringify({
          ts: reset - 60,
          headers: {
            'anthropic-ratelimit-unified-5h-status': 'rejected',
            'anthropic-ratelimit-unified-5h-reset': String(reset),
          },
        }),
      );

      const snapshot = readRateLimit(token);
      if (snapshot === null) throw new Error('Expected a rate limit snapshot');
      expect(snapshot?.fiveHourRejected).toBe(true);
      expect(isFiveHourRejectionActive(snapshot, reset + 1)).toBe(false);
    });

    it('should mark snapshot as rejected when 7d status header is rejected', () => {
      const token = 'rejected-7d-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '50',
        'anthropic-ratelimit-unified-7d-status': 'rejected',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '100',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.rejected).toBe(true);
      expect(snapshot?.sevenDayRejected).toBe(true);
      expect(snapshot?.fiveHourRejected).toBe(false);
      expect(snapshot?.unifiedRejected).toBe(false);
    });

    it('should not mark snapshot as rejected when no status header is rejected', () => {
      const token = 'allowed-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '50',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '40',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.rejected).toBe(false);
      expect(snapshot?.unifiedRejected).toBe(false);
      expect(snapshot?.fiveHourRejected).toBe(false);
      expect(snapshot?.sevenDayRejected).toBe(false);
    });

    it('should surface the raw unified status and overage-disabled reason headers', () => {
      const token = 'unified-status-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed_warning',
        'anthropic-ratelimit-unified-overage-disabled-reason': 'out_of_credits',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '50',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '40',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.unifiedStatus).toBe('allowed_warning');
      expect(snapshot?.overageDisabledReason).toBe('out_of_credits');
    });

    it('should expose null for the unified status and overage-disabled reason when absent', () => {
      const token = 'no-unified-status-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '50',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '40',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.unifiedStatus).toBeNull();
      expect(snapshot?.overageDisabledReason).toBeNull();
    });

    it('should return null when file does not exist', () => {
      expect(readRateLimit('never-written-token')).toBeNull();
    });

    it('should return null when file content is malformed JSON', () => {
      const token = 'malformed-token';
      fs.mkdirSync(cacheDir(), { recursive: true });
      fs.writeFileSync(cachePathForToken(token), '{not json');
      expect(readRateLimit(token)).toBeNull();
    });

    it('should treat array header values as the first element', () => {
      const token = 'array-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': ['1700000000', 'ignored'],
        'anthropic-ratelimit-unified-5h-utilization': ['55', 'ignored'],
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '10',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.fiveHourUtilization).toBe(55);
      expect(snapshot?.fiveHourReset).toBe(1700000000);
    });

    it('should default modelWeeklyLimits to an empty object when none are recorded', () => {
      const token = 'no-model-limits-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '10',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '5',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.modelWeeklyLimits).toEqual({});
    });

    it('should expose ts as lastUpdatedEpoch in the snapshot', () => {
      const token = 'ts-snapshot-token';
      const before = Date.now() / 1000;
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '10',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '5',
      });
      const after = Date.now() / 1000;
      const snapshot = readRateLimit(token);
      expect(snapshot).not.toBeNull();
      if (snapshot === null) return;
      expect(snapshot.lastUpdatedEpoch).toBeGreaterThanOrEqual(before);
      expect(snapshot.lastUpdatedEpoch).toBeLessThanOrEqual(after);
    });

    it('should default lastUpdatedEpoch to 0 when the stored payload has no ts field', () => {
      const token = 'no-ts-token';
      fs.mkdirSync(cacheDir(), { recursive: true });
      fs.writeFileSync(
        cachePathForToken(token),
        JSON.stringify({
          headers: {
            'anthropic-ratelimit-unified-status': 'allowed',
            'anthropic-ratelimit-unified-5h-status': 'allowed',
            'anthropic-ratelimit-unified-5h-reset': '1700000000',
            'anthropic-ratelimit-unified-5h-utilization': '10',
            'anthropic-ratelimit-unified-7d-status': 'allowed',
            'anthropic-ratelimit-unified-7d-reset': '1700100000',
            'anthropic-ratelimit-unified-7d-utilization': '5',
          },
        }),
      );
      const snapshot = readRateLimit(token);
      expect(snapshot).not.toBeNull();
      if (snapshot === null) return;
      expect(snapshot.lastUpdatedEpoch).toBe(0);
    });
  });

  describe('writeRateLimit stores all anthropic-ratelimit-* headers', () => {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value);

    const readStoredHeaders = (token: string): Record<string, unknown> => {
      const filePath = cachePathForToken(token);
      const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (isRecord(raw) && isRecord(raw.headers)) {
        return raw.headers;
      }
      return {};
    };

    it('should store any anthropic-ratelimit-* header present in the response', () => {
      const token = 'extra-header-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '10',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '5',
        'anthropic-ratelimit-unified-reset': '1700000000',
        'anthropic-ratelimit-requests-limit': '100',
        'anthropic-ratelimit-requests-remaining': '99',
        'content-type': 'application/json',
      });
      const storedHeaders = readStoredHeaders(token);
      expect(storedHeaders['anthropic-ratelimit-unified-reset']).toBe(
        '1700000000',
      );
      expect(storedHeaders['anthropic-ratelimit-requests-limit']).toBe('100');
      expect(storedHeaders['anthropic-ratelimit-requests-remaining']).toBe(
        '99',
      );
      expect(storedHeaders['content-type']).toBeUndefined();
    });

    it('should not store non-anthropic-ratelimit headers', () => {
      const token = 'non-ratelimit-header-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '10',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '5',
        'x-request-id': 'abc123',
        'content-type': 'application/json',
        'transfer-encoding': 'chunked',
      });
      const storedHeaders = readStoredHeaders(token);
      expect(storedHeaders['x-request-id']).toBeUndefined();
      expect(storedHeaders['content-type']).toBeUndefined();
      expect(storedHeaders['transfer-encoding']).toBeUndefined();
    });
  });

  describe('writeRateLimit preserves previous values when response has no anthropic-ratelimit-* headers', () => {
    it('should not write any file when no previous cache exists and headers contain no anthropic-ratelimit-*', () => {
      const token = '429-no-headers-no-prior-token';
      writeRateLimit(token, {
        'content-type': 'application/json',
      });
      expect(fs.existsSync(cachePathForToken(token))).toBe(false);
      expect(readRateLimit(token)).toBeNull();
    });

    it('should preserve the previous cache when a later response carries no anthropic-ratelimit-* headers (429 without headers)', () => {
      const token = '429-no-headers-with-prior-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '42',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '17',
      });
      const beforeContent = fs.readFileSync(cachePathForToken(token), 'utf8');
      writeRateLimit(token, {
        'content-type': 'application/json',
        'anthropic-organization-id': 'org-1',
      });
      const afterContent = fs.readFileSync(cachePathForToken(token), 'utf8');
      expect(afterContent).toBe(beforeContent);
      const snapshot = readRateLimit(token);
      expect(snapshot?.fiveHourUtilization).toBe(42);
      expect(snapshot?.fiveHourReset).toBe(1700000000);
      expect(snapshot?.sevenDayUtilization).toBe(17);
      expect(snapshot?.sevenDayReset).toBe(1700100000);
      expect(snapshot?.unifiedRejected).toBe(false);
      expect(snapshot?.fiveHourRejected).toBe(false);
      expect(snapshot?.sevenDayRejected).toBe(false);
      expect(snapshot?.blocked).toBe(false);
      expect(snapshot?.rejected).toBe(false);
    });

    it('should overwrite the previous cache when the response carries anthropic-ratelimit-* headers regardless of status code (429 with headers)', () => {
      jest.spyOn(Date, 'now').mockReturnValue(1699990000000);
      const token = '429-with-headers-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '42',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '17',
      });
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-5h-status': 'rejected',
        'anthropic-ratelimit-unified-5h-reset': '1700050000',
        'anthropic-ratelimit-unified-5h-utilization': '100',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '60',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.unifiedRejected).toBe(true);
      expect(snapshot?.fiveHourRejected).toBe(true);
      expect(snapshot?.fiveHourUtilization).toBe(100);
      expect(snapshot?.fiveHourReset).toBe(1700050000);
      expect(snapshot?.sevenDayUtilization).toBe(60);
    });

    it('should overwrite the previous cache when a 200 response carries anthropic-ratelimit-* headers (200 with headers)', () => {
      const token = '200-with-headers-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-5h-status': 'rejected',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '100',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '60',
      });
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700050000',
        'anthropic-ratelimit-unified-5h-utilization': '30',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '20',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.unifiedRejected).toBe(false);
      expect(snapshot?.fiveHourRejected).toBe(false);
      expect(snapshot?.fiveHourUtilization).toBe(30);
      expect(snapshot?.fiveHourReset).toBe(1700050000);
      expect(snapshot?.sevenDayUtilization).toBe(20);
      expect(snapshot?.rejected).toBe(false);
    });

    it('should not modify any header value based on response status code', () => {
      const token = 'no-status-based-mutation-token';
      const inputHeaders: Record<string, string> = {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '42',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '17',
      };
      writeRateLimit(token, inputHeaders);
      const raw: unknown = JSON.parse(
        fs.readFileSync(cachePathForToken(token), 'utf8'),
      );
      const isRecord = (value: unknown): value is Record<string, unknown> =>
        value !== null && typeof value === 'object' && !Array.isArray(value);
      if (!isRecord(raw) || !isRecord(raw.headers)) {
        throw new Error('expected stored cache to contain headers object');
      }
      for (const [key, expectedValue] of Object.entries(inputHeaders)) {
        expect(raw.headers[key]).toBe(expectedValue);
      }
    });
  });

  describe('writeRateLimit records a cooldown on a 429 with no anthropic-ratelimit-* headers', () => {
    it('should set blockedUntilEpoch using the default cooldown when no Retry-After header is present', () => {
      const token = '429-no-headers-default-cooldown-token';
      const before = Date.now() / 1000;
      writeRateLimit(token, { 'content-type': 'application/json' }, 429);
      const after = Date.now() / 1000;
      const snapshot = readRateLimit(token);
      expect(snapshot).not.toBeNull();
      expect(snapshot?.blockedUntilEpoch).toBeGreaterThanOrEqual(
        before + HEADERLESS_429_DEFAULT_COOLDOWN_SECONDS,
      );
      expect(snapshot?.blockedUntilEpoch).toBeLessThanOrEqual(
        after + HEADERLESS_429_DEFAULT_COOLDOWN_SECONDS,
      );
    });

    it('should honor the Retry-After header when present', () => {
      const token = '429-no-headers-retry-after-token';
      const retryAfterSeconds = 120;
      const before = Date.now() / 1000;
      writeRateLimit(
        token,
        { 'content-type': 'application/json', 'retry-after': '120' },
        429,
      );
      const after = Date.now() / 1000;
      const snapshot = readRateLimit(token);
      expect(snapshot?.blockedUntilEpoch).toBeGreaterThanOrEqual(
        before + retryAfterSeconds,
      );
      expect(snapshot?.blockedUntilEpoch).toBeLessThanOrEqual(
        after + retryAfterSeconds,
      );
    });

    it('should clamp the cooldown to the maximum when Retry-After is very large', () => {
      const token = '429-no-headers-clamp-token';
      const before = Date.now() / 1000;
      writeRateLimit(
        token,
        { 'content-type': 'application/json', 'retry-after': '99999' },
        429,
      );
      const after = Date.now() / 1000;
      const snapshot = readRateLimit(token);
      expect(snapshot?.blockedUntilEpoch).toBeGreaterThanOrEqual(
        before + HEADERLESS_429_MAX_COOLDOWN_SECONDS,
      );
      expect(snapshot?.blockedUntilEpoch).toBeLessThanOrEqual(
        after + HEADERLESS_429_MAX_COOLDOWN_SECONDS,
      );
    });

    it('should preserve the previous last-good snapshot while adding the cooldown', () => {
      const token = '429-no-headers-preserve-snapshot-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '42',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '17',
      });
      writeRateLimit(token, { 'content-type': 'application/json' }, 429);
      const snapshot = readRateLimit(token);
      expect(snapshot?.fiveHourUtilization).toBe(42);
      expect(snapshot?.fiveHourReset).toBe(1700000000);
      expect(snapshot?.sevenDayUtilization).toBe(17);
      expect(snapshot?.sevenDayReset).toBe(1700100000);
      expect(snapshot?.rejected).toBe(false);
      expect(snapshot?.blocked).toBe(false);
      expect(snapshot?.blockedUntilEpoch).toBeGreaterThan(Date.now() / 1000);
    });

    it('should clear the cooldown when a later header-bearing response arrives', () => {
      const token = '429-then-normal-clears-cooldown-token';
      writeRateLimit(token, { 'content-type': 'application/json' }, 429);
      expect(readRateLimit(token)?.blockedUntilEpoch).toBeGreaterThan(
        Date.now() / 1000,
      );
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '30',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '20',
      });
      expect(readRateLimit(token)?.blockedUntilEpoch).toBe(0);
    });

    it('should not write any cooldown for a headerless response that is not a 429', () => {
      const token = '500-no-headers-no-cooldown-token';
      writeRateLimit(token, { 'content-type': 'application/json' }, 500);
      expect(fs.existsSync(cachePathForToken(token))).toBe(false);
      expect(readRateLimit(token)).toBeNull();
    });
  });

  describe('writeRateLimit records an auth-failure cooldown on a 401 response', () => {
    it('should set blockedUntilEpoch to 24 hours from now when no prior cache exists', () => {
      const token = '401-no-prior-cache-token';
      const before = Date.now() / 1000;
      writeRateLimit(token, {}, 401);
      const after = Date.now() / 1000;
      const snapshot = readRateLimit(token);
      expect(snapshot).not.toBeNull();
      expect(snapshot?.blockedUntilEpoch).toBeGreaterThanOrEqual(
        before + 86400,
      );
      expect(snapshot?.blockedUntilEpoch).toBeLessThanOrEqual(after + 86400);
    });

    it('should preserve the previous last-good snapshot while adding the auth-failure cooldown', () => {
      const token = '401-preserve-snapshot-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '42',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '17',
      });
      writeRateLimit(token, {}, 401);
      const snapshot = readRateLimit(token);
      expect(snapshot?.fiveHourUtilization).toBe(42);
      expect(snapshot?.fiveHourReset).toBe(1700000000);
      expect(snapshot?.blockedUntilEpoch).toBeGreaterThan(Date.now() / 1000);
    });

    it('should keep the auth-failure block active when a subsequent response with rate-limit headers arrives', () => {
      const token = '401-then-headers-token';
      writeRateLimit(token, {}, 401);
      const blocked = readRateLimit(token);
      expect(blocked?.blockedUntilEpoch).toBeGreaterThan(Date.now() / 1000);

      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '42',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '17',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.fiveHourUtilization).toBe(42);
      expect(snapshot?.blockedUntilEpoch).toBeGreaterThan(Date.now() / 1000);
    });
  });

  describe('parseModelRateLimitsFromBody', () => {
    it('should extract a rejected seven_day_sonnet limit from a rate_limit event body', () => {
      const body =
        'event: error\n' +
        'data: {"status":"rejected","resetsAt":1779642000,"rateLimitType":"seven_day_sonnet","overageStatus":"rejected"}\n\n';
      expect(parseModelRateLimitsFromBody(body)).toEqual({
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
      });
    });

    it('should extract multiple distinct rate limit types', () => {
      const body =
        'data: {"status":"rejected","resetsAt":1779642000,"rateLimitType":"seven_day_sonnet"}\n' +
        'data: {"status":"allowed","resetsAt":1779700000,"rateLimitType":"seven_day"}\n';
      expect(parseModelRateLimitsFromBody(body)).toEqual({
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
        seven_day: { rejected: false, resetsAt: 1779700000 },
      });
    });

    it('should return an empty object when no rate limit information is present', () => {
      const body =
        'event: message_start\n' +
        'data: {"type":"message_start","message":{"id":"msg_1"}}\n\n';
      expect(parseModelRateLimitsFromBody(body)).toEqual({});
    });

    it('should ignore entries that lack a numeric resetsAt', () => {
      const body =
        'data: {"status":"rejected","rateLimitType":"seven_day_sonnet"}\n';
      expect(parseModelRateLimitsFromBody(body)).toEqual({});
    });
  });

  describe('writeModelRateLimit', () => {
    it('should persist model weekly limits readable by readRateLimit', () => {
      const token = 'model-limit-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '10',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '5',
      });
      writeModelRateLimit(token, {
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.modelWeeklyLimits).toEqual({
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
      });
      expect(snapshot?.fiveHourUtilization).toBe(10);
    });

    it('should preserve previously recorded model limits when headers are rewritten', () => {
      const token = 'preserve-token';
      writeModelRateLimit(token, {
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
      });
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '1700000000',
        'anthropic-ratelimit-unified-5h-utilization': '20',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '1700100000',
        'anthropic-ratelimit-unified-7d-utilization': '5',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.modelWeeklyLimits).toEqual({
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
      });
      expect(snapshot?.fiveHourUtilization).toBe(20);
    });

    it('should merge new model limits with existing ones', () => {
      const token = 'merge-token';
      writeModelRateLimit(token, {
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
      });
      writeModelRateLimit(token, {
        seven_day: { rejected: false, resetsAt: 1779700000 },
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.modelWeeklyLimits).toEqual({
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
        seven_day: { rejected: false, resetsAt: 1779700000 },
      });
    });

    it('should not write a file when there are no limits to record', () => {
      const token = 'empty-limits-token';
      writeModelRateLimit(token, {});
      expect(readRateLimit(token)).toBeNull();
    });
  });

  describe('isFableModel', () => {
    it('should return true for the fable model id', () => {
      expect(isFableModel('claude-fable-5')).toBe(true);
    });

    it('should be case insensitive', () => {
      expect(isFableModel('Claude-FABLE-5')).toBe(true);
    });

    it('should return false for sonnet and opus models', () => {
      expect(isFableModel('claude-sonnet-4-6')).toBe(false);
      expect(isFableModel('claude-opus-4-8')).toBe(false);
    });

    it('should return false for a null model', () => {
      expect(isFableModel(null)).toBe(false);
    });
  });

  describe('writeFableRejection', () => {
    it('should persist a rejected fable weekly limit readable by readRateLimit', () => {
      const token = 'fable-rejection-token';
      const nowEpochSeconds = Date.now() / 1000;
      writeFableRejection(token, 120);
      const snapshot = readRateLimit(token);
      const fableLimit = snapshot?.modelWeeklyLimits[FABLE_LIMIT_TYPE];
      expect(fableLimit?.rejected).toBe(true);
      expect(fableLimit?.resetsAt).toBeGreaterThanOrEqual(
        nowEpochSeconds + 120,
      );
      expect(fableLimit?.resetsAt).toBeLessThanOrEqual(
        nowEpochSeconds + 120 + 5,
      );
    });

    it('should cap the reset from an oversized retry-after at the max cooldown', () => {
      const token = 'fable-rejection-cap-token';
      const nowEpochSeconds = Date.now() / 1000;
      writeFableRejection(token, HEADERLESS_429_MAX_COOLDOWN_SECONDS + 10_000);
      const fableLimit =
        readRateLimit(token)?.modelWeeklyLimits[FABLE_LIMIT_TYPE];
      expect(fableLimit?.resetsAt).toBeLessThanOrEqual(
        nowEpochSeconds + HEADERLESS_429_MAX_COOLDOWN_SECONDS + 5,
      );
    });

    it('should use the default cooldown when retry-after is absent', () => {
      const token = 'fable-rejection-default-token';
      const nowEpochSeconds = Date.now() / 1000;
      writeFableRejection(token, null);
      const fableLimit =
        readRateLimit(token)?.modelWeeklyLimits[FABLE_LIMIT_TYPE];
      expect(fableLimit?.resetsAt).toBeGreaterThanOrEqual(
        nowEpochSeconds + HEADERLESS_429_DEFAULT_COOLDOWN_SECONDS,
      );
      expect(fableLimit?.resetsAt).toBeLessThanOrEqual(
        nowEpochSeconds + HEADERLESS_429_DEFAULT_COOLDOWN_SECONDS + 5,
      );
    });

    it('should preserve other model weekly limits already recorded', () => {
      const token = 'fable-rejection-merge-token';
      writeModelRateLimit(token, {
        seven_day_sonnet: { rejected: true, resetsAt: 1779642000 },
      });
      writeFableRejection(token, 90);
      const limits = readRateLimit(token)?.modelWeeklyLimits;
      expect(limits?.seven_day_sonnet).toEqual({
        rejected: true,
        resetsAt: 1779642000,
      });
      expect(limits?.[FABLE_LIMIT_TYPE]?.rejected).toBe(true);
    });

    it('should use the seven-day reset for resetsAt when provided instead of the retry-after cooldown', () => {
      const token = 'fable-rejection-sevenday-reset-token';
      const sevenDayReset = 1893456000;
      writeFableRejection(token, 120, sevenDayReset);
      const fableLimit =
        readRateLimit(token)?.modelWeeklyLimits[FABLE_LIMIT_TYPE];
      expect(fableLimit?.rejected).toBe(true);
      expect(fableLimit?.resetsAt).toBe(sevenDayReset);
    });

    it('should fall back to the retry-after cooldown when the seven-day reset is null', () => {
      const token = 'fable-rejection-null-reset-token';
      const nowEpochSeconds = Date.now() / 1000;
      writeFableRejection(token, 120, null);
      const fableLimit =
        readRateLimit(token)?.modelWeeklyLimits[FABLE_LIMIT_TYPE];
      expect(fableLimit?.resetsAt).toBeGreaterThanOrEqual(
        nowEpochSeconds + 120,
      );
      expect(fableLimit?.resetsAt).toBeLessThanOrEqual(
        nowEpochSeconds + 120 + 5,
      );
    });
  });

  describe('parseSevenDayRejection', () => {
    it('should report a rejection and the reset epoch when the 7-day status is rejected', () => {
      expect(
        parseSevenDayRejection({
          'anthropic-ratelimit-unified-7d-status': 'rejected',
          'anthropic-ratelimit-unified-7d-reset': '1893456000',
        }),
      ).toEqual({ sevenDayRejected: true, sevenDayReset: 1893456000 });
    });

    it('should report no rejection when only the 5-hour status is rejected', () => {
      expect(
        parseSevenDayRejection({
          'anthropic-ratelimit-unified-5h-status': 'rejected',
          'anthropic-ratelimit-unified-7d-status': 'allowed',
        }),
      ).toEqual({ sevenDayRejected: false, sevenDayReset: null });
    });

    it('should report no rejection when no rate-limit headers are present', () => {
      expect(parseSevenDayRejection({})).toEqual({
        sevenDayRejected: false,
        sevenDayReset: null,
      });
    });

    it('should return a null reset when the 7-day status is rejected but no reset header is present', () => {
      expect(
        parseSevenDayRejection({
          'anthropic-ratelimit-unified-7d-status': 'rejected',
        }),
      ).toEqual({ sevenDayRejected: true, sevenDayReset: null });
    });

    it('should pick the first value when a header is an array', () => {
      expect(
        parseSevenDayRejection({
          'anthropic-ratelimit-unified-7d-status': ['rejected', 'allowed'],
          'anthropic-ratelimit-unified-7d-reset': ['1893456000'],
        }),
      ).toEqual({ sevenDayRejected: true, sevenDayReset: 1893456000 });
    });
  });

  describe('writeSubscriptionDisabled', () => {
    it('should persist subscriptionDisabledEpoch to the cache file', () => {
      const token = 'sub-disabled-token';
      writeSubscriptionDisabled(token);
      const filePath = cachePathForToken(token);
      const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const epoch = isRecord(raw) ? raw.subscriptionDisabledEpoch : undefined;
      expect(typeof epoch).toBe('number');
    });

    it('should preserve existing cache fields when writing subscriptionDisabledEpoch', () => {
      const token = 'sub-disabled-preserve-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '2000100',
        'anthropic-ratelimit-unified-5h-utilization': '0.1',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '2000200',
        'anthropic-ratelimit-unified-7d-utilization': '0.1',
      });
      writeSubscriptionDisabled(token);
      const snapshot = readRateLimit(token);
      expect(snapshot?.subscriptionDisabled).toBe(true);
      expect(snapshot?.fiveHourReset).toBe(2000100);
    });
  });

  describe('readRateLimit subscriptionDisabled', () => {
    it('returns subscriptionDisabled: true after writeSubscriptionDisabled is called', () => {
      const token = 'sub-disabled-read-token';
      writeSubscriptionDisabled(token);
      const snapshot = readRateLimit(token);
      expect(snapshot?.subscriptionDisabled).toBe(true);
    });

    it('returns subscriptionDisabled: false when no subscriptionDisabledEpoch is in the cache', () => {
      const token = 'sub-not-disabled-token';
      writeRateLimit(token, {
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': '2000100',
        'anthropic-ratelimit-unified-5h-utilization': '0.1',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': '2000200',
        'anthropic-ratelimit-unified-7d-utilization': '0.1',
      });
      const snapshot = readRateLimit(token);
      expect(snapshot?.subscriptionDisabled).toBe(false);
    });

    it('returns subscriptionDisabled: true while within the cooldown window', () => {
      const token = 'sub-disabled-within-cooldown-token';
      const nowEpochSeconds = Date.now() / 1000;
      writeSubscriptionDisabledEpoch(
        token,
        nowEpochSeconds - (PERMISSION_DISABLED_COOLDOWN_SECONDS - 60),
      );
      const snapshot = readRateLimit(token);
      expect(snapshot?.subscriptionDisabled).toBe(true);
    });

    it('returns subscriptionDisabled: false once the cooldown window has elapsed', () => {
      const token = 'sub-disabled-cooldown-elapsed-token';
      const nowEpochSeconds = Date.now() / 1000;
      writeSubscriptionDisabledEpoch(
        token,
        nowEpochSeconds - (PERMISSION_DISABLED_COOLDOWN_SECONDS + 60),
      );
      const snapshot = readRateLimit(token);
      expect(snapshot?.subscriptionDisabled).toBe(false);
    });
  });

  describe('writeRateLimit preserves subscriptionDisabledEpoch across header writes', () => {
    const headerBearingResponse: Record<string, string> = {
      'anthropic-ratelimit-unified-status': 'allowed',
      'anthropic-ratelimit-unified-5h-status': 'allowed',
      'anthropic-ratelimit-unified-5h-reset': '2000100',
      'anthropic-ratelimit-unified-5h-utilization': '0.1',
      'anthropic-ratelimit-unified-7d-status': 'allowed',
      'anthropic-ratelimit-unified-7d-reset': '2000200',
      'anthropic-ratelimit-unified-7d-utilization': '0.1',
    };

    it('keeps subscriptionDisabled: true after a later header-bearing 200 response', () => {
      const token = 'sub-disabled-then-200-token';
      writeSubscriptionDisabled(token);
      writeRateLimit(token, headerBearingResponse, 200);
      const snapshot = readRateLimit(token);
      expect(snapshot?.subscriptionDisabled).toBe(true);
      expect(snapshot?.fiveHourReset).toBe(2000100);
    });

    it('keeps subscriptionDisabled: true after a later header-bearing 429 response', () => {
      const token = 'sub-disabled-then-429-token';
      writeSubscriptionDisabled(token);
      writeRateLimit(token, headerBearingResponse, 429);
      const snapshot = readRateLimit(token);
      expect(snapshot?.subscriptionDisabled).toBe(true);
    });

    it('still excludes the token from selection after a header-bearing response', () => {
      const token = 'sub-disabled-then-200-selection-token';
      writeSubscriptionDisabled(token);
      writeRateLimit(token, headerBearingResponse, 200);
      const snapshot = readRateLimit(token);
      const useCase = new OauthTokenSelectUseCase();
      const result = useCase.run(
        [
          {
            name: 'disabled-token',
            token,
            snapshot:
              snapshot === null
                ? null
                : {
                    fiveHourUtilization: snapshot.fiveHourUtilization,
                    fiveHourReset: snapshot.fiveHourReset,
                    sevenDayUtilization: snapshot.sevenDayUtilization,
                    sevenDayReset: snapshot.sevenDayReset,
                  },
            subscriptionDisabled: snapshot?.subscriptionDisabled ?? false,
            unifiedRejected: snapshot?.unifiedRejected ?? false,
            fableRejected: false,
            blockedUntilEpoch: 0,
          },
        ],
        Date.now() / 1000,
      );
      expect(result.selected).toBeNull();
      expect(result.metrics[0]?.eligible).toBe(false);
      expect(result.metrics[0]?.exclusionReason).toBe(
        'organization has disabled Claude subscription access for Claude Code',
      );
    });
  });
});

describe('RateLimitCache seven-day rejection', () => {
  const SEVEN_DAY_NOW = 1_800_000_000;
  const TOKEN = 'seven-day-token';
  let tempDir: string;
  const originalXdg = process.env.XDG_CACHE_HOME;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratelimit-seven-day-'));
    process.env.XDG_CACHE_HOME = tempDir;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalXdg === undefined) {
      delete process.env.XDG_CACHE_HOME;
    } else {
      process.env.XDG_CACHE_HOME = originalXdg;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    {
      description: 'sets the seven-day rejection when none is recorded',
      existingResetsAt: null,
      newResetsAt: SEVEN_DAY_NOW + 100,
      expectedResetsAt: SEVEN_DAY_NOW + 100,
    },
    {
      description: 'keeps the later recorded reset when an earlier one arrives',
      existingResetsAt: SEVEN_DAY_NOW + 300,
      newResetsAt: SEVEN_DAY_NOW + 100,
      expectedResetsAt: SEVEN_DAY_NOW + 300,
    },
    {
      description: 'moves the reset later when a later one arrives',
      existingResetsAt: SEVEN_DAY_NOW + 100,
      newResetsAt: SEVEN_DAY_NOW + 300,
      expectedResetsAt: SEVEN_DAY_NOW + 300,
    },
  ])(
    'writeSevenDayRejection $description',
    ({ existingResetsAt, newResetsAt, expectedResetsAt }) => {
      if (existingResetsAt !== null) {
        writeSevenDayRejection(TOKEN, existingResetsAt);
      }
      writeSevenDayRejection(TOKEN, newResetsAt);

      expect(readRateLimit(TOKEN)?.modelWeeklyLimits.seven_day).toEqual({
        rejected: true,
        resetsAt: expectedResetsAt,
      });
    },
  );

  it('keeps the other payload fields when recording the seven-day rejection', () => {
    writeRateLimit(TOKEN, {
      'anthropic-ratelimit-unified-5h-status': 'allowed',
      'anthropic-ratelimit-unified-5h-reset': '1700000000',
      'anthropic-ratelimit-unified-5h-utilization': '42',
    });

    writeSevenDayRejection(TOKEN, SEVEN_DAY_NOW + 100);

    const snapshot = readRateLimit(TOKEN);
    expect(snapshot?.fiveHourUtilization).toBe(42);
    expect(snapshot?.modelWeeklyLimits.seven_day).toEqual({
      rejected: true,
      resetsAt: SEVEN_DAY_NOW + 100,
    });
  });

  it.each([
    {
      description: 'writeFiveHourRejection',
      write: (token: string, resetsAt: number) =>
        writeFiveHourRejection(token, resetsAt),
      rejection: { fiveHourRejectedUntilEpoch: SEVEN_DAY_NOW + 100 },
    },
    {
      description: 'writeSevenDayRejection',
      write: (token: string, resetsAt: number) =>
        writeSevenDayRejection(token, resetsAt),
      rejection: {
        modelWeeklyLimits: {
          seven_day: { rejected: true, resetsAt: SEVEN_DAY_NOW + 100 },
        },
      },
    },
  ])(
    '$description writes complete JSON through a temporary file',
    ({ write, rejection }) => {
      const filePath = cachePathForToken(TOKEN);
      const renameCalls: [fs.PathLike, fs.PathLike][] = [];
      const realRenameSync: typeof fs.renameSync = fs.renameSync;
      const renameSpy = jest
        .spyOn(fs, 'renameSync')
        .mockImplementation((source, destination) => {
          renameCalls.push([source, destination]);
          const temporaryContent = fs.readFileSync(source, 'utf8');
          const temporaryPayload: unknown = JSON.parse(temporaryContent);
          expect(temporaryPayload).toEqual(expect.objectContaining(rejection));
          return realRenameSync(source, destination);
        });

      write(TOKEN, SEVEN_DAY_NOW + 100);

      expect(renameSpy).toHaveBeenCalledTimes(1);
      expect(renameCalls[0]?.[1]).toBe(filePath);
      expect(renameCalls[0]?.[0]).not.toBe(filePath);
      const sourcePath = renameCalls[0]?.[0];
      if (typeof sourcePath !== 'string')
        throw new Error('Expected a string path');
      expect(path.dirname(sourcePath)).toBe(path.dirname(filePath));
      expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual(
        expect.objectContaining(rejection),
      );
    },
  );

  it('preserves existing fields and removes the temporary file after writing a seven-day rejection', () => {
    writeFiveHourRejection(TOKEN, SEVEN_DAY_NOW + 50);

    writeSevenDayRejection(TOKEN, SEVEN_DAY_NOW + 100);

    const snapshot = readRateLimit(TOKEN);
    expect(snapshot?.fiveHourRejectedUntilEpoch).toBe(SEVEN_DAY_NOW + 50);
    expect(snapshot?.modelWeeklyLimits.seven_day).toEqual({
      rejected: true,
      resetsAt: SEVEN_DAY_NOW + 100,
    });
    expect(
      fs.readdirSync(cacheDir()).some((name) => name.endsWith('.tmp')),
    ).toBe(false);
  });

  it.each([
    {
      description: 'writeFiveHourRejection',
      write: (token: string, resetsAt: number) =>
        writeFiveHourRejection(token, resetsAt),
    },
    {
      description: 'writeSevenDayRejection',
      write: (token: string, resetsAt: number) =>
        writeSevenDayRejection(token, resetsAt),
    },
  ])(
    '$description propagates a rename error without changing the state file',
    ({ write }) => {
      const filePath = cachePathForToken(TOKEN);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const previousContent = JSON.stringify({ existing: 'value' });
      fs.writeFileSync(filePath, previousContent);
      const renameError = new Error('recognisable rename failure');
      jest.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw renameError;
      });

      expect(() => write(TOKEN, SEVEN_DAY_NOW + 100)).toThrow(renameError);
      expect(fs.readFileSync(filePath, 'utf8')).toBe(previousContent);
    },
  );

  it('keeps the seven-day rejection through a later header write', () => {
    writeSevenDayRejection(TOKEN, SEVEN_DAY_NOW + 100);

    writeRateLimit(TOKEN, {
      'anthropic-ratelimit-unified-status': 'allowed',
      'anthropic-ratelimit-unified-5h-status': 'allowed',
      'anthropic-ratelimit-unified-5h-reset': '1700000000',
      'anthropic-ratelimit-unified-5h-utilization': '42',
      'anthropic-ratelimit-unified-7d-status': 'allowed_warning',
      'anthropic-ratelimit-unified-7d-reset': '1700100000',
      'anthropic-ratelimit-unified-7d-utilization': '17',
    });

    expect(readRateLimit(TOKEN)?.modelWeeklyLimits.seven_day).toEqual({
      rejected: true,
      resetsAt: SEVEN_DAY_NOW + 100,
    });
  });

  it.each([
    {
      description:
        'a non-rejected seven_day body entry keeps the stored rejection',
      body: { seven_day: { rejected: false, resetsAt: SEVEN_DAY_NOW + 200 } },
      expected: { rejected: true, resetsAt: SEVEN_DAY_NOW + 100 },
    },
    {
      description: 'a rejected seven_day body entry sets the rejection',
      body: { seven_day: { rejected: true, resetsAt: SEVEN_DAY_NOW + 300 } },
      expected: { rejected: true, resetsAt: SEVEN_DAY_NOW + 300 },
    },
  ])('writeModelRateLimit with $description', ({ body, expected }) => {
    writeSevenDayRejection(TOKEN, SEVEN_DAY_NOW + 100);

    writeModelRateLimit(TOKEN, body);

    expect(readRateLimit(TOKEN)?.modelWeeklyLimits.seven_day).toEqual(expected);
  });

  it('keeps the seven-day rejection active after a non-rejected body write', () => {
    writeSevenDayRejection(TOKEN, SEVEN_DAY_NOW + 100);

    writeModelRateLimit(TOKEN, {
      seven_day: { rejected: false, resetsAt: SEVEN_DAY_NOW + 200 },
    });

    expect(
      isSevenDayModelRejectionActive(
        { modelWeeklyLimits: readRateLimit(TOKEN)?.modelWeeklyLimits ?? {} },
        SEVEN_DAY_NOW,
      ),
    ).toBe(true);
  });

  it('applies other limit types from a body write that also carries a non-rejected seven_day entry', () => {
    writeSevenDayRejection(TOKEN, SEVEN_DAY_NOW + 100);

    writeModelRateLimit(TOKEN, {
      seven_day: { rejected: false, resetsAt: SEVEN_DAY_NOW + 200 },
      seven_day_fable: { rejected: true, resetsAt: SEVEN_DAY_NOW + 400 },
    });

    expect(readRateLimit(TOKEN)?.modelWeeklyLimits.seven_day_fable).toEqual({
      rejected: true,
      resetsAt: SEVEN_DAY_NOW + 400,
    });
  });

  it.each([
    {
      description: 'is false when no seven-day entry exists',
      modelWeeklyLimits: {},
      expected: false,
    },
    {
      description: 'is false when the seven-day entry is not rejected',
      modelWeeklyLimits: {
        seven_day: { rejected: false, resetsAt: SEVEN_DAY_NOW + 100 },
      },
      expected: false,
    },
    {
      description: 'is true when rejected and the reset is after now',
      modelWeeklyLimits: {
        seven_day: { rejected: true, resetsAt: SEVEN_DAY_NOW + 100 },
      },
      expected: true,
    },
    {
      description: 'is true when rejected and the reset equals now',
      modelWeeklyLimits: {
        seven_day: { rejected: true, resetsAt: SEVEN_DAY_NOW },
      },
      expected: true,
    },
    {
      description: 'is false when rejected and the reset is before now',
      modelWeeklyLimits: {
        seven_day: { rejected: true, resetsAt: SEVEN_DAY_NOW - 1 },
      },
      expected: false,
    },
  ])(
    'isSevenDayModelRejectionActive $description',
    ({ modelWeeklyLimits, expected }) => {
      expect(
        isSevenDayModelRejectionActive({ modelWeeklyLimits }, SEVEN_DAY_NOW),
      ).toBe(expected);
    },
  );

  it.each([
    {
      description: 'is false when the token has no cache entry',
      seedResetsAt: null,
      expected: false,
    },
    {
      description: 'is true when the seven-day rejection is active',
      seedResetsAt: SEVEN_DAY_NOW + 100,
      expected: true,
    },
    {
      description: 'is false when the seven-day rejection has expired',
      seedResetsAt: SEVEN_DAY_NOW - 1,
      expected: false,
    },
  ])(
    'buildOauthTokenCandidates sevenDayRejected $description',
    ({ seedResetsAt, expected }) => {
      if (seedResetsAt !== null) {
        writeSevenDayRejection(TOKEN, seedResetsAt);
      }

      const candidates = buildOauthTokenCandidates(
        [{ name: 'account', token: TOKEN }],
        cacheDir(),
        SEVEN_DAY_NOW,
      );

      expect(candidates[0]?.sevenDayRejected).toBe(expected);
    },
  );
});
