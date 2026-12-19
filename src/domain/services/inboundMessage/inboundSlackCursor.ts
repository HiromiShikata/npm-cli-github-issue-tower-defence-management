import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { SlackPolledEntry } from './inboundSlackMessage';
export type SlackCursorMap = Record<string, string>;
export const slackCursorsAfter = (input: {
  previous: SlackCursorMap;
  initial?: SlackCursorMap;
  entries: SlackPolledEntry[];
  isFullyProcessed: (message: InboundMessage) => boolean;
}): SlackCursorMap => {
  const result = { ...(input.initial ?? {}), ...input.previous };
  const channels = new Set(input.entries.map((entry) => entry.channelId));
  for (const channelId of channels) {
    const entries = input.entries
      .filter((entry) => entry.channelId === channelId)
      .sort((left, right) => Number(left.ts) - Number(right.ts));
    let cursor = result[channelId] ?? null;
    let blockedTimestamp: string | null = null;
    let timestampFailed = false;
    let cursorBeforeBlocked = cursor;
    let timestampStartCursor = cursor;
    let processedTimestamp: string | null = null;
    for (const entry of entries) {
      if (blockedTimestamp !== null && entry.ts !== blockedTimestamp) break;
      if (
        blockedTimestamp === null &&
        processedTimestamp !== entry.ts &&
        cursor !== null &&
        Number(entry.ts) <= Number(cursor)
      )
        continue;
      if (processedTimestamp !== entry.ts) {
        processedTimestamp = entry.ts;
        timestampStartCursor = cursor;
      }
      if (entry.message !== null && !input.isFullyProcessed(entry.message)) {
        blockedTimestamp = entry.ts;
        timestampFailed = true;
        cursorBeforeBlocked = timestampStartCursor;
        continue;
      }
      cursor = entry.ts;
    }
    if (timestampFailed && blockedTimestamp !== null)
      cursor = cursorBeforeBlocked;
    if (
      cursor !== null &&
      (result[channelId] === undefined ||
        Number(cursor) > Number(result[channelId]))
    )
      result[channelId] = cursor;
  }
  return result;
};
