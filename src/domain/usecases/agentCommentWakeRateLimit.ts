export const AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS = 60 * 60 * 1000;

export const AGENT_COMMENT_WAKE_MAX_WAKES_PER_WINDOW = 2;

export const isAgentCommentWakeRateLimited = (
  wakeTimesMs: readonly number[],
  nowMs: number,
): boolean =>
  wakeTimesMs.filter(
    (wakeMs) =>
      wakeMs >= nowMs - AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS &&
      wakeMs <= nowMs,
  ).length >= AGENT_COMMENT_WAKE_MAX_WAKES_PER_WINDOW;

export const messageWakeCommentKeyOf = (messageId: string): string =>
  `message:${messageId}`;

export const isMessageWakeCommentKey = (commentKey: string): boolean =>
  commentKey.startsWith('message:');

export const AGENT_MESSAGE_WAKE_RETENTION_MILLISECONDS =
  7 * 24 * 60 * 60 * 1000;
