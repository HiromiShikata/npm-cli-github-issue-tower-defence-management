import type { InboundSlackSourceRepository } from '../../domain/usecases/adapter-interfaces/InboundSlackSourceRepository';
import type { SlackRawMessage } from '../../domain/services/inboundMessage/inboundSlackMessage';
import {
  listSlackConversationIds,
  requestSlackWebApi,
  slackHistorySince,
  type SlackFetchFunction,
  type SlackResponse,
} from './SlackWebApiRequest';

export class SlackWebApiInboundSourceRepository implements InboundSlackSourceRepository {
  constructor(
    private readonly input: {
      botToken: string;
      channelTypes: ('public_channel' | 'private_channel')[];
      fetchFunction?: SlackFetchFunction;
    },
  ) {}

  private request(
    method: string,
    params: Record<string, string>,
  ): Promise<SlackResponse> {
    return requestSlackWebApi({
      token: this.input.botToken,
      method,
      params,
      fetchFunction: this.input.fetchFunction,
    });
  }

  listMemberChannelIds(): Promise<string[]> {
    return listSlackConversationIds({
      request: (method, params) => this.request(method, params),
      method: 'users.conversations',
      types: this.input.channelTypes.join(','),
    });
  }

  readChannelHistorySince(
    channelId: string,
    oldestTs: string,
  ): Promise<SlackRawMessage[]> {
    return slackHistorySince({
      request: (method, params) => this.request(method, params),
      channelId,
      oldestTs,
    });
  }
}
