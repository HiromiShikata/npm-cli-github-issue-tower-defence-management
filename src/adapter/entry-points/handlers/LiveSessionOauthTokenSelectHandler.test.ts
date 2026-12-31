import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ClaudeLiveSession,
  ClaudeLiveSessionRepository,
} from '../../../domain/usecases/adapter-interfaces/ClaudeLiveSessionRepository';
import {
  DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
  LiveSessionOauthTokenSelectUseCase,
} from '../../../domain/usecases/LiveSessionOauthTokenSelectUseCase';
import { SEVEN_DAY_SPEND_DEADLINE_HOURS } from '../../../domain/usecases/OauthTokenSelectUseCase';
import type { DisabledTokenListSource } from '../../proxy/TokenListLoader';
import { FABLE_LIMIT_TYPE, hashToken } from '../../proxy/RateLimitCache';
import { LiveSessionOauthTokenSelectHandler } from './LiveSessionOauthTokenSelectHandler';
import {
  previousDispatchRecordPathOf,
  readPreviousDispatchRecord,
  tokenFingerprintOf,
} from './previousDispatchOauthToken';

const NOW = 2_000_000;
const HOUR = 3600;
const DAY = 86400;

type FakeHeaders = {
  fiveHourUtilization: number;
  fiveHourReset: number;
  sevenDayUtilization: number;
  sevenDayReset: number;
};

class FakeClaudeLiveSessionRepository implements ClaudeLiveSessionRepository {
  constructor(private readonly sessions: ClaudeLiveSession[]) {}

  listLiveSessions = (): ClaudeLiveSession[] => this.sessions;
}

describe('LiveSessionOauthTokenSelectHandler', () => {
  let tempDir: string;
  let cacheDirectory: string;
  let logsDirectory: string;
  let tokenListPath: string;
  const originalTokenListEnv =
    process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
  const originalCacheEnv = process.env.TDPM_RATELIMIT_CACHE_DIR;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'select-live-token-'));
    cacheDirectory = path.join(tempDir, 'cache');
    fs.mkdirSync(cacheDirectory, { recursive: true });
    logsDirectory = path.join(tempDir, 'logs');
    fs.mkdirSync(logsDirectory, { recursive: true });
    tokenListPath = path.join(tempDir, 'tokens.json');
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    delete process.env.TDPM_RATELIMIT_CACHE_DIR;
  });

  afterEach(() => {
    if (originalTokenListEnv === undefined) {
      delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    } else {
      process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = originalTokenListEnv;
    }
    if (originalCacheEnv === undefined) {
      delete process.env.TDPM_RATELIMIT_CACHE_DIR;
    } else {
      process.env.TDPM_RATELIMIT_CACHE_DIR = originalCacheEnv;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const writeTokenList = (entries: { name: string; token: string }[]): void => {
    fs.writeFileSync(tokenListPath, JSON.stringify(entries));
  };

  const writeCache = (token: string, headers: FakeHeaders): void => {
    const payload = {
      ts: NOW,
      headers: {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': String(headers.fiveHourReset),
        'anthropic-ratelimit-unified-5h-utilization': String(
          headers.fiveHourUtilization,
        ),
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': String(headers.sevenDayReset),
        'anthropic-ratelimit-unified-7d-utilization': String(
          headers.sevenDayUtilization,
        ),
      },
      modelWeeklyLimits: {},
    };
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken(token)}.json`),
      JSON.stringify(payload),
    );
  };

  const writeSubscriptionDisabledCache = (
    token: string,
    epochSeconds: number = Date.now() / 1000,
  ): void => {
    const payload = { subscriptionDisabledEpoch: epochSeconds };
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken(token)}.json`),
      JSON.stringify(payload),
    );
  };

  const writeCacheWithHeaders = (
    token: string,
    headers: Record<string, string>,
  ): void => {
    const payload = { ts: NOW, headers, modelWeeklyLimits: {} };
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken(token)}.json`),
      JSON.stringify(payload),
    );
  };

  const writeRecord = (record: unknown): void => {
    fs.writeFileSync(
      previousDispatchRecordPathOf(cacheDirectory),
      JSON.stringify(record),
    );
  };

  const eligibleHeaders = (sevenDayReset: number): FakeHeaders => ({
    fiveHourUtilization: 0.1,
    fiveHourReset: NOW + HOUR,
    sevenDayUtilization: 0.1,
    sevenDayReset,
  });

  const runSelection = (sessionName: string | null) =>
    buildHandler([]).handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
      sessionName,
    });

  const buildHandler = (
    sessions: ClaudeLiveSession[] = [],
  ): LiveSessionOauthTokenSelectHandler =>
    new LiveSessionOauthTokenSelectHandler(
      new LiveSessionOauthTokenSelectUseCase(),
      new FakeClaudeLiveSessionRepository(sessions),
    );

  const writeFableRejectionCache = (token: string, resetsAt: number): void => {
    const payload = {
      ts: NOW,
      headers: {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': String(NOW + HOUR),
        'anthropic-ratelimit-unified-5h-utilization': '0.1',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': String(NOW + DAY),
        'anthropic-ratelimit-unified-7d-utilization': '0.1',
      },
      modelWeeklyLimits: {
        [FABLE_LIMIT_TYPE]: { rejected: true, resetsAt },
      },
    };
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken(token)}.json`),
      JSON.stringify(payload),
    );
  };

  const writeSevenDayRejectionCache = (
    token: string,
    resetsAt: number,
  ): void => {
    const payload = {
      ts: NOW,
      headers: {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': String(NOW + HOUR),
        'anthropic-ratelimit-unified-5h-utilization': '0.1',
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': String(NOW + DAY),
        'anthropic-ratelimit-unified-7d-utilization': '0.1',
      },
      modelWeeklyLimits: {
        seven_day: { rejected: true, resetsAt },
      },
    };
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken(token)}.json`),
      JSON.stringify(payload),
    );
  };

  it('excludes a token whose fable marker is set even when it is unoccupied', () => {
    writeTokenList([
      { name: 'fable-out', token: 'fake-fable-out' },
      { name: 'active', token: 'fake-active' },
    ]);
    writeFableRejectionCache('fake-fable-out', NOW + HOUR);
    writeCache('fake-active', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('active');
    expect(output.diagnostics.join('\n')).toContain(
      'fable weekly limit exhausted',
    );
  });

  it('selects the only fallback candidate despite a future rate-limit block', () => {
    writeTokenList([
      { name: 'rate-limited', token: 'fake-rate-limited' },
      { name: 'seven-day-rejected', token: 'fake-seven-day-rejected' },
    ]);
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken('fake-rate-limited')}.json`),
      JSON.stringify({
        ts: NOW,
        blockedUntilEpoch: NOW + HOUR,
        headers: {
          'anthropic-ratelimit-unified-status': 'allowed',
          'anthropic-ratelimit-unified-5h-status': 'allowed',
          'anthropic-ratelimit-unified-5h-reset': String(NOW + HOUR),
          'anthropic-ratelimit-unified-5h-utilization': '0.1',
          'anthropic-ratelimit-unified-7d-status': 'allowed',
          'anthropic-ratelimit-unified-7d-reset': String(NOW + DAY),
          'anthropic-ratelimit-unified-7d-utilization': '0.1',
        },
        modelWeeklyLimits: {},
      }),
    );
    writeSevenDayRejectionCache('fake-seven-day-rejected', NOW + HOUR);

    const output = runSelection(null);

    expect(output.selectedName).toBe('rate-limited');
  });

  it.each([
    {
      description: 'while the seven-day rejection is active',
      resetsAt: NOW + DAY,
      expected: 'account-b',
    },
    {
      description: 'after the seven-day rejection has expired',
      resetsAt: NOW - HOUR,
      expected: 'account-a',
    },
  ])('selects the correct account $description', ({ resetsAt, expected }) => {
    writeTokenList([
      { name: 'account-a', token: 'fake-account-a' },
      { name: 'account-b', token: 'fake-account-b' },
    ]);
    writeSevenDayRejectionCache('fake-account-a', resetsAt);
    writeCache('fake-account-b', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const output = buildHandler([]).handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe(expected);
  });

  const writeSevenDayCacheWithFiveHour = (
    token: string,
    fiveHourUtilization: number,
    sevenDayResetsAt: number,
  ): void => {
    const payload = {
      ts: NOW,
      headers: {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-5h-status': 'allowed',
        'anthropic-ratelimit-unified-5h-reset': String(NOW + HOUR),
        'anthropic-ratelimit-unified-5h-utilization':
          String(fiveHourUtilization),
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': String(NOW + DAY),
        'anthropic-ratelimit-unified-7d-utilization': '0.1',
      },
      modelWeeklyLimits: {
        seven_day: { rejected: true, resetsAt: sevenDayResetsAt },
      },
    };
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken(token)}.json`),
      JSON.stringify(payload),
    );
  };

  it('selects the seven-day-rejected token by the existing order when every token is seven-day rejected', () => {
    writeTokenList([
      { name: 'busy-seven', token: 'fake-busy-seven' },
      { name: 'free-seven', token: 'fake-free-seven' },
    ]);
    writeSevenDayCacheWithFiveHour('fake-busy-seven', 0.5, NOW + DAY);
    writeSevenDayCacheWithFiveHour('fake-free-seven', 0.1, NOW + DAY);

    const output = buildHandler([]).handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('busy-seven');
  });

  it('prefers a token without an active seven day rejection over a seven-day-rejected token with more headroom', () => {
    writeTokenList([
      { name: 'seven-day-rejected', token: 'fake-seven-day-headroom' },
      { name: 'no-seven-day', token: 'fake-no-seven-day' },
    ]);
    writeSevenDayCacheWithFiveHour('fake-seven-day-headroom', 0.1, NOW + DAY);
    writeCache('fake-no-seven-day', {
      fiveHourUtilization: 0.99,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const output = buildHandler([]).handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('no-seven-day');
  });

  it('selects the token with fewer live sessions when seven day reset epochs are equal', () => {
    writeTokenList([
      { name: 'busy', token: 'fake-busy' },
      { name: 'idle', token: 'fake-idle' },
    ]);
    writeCache('fake-busy', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + 2 * DAY,
    });
    writeCache('fake-idle', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + 2 * DAY,
    });

    const handler = buildHandler([
      { token: 'fake-busy', sessionKey: 'session-a' },
    ]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('idle');
    expect(output.selectedToken).toBe('fake-idle');
    expect(output.diagnostics.join('\n')).toContain(
      'busy: 1/4 live session(s)',
    );
  });

  it('selects the token with the earliest seven day reset epoch', () => {
    writeTokenList([
      { name: 'highUtilization', token: 'fake-high' },
      { name: 'lowUtilization', token: 'fake-low' },
    ]);
    writeCache('fake-high', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.5,
      sevenDayReset: NOW + 6 * DAY,
    });
    writeCache('fake-low', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + 2 * DAY,
    });

    const handler = buildHandler([
      { token: 'fake-high', sessionKey: 'session-a' },
      { token: 'fake-low', sessionKey: 'session-b' },
    ]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('lowUtilization');
  });

  it('dedupes child processes that share a session id when counting occupancy', () => {
    writeTokenList([
      { name: 'oneSession', token: 'fake-one' },
      { name: 'twoSessions', token: 'fake-two' },
    ]);
    writeCache('fake-one', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + 2 * DAY,
    });
    writeCache('fake-two', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + 6 * DAY,
    });

    const handler = buildHandler([
      { token: 'fake-one', sessionKey: 'session-a' },
      { token: 'fake-one', sessionKey: 'session-a' },
      { token: 'fake-two', sessionKey: 'session-b' },
      { token: 'fake-two', sessionKey: 'session-c' },
    ]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('oneSession');
  });

  it('selects an unoccupied token whose five hour window is only 10% free while it is under its concurrent session limit of one', () => {
    writeTokenList([
      { name: 'narrowFiveHour', token: 'fake-narrow' },
      { name: 'free', token: 'fake-free' },
    ]);
    writeCache('fake-narrow', {
      fiveHourUtilization: 0.9,
      fiveHourReset: NOW + 5 * HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + 7 * DAY,
    });
    writeCache('fake-free', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + 5 * HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + 7 * DAY,
    });

    const handler = buildHandler([
      { token: 'fake-free', sessionKey: 'session-a' },
    ]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('narrowFiveHour');
  });

  it('selects a token whose five hour window is 10% free and seven day window is 2% free and names it in the diagnostic without leaking the token', () => {
    writeTokenList([{ name: 'busy', token: 'fake-busy' }]);
    writeCache('fake-busy', {
      fiveHourUtilization: 0.9,
      fiveHourReset: NOW + 5 * HOUR,
      sevenDayUtilization: 0.98,
      sevenDayReset: NOW + 7 * DAY,
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedToken).toBe('fake-busy');
    expect(output.selectedName).toBe('busy');
    const diagnostics = output.diagnostics.join('\n');
    expect(diagnostics).toContain('Selected busy (');
    expect(diagnostics).not.toContain('No eligible token');
    expect(diagnostics).not.toContain('fake-busy');
  });

  it('selects a token with 4% seven day free on the normal path and explains the seven day reset first ordering', () => {
    writeTokenList([{ name: 'fallbackToken', token: 'fake-fallback' }]);
    writeCache('fake-fallback', {
      fiveHourUtilization: 0.5,
      fiveHourReset: NOW + 5 * HOUR,
      sevenDayUtilization: 0.96,
      sevenDayReset: NOW + 7 * DAY,
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('fallbackToken');
    const diagnostics = output.diagnostics.join('\n');
    expect(diagnostics).not.toContain('via fallback');
    expect(diagnostics).toContain('Selected fallbackToken (');
    expect(diagnostics).toContain('ordered by 7d reset soonest first');
    expect(diagnostics).toContain(
      `sessions needed to spend 7d by ${SEVEN_DAY_SPEND_DEADLINE_HOURS}h before reset:`,
    );
  });

  it('reports the sessions needed to spend the 7d window by 72 hours before reset in the candidate trace', () => {
    writeTokenList([{ name: 'needed', token: 'fake-needed' }]);
    writeCache('fake-needed', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.09,
      sevenDayReset: NOW + Math.round(81.1 * HOUR),
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.diagnostics.join('\n')).toContain(
      `sessions needed to spend 7d by ${SEVEN_DAY_SPEND_DEADLINE_HOURS}h before reset: 34`,
    );
  });

  it('describes the three-step rule and the sevenDayShareConsumedPerSessionHour in the selected line', () => {
    writeTokenList([{ name: 'described', token: 'fake-described' }]);
    writeCache('fake-described', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.09,
      sevenDayReset: NOW + Math.round(81.1 * HOUR),
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    const selectedLine = output.diagnostics.find((line) =>
      line.startsWith('Selected described ('),
    );
    expect(selectedLine).toContain('ordered by 7d reset soonest first');
    expect(selectedLine).toContain(
      `sessions needed to spend its 7d window by ${SEVEN_DAY_SPEND_DEADLINE_HOURS}h before reset`,
    );
    expect(selectedLine).toContain(
      `${DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS.sevenDayShareConsumedPerSessionHour} of the 7d window per session-hour`,
    );
  });

  it('returns the token on the selected path when an eligible token exists', () => {
    writeTokenList([{ name: 'free', token: 'fake-free' }]);
    writeCache('fake-free', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedToken).toBe('fake-free');
    expect(output.selectedName).toBe('free');
    expect(output.diagnostics.join('\n')).not.toContain('No eligible token');
  });

  it('includes the selection weight in the diagnostic line for each candidate', () => {
    writeTokenList([{ name: 'foo', token: 'fake-foo' }]);
    writeCache('fake-foo', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    const diagnostics = output.diagnostics.join('\n');
    expect(diagnostics).toMatch(/foo:.*, weight 1 ->/);
  });

  it('returns a diagnostic when no token list path is resolvable', () => {
    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: null,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedToken).toBeNull();
    expect(output.diagnostics.join('\n')).toContain('No token list path');
  });

  it('returns a diagnostic when the token list file has no usable entries', () => {
    fs.writeFileSync(tokenListPath, JSON.stringify([]));

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedToken).toBeNull();
    expect(output.diagnostics.join('\n')).toContain('No usable token entries');
  });

  it('excludes a subscription-disabled token even when it has zero live sessions', () => {
    writeTokenList([
      { name: 'disabled', token: 'fake-disabled' },
      { name: 'active', token: 'fake-active' },
    ]);
    writeSubscriptionDisabledCache('fake-disabled');
    writeCache('fake-active', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const handler = buildHandler([
      { token: 'fake-active', sessionKey: 'session-a' },
    ]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('active');
    expect(output.diagnostics.join('\n')).toContain(
      'organization has disabled Claude subscription access for Claude Code',
    );
  });

  it('excludes a unified-rejected token even when it has zero live sessions', () => {
    writeTokenList([
      { name: 'rejected', token: 'fake-rejected' },
      { name: 'active', token: 'fake-active' },
    ]);
    writeCacheWithHeaders('fake-rejected', {
      'anthropic-ratelimit-unified-status': 'rejected',
      'anthropic-ratelimit-unified-5h-status': 'allowed',
      'anthropic-ratelimit-unified-5h-reset': String(NOW + HOUR),
      'anthropic-ratelimit-unified-5h-utilization': '0.1',
      'anthropic-ratelimit-unified-7d-status': 'allowed',
      'anthropic-ratelimit-unified-7d-reset': String(NOW + DAY),
      'anthropic-ratelimit-unified-7d-utilization': '0.1',
    });
    writeCache('fake-active', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const handler = buildHandler([
      { token: 'fake-active', sessionKey: 'session-a' },
    ]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('active');
    expect(output.diagnostics.join('\n')).toContain('rejected');
  });

  it('returns null and a no-eligible-token diagnostic when every token is unusable', () => {
    writeTokenList([
      { name: 'disabled', token: 'fake-disabled' },
      { name: 'rejected', token: 'fake-rejected' },
    ]);
    writeSubscriptionDisabledCache('fake-disabled');
    writeCacheWithHeaders('fake-rejected', {
      'anthropic-ratelimit-unified-status': 'rejected',
      'anthropic-ratelimit-unified-5h-status': 'allowed',
      'anthropic-ratelimit-unified-5h-reset': String(NOW + HOUR),
      'anthropic-ratelimit-unified-5h-utilization': '0.1',
      'anthropic-ratelimit-unified-7d-status': 'allowed',
      'anthropic-ratelimit-unified-7d-reset': String(NOW + DAY),
      'anthropic-ratelimit-unified-7d-utilization': '0.1',
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedToken).toBeNull();
    expect(output.selectedName).toBeNull();
    expect(output.diagnostics.join('\n')).toContain('No eligible token');
  });

  it('excludes an auth-failed token (blockedUntilEpoch in the future) in favour of a healthy token', () => {
    writeTokenList([
      { name: 'authFailed', token: 'fake-auth-failed' },
      { name: 'active', token: 'fake-active' },
    ]);
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken('fake-auth-failed')}.json`),
      JSON.stringify({ blockedUntilEpoch: NOW + DAY }),
    );
    writeCache('fake-active', {
      fiveHourUtilization: 0.1,
      fiveHourReset: NOW + HOUR,
      sevenDayUtilization: 0.1,
      sevenDayReset: NOW + DAY,
    });

    const handler = buildHandler([]);
    const output = handler.handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
    });

    expect(output.selectedName).toBe('active');
    expect(output.diagnostics.join('\n')).toContain('auth failure');
  });

  it.each([
    {
      description: 'at the inclusive one-hour boundary',
      endTime: NOW - HOUR,
      expected: 'previous',
    },
    {
      description: 'one second beyond the one-hour boundary',
      endTime: NOW - HOUR - 1,
      expected: 'fallback',
    },
  ])('AC1/AC2 $description', ({ endTime, expected }) => {
    writeTokenList([
      { name: 'previous', token: 'fake-previous' },
      { name: 'fallback', token: 'fake-fallback' },
    ]);
    writeCache('fake-previous', eligibleHeaders(NOW + 6 * DAY));
    writeCache('fake-fallback', eligibleHeaders(NOW + DAY));
    writeRecord({
      session: {
        tokenFingerprint: tokenFingerprintOf('fake-previous'),
        selectedAtEpochSeconds: NOW - DAY,
        lastDispatchEndedAtEpochSeconds: endTime,
      },
    });

    const output = runSelection('session');

    expect(output.selectedName).toBe(expected);
    if (expected === 'previous') {
      expect(output.diagnostics.join('\n')).toEqual(
        expect.stringContaining('previous'),
      );
      expect(output.diagnostics.join('\n')).toEqual(
        expect.stringContaining(tokenFingerprintOf('fake-previous')),
      );
    } else {
      expect(output.diagnostics.join('\n')).not.toContain('Kept previous');
    }
  });

  it.each([
    {
      description: 'when the preferred token has no concurrency headroom',
      sessions: Array.from({ length: 10 }, (_value, index) => ({
        token: 'fake-previous',
        sessionKey: `session-${index}`,
      })),
      endTime: NOW - 1,
    },
    {
      description: 'when the recorded dispatch end is stale',
      sessions: [],
      endTime: NOW - HOUR - 1,
    },
    {
      description: 'when the record has no dispatch end',
      sessions: [],
      endTime: null,
    },
  ])(
    'AC2 uses the existing selection order $description',
    ({ sessions, endTime }) => {
      writeTokenList([
        { name: 'previous', token: 'fake-previous' },
        { name: 'fallback', token: 'fake-fallback' },
      ]);
      writeCache('fake-previous', eligibleHeaders(NOW + 6 * DAY));
      writeCache('fake-fallback', eligibleHeaders(NOW + DAY));
      writeRecord({
        session: {
          tokenFingerprint: tokenFingerprintOf('fake-previous'),
          selectedAtEpochSeconds: NOW,
          ...(endTime === null
            ? {}
            : { lastDispatchEndedAtEpochSeconds: endTime }),
        },
      });

      const output = buildHandler(sessions).handle({
        tokenListJsonPath: tokenListPath,
        cacheDirectory,
        logsDirectory,
        nowEpochSeconds: NOW,
        selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
        sessionName: 'session',
      });

      expect(output.selectedName).toBe('fallback');
    },
  );

  it.each([
    {
      description: 'and falls back to the other token',
      fallbackUsable: true,
      expected: 'fallback',
    },
    {
      description: 'and selects nothing when no other token is usable',
      fallbackUsable: false,
      expected: null,
    },
  ])(
    'does not reuse the token that ended the previous dispatch with an API error $description',
    ({ fallbackUsable, expected }) => {
      writeTokenList([
        { name: 'previous', token: 'fake-previous' },
        { name: 'fallback', token: 'fake-fallback' },
      ]);
      writeCache('fake-previous', eligibleHeaders(NOW + 6 * DAY));
      if (fallbackUsable) {
        writeCache('fake-fallback', eligibleHeaders(NOW + DAY));
      } else {
        writeSubscriptionDisabledCache('fake-fallback');
      }
      writeRecord({
        session: {
          tokenFingerprint: tokenFingerprintOf('fake-previous'),
          selectedAtEpochSeconds: NOW - 60,
          lastDispatchEndedAtEpochSeconds: NOW - 30,
          apiErrorTokenFingerprint: tokenFingerprintOf('fake-previous'),
        },
      });

      const output = buildHandler([]).handle({
        tokenListJsonPath: tokenListPath,
        cacheDirectory,
        logsDirectory,
        nowEpochSeconds: NOW,
        selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
        sessionName: 'session',
      });

      expect(output.selectedName).toBe(expected);
      expect(output.diagnostics.join('\n')).toContain(
        `${tokenFingerprintOf('fake-previous')} ended the previous dispatch`,
      );
    },
  );

  it('AC3 does not read or write a record when sessionName is null', () => {
    writeTokenList([{ name: 'free', token: 'fake-free' }]);
    writeCache('fake-free', eligibleHeaders(NOW + DAY));

    const output = runSelection(null);

    expect(output.selectedToken).toBe('fake-free');
    expect(fs.existsSync(previousDispatchRecordPathOf(cacheDirectory))).toBe(
      false,
    );
  });

  it('continues selecting after an unreadable or corrupt record and reports its path', () => {
    writeTokenList([{ name: 'free', token: 'fake-free' }]);
    writeCache('fake-free', eligibleHeaders(NOW + DAY));
    const recordPath = previousDispatchRecordPathOf(cacheDirectory);
    fs.mkdirSync(recordPath);

    const unreadableOutput = runSelection('session');
    expect(unreadableOutput.selectedToken).toBe('fake-free');
    expect(unreadableOutput.diagnostics.join('\n')).toContain(recordPath);

    fs.rmSync(recordPath, { recursive: true });
    fs.writeFileSync(recordPath, '{');
    const corruptOutput = runSelection('session');
    expect(corruptOutput.selectedToken).toBe('fake-free');
    expect(corruptOutput.diagnostics.join('\n')).toContain(recordPath);
  });

  it('reports an unmatched fingerprint once and still returns the normal selection', () => {
    writeTokenList([{ name: 'free', token: 'fake-free' }]);
    writeCache('fake-free', eligibleHeaders(NOW + DAY));
    const unmatchedFingerprint = tokenFingerprintOf('fake-unmatched');
    writeRecord({
      session: {
        tokenFingerprint: unmatchedFingerprint,
        selectedAtEpochSeconds: NOW,
        lastDispatchEndedAtEpochSeconds: NOW - 1,
      },
    });

    const output = runSelection('session');
    const matchingDiagnostics = output.diagnostics.filter((line) =>
      line.includes(unmatchedFingerprint),
    );

    expect(output.selectedToken).toBe('fake-free');
    expect(matchingDiagnostics).toHaveLength(1);
    expect(matchingDiagnostics[0]).toContain('no candidate');
  });

  it('tolerates a legacy fingerprint, falls back, and overwrites it with the new fingerprint', () => {
    const selectedToken = 'fake-free';
    const legacyFingerprint = crypto
      .createHash('sha256')
      .update('legacy-token-not-in-list')
      .digest('hex')
      .slice(0, 16);
    writeTokenList([{ name: 'free', token: selectedToken }]);
    writeCache(selectedToken, eligibleHeaders(NOW + DAY));
    writeRecord({
      session: {
        tokenFingerprint: legacyFingerprint,
        selectedAtEpochSeconds: NOW,
        lastDispatchEndedAtEpochSeconds: NOW - 1,
      },
    });

    const output = runSelection('session');

    expect(output.selectedToken).toBe(selectedToken);
    expect(output.diagnostics.join('\n')).toContain(legacyFingerprint);
    expect(output.diagnostics.join('\n')).toContain(
      'matched no candidate token',
    );
    expect(
      readPreviousDispatchRecord(
        previousDispatchRecordPathOf(cacheDirectory),
        'session',
      ).tokenFingerprint,
    ).toBe(tokenFingerprintOf(selectedToken));
  });

  it('reports a write failure and still returns the selected token', () => {
    writeTokenList([{ name: 'free', token: 'fake-free' }]);
    writeCache('fake-free', eligibleHeaders(NOW + DAY));
    fs.mkdirSync(previousDispatchRecordPathOf(cacheDirectory));

    const output = runSelection('session');

    expect(output.selectedToken).toBe('fake-free');
    expect(output.diagnostics.join('\n')).toContain('previous-dispatch-token');
  });

  it('keeps only the fingerprint when it writes the selected token', () => {
    const token = 'token-value-that-must-not-be-recorded';
    writeTokenList([{ name: 'selected', token }]);
    writeCache(token, eligibleHeaders(NOW + DAY));

    const output = runSelection('session');

    expect(output.selectedToken).toBe(token);
    expect(
      fs.readFileSync(previousDispatchRecordPathOf(cacheDirectory), 'utf8'),
    ).not.toContain(token);
  });

  it('clears a stale dispatch end and does not keep the new token on the next selection', () => {
    const tokenA = 'fake-token-a';
    const tokenB = 'fake-token-b';
    writeTokenList([
      { name: 'tokenA', token: tokenA },
      { name: 'tokenB', token: tokenB },
    ]);
    writeCache(tokenA, eligibleHeaders(NOW + DAY));
    writeCache(tokenB, eligibleHeaders(NOW + 2 * DAY));
    writeRecord({
      session: {
        tokenFingerprint: tokenFingerprintOf(tokenA),
        selectedAtEpochSeconds: NOW - 1200,
        lastDispatchEndedAtEpochSeconds: NOW - 600,
      },
    });

    const firstOutput = buildHandler(
      Array.from({ length: 4 }, (_value, index) => ({
        token: tokenA,
        sessionKey: `occupied-${index}`,
      })),
    ).handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
      sessionName: 'session',
    });

    expect(firstOutput.selectedToken).toBe(tokenB);
    expect(
      readPreviousDispatchRecord(
        previousDispatchRecordPathOf(cacheDirectory),
        'session',
      ).lastDispatchEndedAtEpochSeconds,
    ).toBeNull();

    const secondOutput = buildHandler([]).handle({
      tokenListJsonPath: tokenListPath,
      cacheDirectory,
      logsDirectory,
      nowEpochSeconds: NOW + 100,
      selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
      sessionName: 'session',
    });

    expect(secondOutput.diagnostics.join('\n')).not.toContain(
      'Kept previous dispatch token',
    );
    expect(secondOutput.selectedToken).toBe(tokenA);
  });

  it('reports exactly one diagnostic for an unreadable record during selection', () => {
    writeTokenList([{ name: 'free', token: 'fake-free' }]);
    writeCache('fake-free', eligibleHeaders(NOW + DAY));
    const recordPath = previousDispatchRecordPathOf(cacheDirectory);
    fs.mkdirSync(recordPath);

    const output = runSelection('session');

    expect(
      output.diagnostics.filter((line) => line.includes(recordPath)),
    ).toHaveLength(1);
  });

  describe('disabled subscription token exclusion', () => {
    const TOKEN_A = 'token-a-value';
    const TOKEN_B = 'token-b-value';

    const writeDisabledList = (content: string): string => {
      const disabledPath = path.join(tempDir, 'disabled.json');
      fs.writeFileSync(disabledPath, content);
      return disabledPath;
    };

    const runWithDisabled = (
      disabledTokenList: DisabledTokenListSource | null,
    ) =>
      buildHandler([]).handle({
        tokenListJsonPath: tokenListPath,
        cacheDirectory,
        logsDirectory,
        nowEpochSeconds: NOW,
        selectionSettings: DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
        sessionName: null,
        disabledTokenList,
      });

    it('selects the remaining token and reports the excluded count when a listed token is disabled', () => {
      writeTokenList([
        { name: 'alice', token: TOKEN_A },
        { name: 'bob', token: TOKEN_B },
      ]);
      const disabledPath = writeDisabledList(JSON.stringify([TOKEN_A]));

      const output = runWithDisabled({
        jsonPath: disabledPath,
        required: true,
      });

      expect(output.selectedToken).toBe(TOKEN_B);
      expect(output.selectedName).toBe('bob');
      expect(output.diagnostics).toContain(
        `Excluded 1 token(s) listed as disabled in ${disabledPath}.`,
      );
    });

    it('reports that no token is eligible when every token is listed as disabled', () => {
      writeTokenList([
        { name: 'alice', token: TOKEN_A },
        { name: 'bob', token: TOKEN_B },
      ]);
      const disabledPath = writeDisabledList(
        JSON.stringify([TOKEN_A, TOKEN_B]),
      );

      const output = runWithDisabled({
        jsonPath: disabledPath,
        required: true,
      });

      expect(output.selectedToken).toBeNull();
      expect(output.diagnostics).toContain(
        `Excluded 2 token(s) listed as disabled in ${disabledPath}.`,
      );
      expect(
        output.diagnostics.some((line) =>
          line.startsWith('No eligible token:'),
        ),
      ).toBe(true);
    });

    it('keeps the selection unchanged when the listed token matches no token in the list', () => {
      writeTokenList([
        { name: 'alice', token: TOKEN_A },
        { name: 'bob', token: TOKEN_B },
      ]);
      const withoutDisabled = runWithDisabled(null);
      const disabledPath = writeDisabledList(JSON.stringify(['unknown-token']));

      const withUnmatchedDisabledList = runWithDisabled({
        jsonPath: disabledPath,
        required: true,
      });

      expect(withUnmatchedDisabledList.selectedToken).toBe(
        withoutDisabled.selectedToken,
      );
      expect(withUnmatchedDisabledList.selectedName).toBe(
        withoutDisabled.selectedName,
      );
      expect(withUnmatchedDisabledList.diagnostics).toContain(
        `Excluded 0 token(s) listed as disabled in ${disabledPath}.`,
      );
    });

    it('excludes nothing and adds no diagnostic when the default source file is missing', () => {
      writeTokenList([{ name: 'alice', token: TOKEN_A }]);

      const output = runWithDisabled({
        jsonPath: path.join(tempDir, 'absent-default.json'),
        required: false,
      });

      expect(output.selectedToken).toBe(TOKEN_A);
      expect(
        output.diagnostics.some((line) => line.includes('listed as disabled')),
      ).toBe(false);
    });

    it('excludes nothing when no disabled source is given', () => {
      writeTokenList([{ name: 'alice', token: TOKEN_A }]);

      const output = runWithDisabled(null);

      expect(output.selectedToken).toBe(TOKEN_A);
      expect(
        output.diagnostics.some((line) => line.includes('listed as disabled')),
      ).toBe(false);
    });

    it('throws naming the file, without the token value, when a required disabled file is missing', () => {
      writeTokenList([{ name: 'alice', token: TOKEN_A }]);
      const missingPath = path.join(tempDir, 'missing-explicit.json');

      expect(() =>
        runWithDisabled({ jsonPath: missingPath, required: true }),
      ).toThrow(`Disabled token list file ${missingPath} does not exist`);
    });

    it('reports an empty default source file with its path and selects the same token as with no disabled source', () => {
      writeTokenList([{ name: 'alice', token: TOKEN_A }]);
      const withoutDisabled = runWithDisabled(null);
      const emptyDefaultPath = writeDisabledList('');

      const output = runWithDisabled({
        jsonPath: emptyDefaultPath,
        required: false,
      });

      expect(output.selectedToken).toBe(withoutDisabled.selectedToken);
      expect(output.selectedName).toBe(withoutDisabled.selectedName);
      const linesNamingPath = output.diagnostics.filter((line) =>
        line.includes(emptyDefaultPath),
      );
      expect(linesNamingPath).toContainEqual(expect.stringMatching(/empty/));
    });

    it('excludes the listed token from a default source file and reports the excluded count', () => {
      writeTokenList([
        { name: 'alice', token: TOKEN_A },
        { name: 'bob', token: TOKEN_B },
      ]);
      const defaultPath = writeDisabledList(JSON.stringify([TOKEN_A]));

      const output = runWithDisabled({
        jsonPath: defaultPath,
        required: false,
      });

      expect(output.selectedToken).toBe(TOKEN_B);
      expect(output.selectedName).toBe('bob');
      expect(output.diagnostics).toContain(
        `Excluded 1 token(s) listed as disabled in ${defaultPath}.`,
      );
      expect(output.diagnostics.join('\n')).not.toContain(TOKEN_A);
    });

    it('returns no selection and a no-eligible-token diagnostic when a default source file lists every token', () => {
      writeTokenList([
        { name: 'alice', token: TOKEN_A },
        { name: 'bob', token: TOKEN_B },
      ]);
      const defaultPath = writeDisabledList(JSON.stringify([TOKEN_A, TOKEN_B]));

      const output = runWithDisabled({
        jsonPath: defaultPath,
        required: false,
      });

      expect(output.selectedToken).toBeNull();
      expect(output.selectedName).toBeNull();
      expect(output.diagnostics).toContain(
        `Excluded 2 token(s) listed as disabled in ${defaultPath}.`,
      );
      expect(output.diagnostics).toContainEqual(
        expect.stringMatching(/^No eligible token:/),
      );
      expect(output.diagnostics.join('\n')).not.toContain(TOKEN_A);
      expect(output.diagnostics.join('\n')).not.toContain(TOKEN_B);
    });

    it('throws naming the file when a required disabled file is empty', () => {
      writeTokenList([{ name: 'alice', token: TOKEN_A }]);
      const emptyPath = writeDisabledList('');

      expect(() =>
        runWithDisabled({ jsonPath: emptyPath, required: true }),
      ).toThrow(emptyPath);
    });
  });
});
