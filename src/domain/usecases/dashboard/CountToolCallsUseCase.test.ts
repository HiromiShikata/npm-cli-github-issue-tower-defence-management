import {
  TOOL_CALL_WINDOW_MS,
  countToolCallsInWindow,
  pruneToolCallTimes,
} from './CountToolCallsUseCase';

describe('tool-call window', () => {
  it('counts the inclusive lower boundary without an upper bound', () => {
    const nowMs = Date.UTC(2026, 11, 29, 9, 0);
    expect(
      countToolCallsInWindow(
        [
          nowMs - TOOL_CALL_WINDOW_MS - 1,
          nowMs - TOOL_CALL_WINDOW_MS,
          nowMs,
          nowMs + 1,
        ],
        nowMs,
      ),
    ).toBe(3);
  });

  it('prunes old times while preserving order', () => {
    const nowMs = Date.UTC(2026, 11, 29, 9, 0);
    expect(
      pruneToolCallTimes(
        [nowMs - TOOL_CALL_WINDOW_MS - 1, nowMs - 1, nowMs + 1],
        nowMs,
      ),
    ).toEqual([nowMs - 1, nowMs + 1]);
  });
});
