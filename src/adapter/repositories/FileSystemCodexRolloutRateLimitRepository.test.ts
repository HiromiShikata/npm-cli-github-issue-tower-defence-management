import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileSystemCodexRolloutRateLimitRepository } from './FileSystemCodexRolloutRateLimitRepository';

const sevenDayLine = (timestamp: string, usedPercent: number): string =>
  JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        primary: {
          used_percent: usedPercent,
          window_minutes: 10080,
          resets_at: 1795004568,
        },
        secondary: null,
      },
    },
  });

const writeRollout = (
  filePath: string,
  lines: string[],
  mtimeEpochSeconds: number,
): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.join('\n') + '\n');
  fs.utimesSync(filePath, mtimeEpochSeconds, mtimeEpochSeconds);
};

const usageLimitLine = JSON.stringify({
  timestamp: '2026-12-01T10:00:01.000Z',
  type: 'event_msg',
  payload: {
    type: 'task_complete',
    error: {
      message: 'You have hit your usage limit.',
      codex_error_info: 'usage_limit_exceeded',
    },
  },
});

describe('FileSystemCodexRolloutRateLimitRepository', () => {
  let codexHome: string;

  beforeEach(() => {
    codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-rollout-'));
  });

  afterEach(() => {
    fs.rmSync(codexHome, { recursive: true, force: true });
  });

  it('returns null with no errors when the Codex home has no rollout files', () => {
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result).toEqual({ observation: null, errorMessages: [] });
  });

  it('reads the newest rollout by modification time across sessions', () => {
    writeRollout(
      path.join(codexHome, 'sessions', '2026', '11', '17', 'rollout-old.jsonl'),
      [sevenDayLine('2026-11-17T10:00:00.000Z', 5)],
      1795000000,
    );
    writeRollout(
      path.join(codexHome, 'sessions', '2026', '11', '18', 'rollout-new.jsonl'),
      [sevenDayLine('2026-11-18T02:16:17.179Z', 11)],
      1795100000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result.observation).toEqual({
      capturedAt: '2026-11-18T02:16:17.179Z',
      usedPercent: 11,
      resetsAtEpochSeconds: 1795004568,
    });
    expect(result.errorMessages).toEqual([]);
  });

  it('includes rollouts that were moved to sessions-archive', () => {
    writeRollout(
      path.join(
        codexHome,
        'sessions-archive',
        '2026',
        '11',
        '18',
        'rollout-archived.jsonl',
      ),
      [sevenDayLine('2026-11-18T03:00:00.000Z', 7)],
      1795100000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result.observation?.usedPercent).toBe(7);
  });

  it('finds the 7-day event only within the bounded tail of a file', () => {
    const padding = 'x'.repeat(4096);
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-tail-miss.jsonl'),
      [sevenDayLine('2026-11-18T02:00:00.000Z', 9), padding],
      1795100000,
    );
    const result = new FileSystemCodexRolloutRateLimitRepository({
      maxFilesToRead: 20,
      tailBytes: 512,
    }).readLatestSevenDayRateLimit(codexHome);
    expect(result).toEqual({ observation: null, errorMessages: [] });
  });

  it('falls back to an older rollout and reports the unreadable newer one', () => {
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-old.jsonl'),
      [sevenDayLine('2026-11-17T10:00:00.000Z', 5)],
      1795000000,
    );
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-corrupt.jsonl'),
      ['{"payload":{"rate_limits":{"primary":'],
      1795100000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result.observation?.usedPercent).toBe(5);
    expect(result.errorMessages).toHaveLength(1);
    expect(result.errorMessages[0]).toContain('rollout-corrupt.jsonl');
  });

  it('reports the error and no observation when every readable rollout is corrupt', () => {
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-corrupt.jsonl'),
      ['{"payload":{"rate_limits":{"primary":'],
      1795100000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result.observation).toBeNull();
    expect(result.errorMessages).toHaveLength(1);
  });

  it('returns the older seven-day observation when the newest rollouts have no seven-day window', () => {
    const noWindowLine = (timestamp: string): string =>
      JSON.stringify({
        timestamp,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: null,
          rate_limits: {
            limit_id: 'premium',
            limit_name: null,
            primary: null,
            secondary: null,
            credits: {
              has_credits: false,
              unlimited: false,
              balance: '0E-10',
            },
          },
        },
      });
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-at-limit-older-valid.jsonl'),
      [sevenDayLine('2026-11-29T10:00:00.000Z', 100)],
      1795000000,
    );
    for (let index = 0; index < 40; index += 1) {
      writeRollout(
        path.join(codexHome, 'sessions', `rollout-at-limit-${index}.jsonl`),
        [
          noWindowLine('2026-12-01T10:00:00.000Z'),
          JSON.stringify({
            timestamp: '2026-12-01T10:00:01.000Z',
            type: 'event_msg',
            payload: { type: 'task_complete', error: { message: 'limit' } },
          }),
        ],
        1795100000 + index,
      );
    }
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result).toEqual({
      observation: {
        capturedAt: '2026-11-29T10:00:00.000Z',
        usedPercent: 100,
        resetsAtEpochSeconds: 1795004568,
      },
      errorMessages: [],
    });
  });

  it.each([
    {
      name: 'does not read beyond maxFilesToRead',
      maxFilesToRead: 3,
      expectedUsedPercent: null,
    },
    {
      name: 'reads exactly maxFilesToRead files',
      maxFilesToRead: 4,
      expectedUsedPercent: 100,
    },
  ])(
    '$name when the newer rollouts have no seven-day window',
    ({ maxFilesToRead, expectedUsedPercent }) => {
      for (let index = 0; index < 3; index += 1) {
        writeRollout(
          path.join(codexHome, 'sessions', `rollout-newer-${index}.jsonl`),
          [
            JSON.stringify({
              timestamp: '2026-12-01T10:00:00.000Z',
              type: 'event_msg',
              payload: {
                type: 'token_count',
                rate_limits: { primary: null, secondary: null },
              },
            }),
          ],
          1795200000 + index,
        );
      }
      writeRollout(
        path.join(codexHome, 'sessions', 'rollout-older-valid.jsonl'),
        [sevenDayLine('2026-11-29T10:00:00.000Z', 100)],
        1795000000,
      );
      const result = new FileSystemCodexRolloutRateLimitRepository({
        maxFilesToRead,
      }).readLatestSevenDayRateLimit(codexHome);
      expect(result.observation?.usedPercent ?? null).toBe(expectedUsedPercent);
      expect(result.errorMessages).toEqual([]);
    },
  );

  it('stops at the first valid observation and does not read older rollouts', () => {
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-older-corrupt.jsonl'),
      ['{"payload":{"rate_limits":{"primary":'],
      1795000000,
    );
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-newest-valid.jsonl'),
      [sevenDayLine('2026-11-30T10:00:00.000Z', 40)],
      1795100000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result.observation?.usedPercent).toBe(40);
    expect(result.errorMessages).toEqual([]);
  });

  it('reports the reset time of the latest usage-limit line in the newest rollout', () => {
    const limitLine = (resetText: string): string =>
      JSON.stringify({
        timestamp: '2026-12-01T10:00:01.000Z',
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          error: {
            message: `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${resetText}.`,
            codex_error_info: 'usage_limit_exceeded',
          },
        },
      });
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-two-limits.jsonl'),
      [limitLine('Dec 1st, 2026 9:00 PM'), limitLine('Dec 2nd, 2026 12:23 PM')],
      1795200000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result.usageLimitResetsAtEpochSeconds).toBe(
      Date.UTC(2026, 11, 2, 12, 23) / 1000,
    );
  });

  it('reports the reset time parsed from the usage-limit message', () => {
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-limit-with-reset.jsonl'),
      [
        JSON.stringify({
          timestamp: '2026-12-01T10:00:01.000Z',
          type: 'event_msg',
          payload: {
            type: 'task_complete',
            error: {
              message:
                'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 2nd, 2026 12:23 PM.',
              codex_error_info: 'usage_limit_exceeded',
            },
          },
        }),
      ],
      1795200000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result).toEqual({
      observation: null,
      errorMessages: [],
      usageLimitReached: true,
      usageLimitResetsAtEpochSeconds: Date.UTC(2026, 11, 2, 12, 23) / 1000,
    });
  });

  it.each([
    {
      name: 'flags the usage limit when the newest rollout ends with usage_limit_exceeded and no observation exists',
      newestLines: [usageLimitLine],
      olderLines: [],
      expected: {
        observation: null,
        errorMessages: [],
        usageLimitReached: true,
        usageLimitResetsAtEpochSeconds: null,
      },
    },
    {
      name: 'returns the older observation and does not flag the limit when one exists',
      newestLines: [usageLimitLine],
      olderLines: [sevenDayLine('2026-11-29T10:00:00.000Z', 100)],
      expected: {
        observation: {
          capturedAt: '2026-11-29T10:00:00.000Z',
          usedPercent: 100,
          resetsAtEpochSeconds: 1795004568,
        },
        errorMessages: [],
      },
    },
    {
      name: 'does not flag the limit when the newest rollout carries no usage-limit error',
      newestLines: [sevenDayLine('2026-12-01T10:00:00.000Z', 12)],
      olderLines: [],
      expected: {
        observation: {
          capturedAt: '2026-12-01T10:00:00.000Z',
          usedPercent: 12,
          resetsAtEpochSeconds: 1795004568,
        },
        errorMessages: [],
      },
    },
  ])('$name', ({ newestLines, olderLines, expected }) => {
    if (olderLines.length > 0) {
      writeRollout(
        path.join(codexHome, 'sessions', 'rollout-older.jsonl'),
        olderLines,
        1795000000,
      );
    }
    writeRollout(
      path.join(codexHome, 'sessions', 'rollout-newest.jsonl'),
      newestLines,
      1795200000,
    );
    const result =
      new FileSystemCodexRolloutRateLimitRepository().readLatestSevenDayRateLimit(
        codexHome,
      );
    expect(result).toEqual(expected);
  });
});
