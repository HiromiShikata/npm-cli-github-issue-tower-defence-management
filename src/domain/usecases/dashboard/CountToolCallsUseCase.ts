export const TOOL_CALL_WINDOW_MS = 60 * 60 * 1000;

export const countToolCallsInWindow = (
  eventTimesMs: number[],
  nowMs: number,
): number =>
  eventTimesMs.filter((time) => time >= nowMs - TOOL_CALL_WINDOW_MS).length;

export const pruneToolCallTimes = (
  eventTimesMs: number[],
  nowMs: number,
): number[] =>
  eventTimesMs.filter((time) => time >= nowMs - TOOL_CALL_WINDOW_MS);
