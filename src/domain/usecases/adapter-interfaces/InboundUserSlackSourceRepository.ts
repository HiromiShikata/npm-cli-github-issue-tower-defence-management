import type { SlackRawMessage } from '../../services/inboundMessage/inboundSlackMessage';

export type SlackMentionHit = {
  channelId: string;
  raw: SlackRawMessage;
};

export interface InboundUserSlackSourceRepository {
  resolveUserId(): Promise<string>;
  listDirectConversationIds(): Promise<string[]>;
  readChannelHistorySince(
    channelId: string,
    oldestTs: string,
  ): Promise<SlackRawMessage[]>;
  searchMentionsSince(
    userId: string,
    oldestTs: string | null,
  ): Promise<SlackMentionHit[]>;
}
