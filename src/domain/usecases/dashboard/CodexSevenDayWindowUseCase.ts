export const CODEX_SEVEN_DAY_WINDOW_MINUTES = 10080;

export const CODEX_SEVEN_DAY_WINDOW_DIR_NAME = 'codex-seven-day-window';

const RATE_LIMITS_MARKER = '"rate_limits"';

export const CODEX_USAGE_LIMIT_EXCEEDED_CODE = 'usage_limit_exceeded';

export type CodexSevenDayRateLimitObservation = {
  capturedAt: string;
  usedPercent: number;
  resetsAtEpochSeconds: number;
};

export type CodexSevenDayWindowState = 'observed' | 'no-data' | 'error';

export type CodexSevenDayWindowStatus = {
  codexHome: string;
  state: CodexSevenDayWindowState;
  usedPercent: number | null;
  resetsAtEpochSeconds: number | null;
  capturedAt: string | null;
  errorMessage: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const finiteNumberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const sevenDayWindowOf = (
  window: unknown,
): { usedPercent: number; resetsAtEpochSeconds: number } | null => {
  if (!isRecord(window)) {
    return null;
  }
  if (window.window_minutes !== CODEX_SEVEN_DAY_WINDOW_MINUTES) {
    return null;
  }
  const usedPercent = finiteNumberOrNull(window.used_percent);
  const resetsAtEpochSeconds = finiteNumberOrNull(window.resets_at);
  if (usedPercent === null || resetsAtEpochSeconds === null) {
    return null;
  }
  return { usedPercent, resetsAtEpochSeconds };
};

const isValidTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

export const parseCodexRateLimitLine = (
  line: string,
): CodexSevenDayRateLimitObservation | null => {
  if (!line.includes(RATE_LIMITS_MARKER)) {
    return null;
  }
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed) || !isRecord(parsed.payload)) {
    return null;
  }
  const rateLimits = parsed.payload.rate_limits;
  if (!isRecord(rateLimits) || !isValidTimestamp(parsed.timestamp)) {
    return null;
  }
  const window =
    sevenDayWindowOf(rateLimits.primary) ??
    sevenDayWindowOf(rateLimits.secondary);
  if (window === null) {
    return null;
  }
  return { capturedAt: parsed.timestamp, ...window };
};

export const findLatestCodexSevenDayRateLimit = (
  lines: string[],
): CodexSevenDayRateLimitObservation | null => {
  let lastNonEmptyIndex = lines.length - 1;
  while (lastNonEmptyIndex >= 0 && (lines[lastNonEmptyIndex] ?? '') === '') {
    lastNonEmptyIndex -= 1;
  }
  let trailingSyntaxError: SyntaxError | null = null;
  for (let index = lastNonEmptyIndex; index >= 0; index -= 1) {
    let observation: CodexSevenDayRateLimitObservation | null;
    try {
      observation = parseCodexRateLimitLine(lines[index] ?? '');
    } catch (error) {
      if (index === lastNonEmptyIndex && error instanceof SyntaxError) {
        trailingSyntaxError = error;
        continue;
      }
      throw error;
    }
    if (observation !== null) {
      if (trailingSyntaxError !== null) {
        console.warn(
          `Skipping an incomplete trailing Codex rollout line: ${trailingSyntaxError.message}`,
        );
      }
      return observation;
    }
  }
  if (trailingSyntaxError !== null) {
    throw trailingSyntaxError;
  }
  return null;
};

export const isCodexSevenDayWindowReset = (
  resetsAtEpochSeconds: number,
  nowEpochSeconds: number,
): boolean => nowEpochSeconds >= resetsAtEpochSeconds;

export const isCodexUsageLimitExceededLine = (line: string): boolean => {
  if (!line.includes(CODEX_USAGE_LIMIT_EXCEEDED_CODE)) {
    return false;
  }
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed) || !isRecord(parsed.payload)) {
    return false;
  }
  const error = parsed.payload.error;
  return (
    isRecord(error) &&
    error.codex_error_info === CODEX_USAGE_LIMIT_EXCEEDED_CODE
  );
};

const CODEX_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const CODEX_RESET_TIME_PATTERN =
  /try again at (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:st|nd|rd|th), (\d{4}) (\d{1,2}):(\d{2}) (AM|PM)/;

export const codexUsageLimitMessageResetEpochSeconds = (
  message: string,
): number | null => {
  const match = CODEX_RESET_TIME_PATTERN.exec(message);
  if (match === null) {
    return null;
  }
  const [, monthName, day, year, hour12, minute, meridiem] = match;
  const monthIndex = CODEX_MONTH_NAMES.indexOf(monthName ?? '');
  const hour12Value = Number(hour12);
  if (hour12Value < 1 || hour12Value > 12) {
    return null;
  }
  const minuteValue = Number(minute);
  if (minuteValue > 59) {
    return null;
  }
  const hour24 = (hour12Value % 12) + (meridiem === 'PM' ? 12 : 0);
  const epochMilliseconds = Date.UTC(
    Number(year),
    monthIndex,
    Number(day),
    hour24,
    Number(minute),
  );
  const date = new Date(epochMilliseconds);
  if (date.getUTCDate() !== Number(day)) {
    return null;
  }
  return epochMilliseconds / 1000;
};

export const codexUsageLimitResetOfLine = (line: string): number | null => {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed) || !isRecord(parsed.payload)) {
    return null;
  }
  const error = parsed.payload.error;
  if (!isRecord(error) || typeof error.message !== 'string') {
    return null;
  }
  return codexUsageLimitMessageResetEpochSeconds(error.message);
};
