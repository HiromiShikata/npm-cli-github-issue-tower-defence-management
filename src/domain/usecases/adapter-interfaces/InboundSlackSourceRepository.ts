import type { SlackRawMessage } from '../../services/inboundMessage/inboundSlackMessage';
export interface InboundSlackSourceRepository {
  listMemberChannelIds(): Promise<string[]>;
  readChannelHistorySince(
    channelId: string,
    oldestTs: string,
  ): Promise<SlackRawMessage[]>;
}
