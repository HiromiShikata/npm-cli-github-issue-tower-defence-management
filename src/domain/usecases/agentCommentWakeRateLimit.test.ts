import {
  AGENT_COMMENT_WAKE_MAX_WAKES_PER_WINDOW,
  AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS,
  isAgentCommentWakeRateLimited,
} from './agentCommentWakeRateLimit';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-29T12:00:00Z');

describe('isAgentCommentWakeRateLimited', () => {
  it('uses a 60 minute window and allows two wakes in it', () => {
    expect(AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS).toBe(60 * MINUTE);
    expect(AGENT_COMMENT_WAKE_MAX_WAKES_PER_WINDOW).toBe(2);
  });

  it('allows a wake while fewer than two wakes are in the window', () => {
    expect(isAgentCommentWakeRateLimited([], NOW)).toBe(false);
    expect(isAgentCommentWakeRateLimited([NOW - 10 * MINUTE], NOW)).toBe(false);
  });

  it('blocks the third wake within 60 minutes', () => {
    expect(
      isAgentCommentWakeRateLimited(
        [NOW - 30 * MINUTE, NOW - 10 * MINUTE],
        NOW,
      ),
    ).toBe(true);
  });

  it('does not count wakes older than 60 minutes', () => {
    expect(
      isAgentCommentWakeRateLimited(
        [NOW - 61 * MINUTE, NOW - 90 * MINUTE, NOW - 10 * MINUTE],
        NOW,
      ),
    ).toBe(false);
  });
});
