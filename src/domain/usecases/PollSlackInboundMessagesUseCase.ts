import type { InboundSlackSourceRepository } from './adapter-interfaces/InboundSlackSourceRepository';
import type { InboundSlackCursorRepository } from './adapter-interfaces/InboundSlackCursorRepository';
import {
  slackInboundMessageOf,
  type SlackPolledEntry,
} from '../services/inboundMessage/inboundSlackMessage';
import type { SlackCursorMap } from '../services/inboundMessage/inboundSlackCursor';
export const SLACK_INITIAL_LOOKBACK_SECONDS = 3600;
export class PollSlackInboundMessagesUseCase {
  constructor(
    private readonly dependencies: {
      slackSource: InboundSlackSourceRepository;
      cursorRepository: InboundSlackCursorRepository;
    },
  ) {}
  async execute(input: { nowIso: string; botUserId: string }): Promise<{
    entries: SlackPolledEntry[];
    cursorsBefore: SlackCursorMap;
    initialCursors: SlackCursorMap;
    channelFailures: { channelId: string; reason: string }[];
  }> {
    const cursorsBefore = await this.dependencies.cursorRepository.read();
    const entries: SlackPolledEntry[] = [];
    const initialCursors: SlackCursorMap = {};
    const channelFailures: { channelId: string; reason: string }[] = [];
    const nowSeconds = Date.parse(input.nowIso) / 1000;
    for (const channelId of await this.dependencies.slackSource.listMemberChannelIds()) {
      const cursor = cursorsBefore[channelId];
      const oldestTs =
        cursor ?? String(nowSeconds - SLACK_INITIAL_LOOKBACK_SECONDS);
      if (cursor === undefined) initialCursors[channelId] = oldestTs;
      try {
        for (const raw of await this.dependencies.slackSource.readChannelHistorySince(
          channelId,
          oldestTs,
        )) {
          if (cursor !== undefined && Number(raw.ts) <= Number(cursor))
            continue;
          entries.push({
            channelId,
            ts: raw.ts,
            message: slackInboundMessageOf({
              channelId,
              raw,
              botUserId: input.botUserId,
            }),
          });
        }
      } catch (error) {
        channelFailures.push({
          channelId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { entries, cursorsBefore, initialCursors, channelFailures };
  }
}
