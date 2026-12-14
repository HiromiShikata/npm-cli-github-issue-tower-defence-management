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
    for (const entry of entries) {
      if (cursor !== null && Number(entry.ts) <= Number(cursor)) continue;
      if (entry.message !== null && !input.isFullyProcessed(entry.message))
        break;
      cursor = entry.ts;
    }
    if (
      cursor !== null &&
      (result[channelId] === undefined ||
        Number(cursor) > Number(result[channelId]))
    )
      result[channelId] = cursor;
  }
  return result;
};
