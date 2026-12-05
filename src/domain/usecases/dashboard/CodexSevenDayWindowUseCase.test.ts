import {
  CODEX_SEVEN_DAY_WINDOW_MINUTES,
  findLatestCodexSevenDayRateLimit,
  isCodexSevenDayWindowReset,
  codexUsageLimitMessageResetEpochSeconds,
  isCodexUsageLimitExceededLine,
  parseCodexRateLimitLine,
} from './CodexSevenDayWindowUseCase';

const TIMESTAMP = '2026-11-18T02:16:17.179Z';

const window = (
  windowMinutes: number,
  usedPercent: number,
  resetsAt: number,
): Record<string, number> => ({
  used_percent: usedPercent,
  window_minutes: windowMinutes,
  resets_at: resetsAt,
});

const tokenCountLine = (
  timestamp: string,
  rateLimits: Record<string, unknown> | null,
): string =>
  JSON.stringify({
    timestamp,
    ordinal: 163,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: null,
      rate_limits: rateLimits,
    },
  });

const rateLimits = (
  primary: Record<string, number> | null,
  secondary: Record<string, number> | null,
): Record<string, unknown> => ({
  limit_id: 'codex',
  limit_name: null,
  primary,
  secondary,
  credits: null,
  plan_type: 'promax',
  rate_limit_reached_type: null,
});

describe('CODEX_SEVEN_DAY_WINDOW_MINUTES', () => {
  it('is the 7-day window length in minutes', () => {
    expect(CODEX_SEVEN_DAY_WINDOW_MINUTES).toBe(10080);
  });
});

describe('parseCodexRateLimitLine', () => {
  const cases: {
    name: string;
    line: string;
    expected: {
      capturedAt: string;
      usedPercent: number;
      resetsAtEpochSeconds: number;
    } | null;
  }[] = [
    {
      name: 'reads the 7-day window when it is the primary window',
      line: tokenCountLine(
        TIMESTAMP,
        rateLimits(window(10080, 11, 1795004568), null),
      ),
      expected: {
        capturedAt: TIMESTAMP,
        usedPercent: 11,
        resetsAtEpochSeconds: 1795004568,
      },
    },
    {
      name: 'reads the 7-day window when it is the secondary window',
      line: tokenCountLine(
        TIMESTAMP,
        rateLimits(
          window(300, 40, 1795000000),
          window(10080, 25.5, 1795004999),
        ),
      ),
      expected: {
        capturedAt: TIMESTAMP,
        usedPercent: 25.5,
        resetsAtEpochSeconds: 1795004999,
      },
    },
    {
      name: 'returns null when no window is the 7-day window',
      line: tokenCountLine(
        TIMESTAMP,
        rateLimits(window(300, 40, 1795000000), null),
      ),
      expected: null,
    },
    {
      name: 'returns null when rate_limits is null',
      line: tokenCountLine(TIMESTAMP, null),
      expected: null,
    },
    {
      name: 'returns null for a line without rate_limits',
      line: JSON.stringify({
        timestamp: TIMESTAMP,
        type: 'event_msg',
        payload: { type: 'task_complete' },
      }),
      expected: null,
    },
    {
      name: 'returns null when the 7-day window has no numeric used_percent',
      line: tokenCountLine(TIMESTAMP, {
        primary: { window_minutes: 10080, resets_at: 1795004568 },
        secondary: null,
      }),
      expected: null,
    },
  ];

  it.each(cases)('$name', ({ line, expected }) => {
    expect(parseCodexRateLimitLine(line)).toEqual(expected);
  });

  it('throws when a line carrying rate_limits is not valid JSON', () => {
    expect(() =>
      parseCodexRateLimitLine('{"payload":{"rate_limits":{"primary":'),
    ).toThrow();
  });
});

describe('findLatestCodexSevenDayRateLimit', () => {
  it('returns the last 7-day observation scanning from the end', () => {
    const lines = [
      tokenCountLine(
        '2026-11-18T01:00:00.000Z',
        rateLimits(window(10080, 10, 1795004568), null),
      ),
      tokenCountLine(
        '2026-11-18T02:00:00.000Z',
        rateLimits(window(10080, 12, 1795004568), null),
      ),
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }),
    ];
    expect(findLatestCodexSevenDayRateLimit(lines)).toEqual({
      capturedAt: '2026-11-18T02:00:00.000Z',
      usedPercent: 12,
      resetsAtEpochSeconds: 1795004568,
    });
  });

  it('skips newer lines that carry only a 5-hour window', () => {
    const lines = [
      tokenCountLine(
        '2026-11-18T01:00:00.000Z',
        rateLimits(window(10080, 10, 1795004568), null),
      ),
      tokenCountLine(
        '2026-11-18T02:00:00.000Z',
        rateLimits(window(300, 40, 1795000000), null),
      ),
    ];
    expect(findLatestCodexSevenDayRateLimit(lines)?.usedPercent).toBe(10);
  });

  it('skips a trailing line cut off mid-write and returns the earlier observation', () => {
    const lines = [
      tokenCountLine(
        '2026-11-18T01:00:00.000Z',
        rateLimits(window(10080, 10, 1795004568), null),
      ),
      '{"timestamp":"2026-11-18T02:00:00.000Z","payload":{"rate_limits":{"primary":',
    ];
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(findLatestCodexSevenDayRateLimit(lines)?.usedPercent).toBe(10);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        'incomplete trailing Codex rollout line',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('rethrows the parse failure when no earlier line carries an observation', () => {
    const lines = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }),
      '{"timestamp":"2026-11-18T02:00:00.000Z","payload":{"rate_limits":{"primary":',
    ];
    expect(() => findLatestCodexSevenDayRateLimit(lines)).toThrow(SyntaxError);
  });

  it('rethrows a parse failure on a line that is not the last one', () => {
    const lines = [
      tokenCountLine(
        '2026-11-18T01:00:00.000Z',
        rateLimits(window(10080, 10, 1795004568), null),
      ),
      '{"timestamp":"2026-11-18T02:00:00.000Z","payload":{"rate_limits":{"primary":',
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }),
    ];
    expect(() => findLatestCodexSevenDayRateLimit(lines)).toThrow(SyntaxError);
  });

  it('returns null when no line carries a 7-day window', () => {
    expect(
      findLatestCodexSevenDayRateLimit([
        JSON.stringify({ type: 'event_msg', payload: {} }),
      ]),
    ).toBeNull();
    expect(findLatestCodexSevenDayRateLimit([])).toBeNull();
  });
});

describe('isCodexSevenDayWindowReset', () => {
  const RESETS_AT = 1795004568;
  const cases: { name: string; now: number; expected: boolean }[] = [
    {
      name: 'is false one second before resets_at',
      now: RESETS_AT - 1,
      expected: false,
    },
    { name: 'is true exactly at resets_at', now: RESETS_AT, expected: true },
    { name: 'is true after resets_at', now: RESETS_AT + 3600, expected: true },
  ];

  it.each(cases)('$name', ({ now, expected }) => {
    expect(isCodexSevenDayWindowReset(RESETS_AT, now)).toBe(expected);
  });
});

describe('isCodexUsageLimitExceededLine', () => {
  const taskCompleteLine = (codexErrorInfo: string | null): string =>
    JSON.stringify({
      timestamp: '2026-12-01T10:00:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'task_complete',
        error: {
          message: 'You have hit your usage limit.',
          codex_error_info: codexErrorInfo,
        },
      },
    });
  const cases: { name: string; line: string; expected: boolean }[] = [
    {
      name: 'is true for a task_complete error with usage_limit_exceeded',
      line: taskCompleteLine('usage_limit_exceeded'),
      expected: true,
    },
    {
      name: 'is false for a task_complete error with another codex_error_info',
      line: taskCompleteLine('internal_server_error'),
      expected: false,
    },
    {
      name: 'is false for a task_complete event without an error',
      line: JSON.stringify({
        timestamp: '2026-12-01T10:00:00.000Z',
        type: 'event_msg',
        payload: { type: 'task_complete' },
      }),
      expected: false,
    },
    {
      name: 'is false for a line that does not mention the error code',
      line: JSON.stringify({
        timestamp: '2026-12-01T10:00:00.000Z',
        type: 'event_msg',
        payload: { type: 'token_count', info: null },
      }),
      expected: false,
    },
  ];
  it.each(cases)('$name', ({ line, expected }) => {
    expect(isCodexUsageLimitExceededLine(line)).toBe(expected);
  });
});

describe('codexUsageLimitMessageResetEpochSeconds', () => {
  const messageAt = (text: string): string =>
    `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${text}.`;
  const utcSeconds = (
    year: number,
    monthIndex: number,
    day: number,
    hour: number,
    minute: number,
  ): number => Date.UTC(year, monthIndex, day, hour, minute) / 1000;
  const cases: { name: string; message: string; expected: number | null }[] = [
    {
      name: 'parses the reset time printed by Codex (2nd, PM)',
      message: messageAt('Dec 2nd, 2026 12:23 PM'),
      expected: utcSeconds(2026, 11, 2, 12, 23),
    },
    {
      name: 'parses the 1st ordinal suffix',
      message: messageAt('Dec 1st, 2026 1:00 AM'),
      expected: utcSeconds(2026, 11, 1, 1, 0),
    },
    {
      name: 'parses the 3rd ordinal suffix',
      message: messageAt('Jan 3rd, 2027 9:05 AM'),
      expected: utcSeconds(2027, 0, 3, 9, 5),
    },
    {
      name: 'parses the 11th and 12th ordinal suffixes as teens',
      message: messageAt('Dec 11th, 2026 11:59 PM'),
      expected: utcSeconds(2026, 11, 11, 23, 59),
    },
    {
      name: 'parses 12 AM as midnight',
      message: messageAt('Dec 12th, 2026 12:00 AM'),
      expected: utcSeconds(2026, 11, 12, 0, 0),
    },
    {
      name: 'parses 12 PM as noon',
      message: messageAt('Dec 12th, 2026 12:00 PM'),
      expected: utcSeconds(2026, 11, 12, 12, 0),
    },
    {
      name: 'parses 21st and 22nd ordinal suffixes',
      message: messageAt('Dec 22nd, 2026 3:30 PM'),
      expected: utcSeconds(2026, 11, 22, 15, 30),
    },
    {
      name: 'returns null when the message has no reset time',
      message: 'You’ve hit your usage limit.',
      expected: null,
    },
    {
      name: 'returns null for a day that does not exist in the month',
      message: messageAt('Feb 30th, 2027 12:00 PM'),
      expected: null,
    },
    {
      name: 'returns null for a minute outside 0 to 59',
      message: messageAt('Dec 2nd, 2026 12:60 PM'),
      expected: null,
    },
    {
      name: 'returns null for an hour outside 1 to 12',
      message: messageAt('Dec 2nd, 2026 13:23 PM'),
      expected: null,
    },
  ];
  it.each(cases)('$name', ({ message, expected }) => {
    expect(codexUsageLimitMessageResetEpochSeconds(message)).toBe(expected);
  });
});
