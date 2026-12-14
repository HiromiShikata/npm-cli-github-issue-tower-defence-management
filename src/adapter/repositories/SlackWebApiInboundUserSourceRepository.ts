import type {
  InboundUserSlackSourceRepository,
  SlackMentionHit,
} from '../../domain/usecases/adapter-interfaces/InboundUserSlackSourceRepository';
import type { SlackRawMessage } from '../../domain/services/inboundMessage/inboundSlackMessage';
import {
  listSlackConversationIds,
  mentionHitOf,
  requestSlackWebApi,
  searchMatchesOf,
  slackHistorySince,
  type SlackFetchFunction,
  type SlackResponse,
} from './SlackWebApiRequest';

const SEARCH_PAGE_SIZE = '100';
const SEARCH_MAX_PAGES = 5;

export class SlackWebApiInboundUserSourceRepository implements InboundUserSlackSourceRepository {
  constructor(
    private readonly input: {
      userToken: string;
      fetchFunction?: SlackFetchFunction;
    },
  ) {}

  private request(
    method: string,
    params: Record<string, string>,
  ): Promise<SlackResponse> {
    return requestSlackWebApi({
      token: this.input.userToken,
      method,
      params,
      fetchFunction: this.input.fetchFunction,
    });
  }

  async resolveUserId(): Promise<string> {
    const body = await this.request('auth.test', {});
    if (typeof body.user_id !== 'string' || body.user_id === '')
      throw new Error('Slack auth.test returned no user_id');
    return body.user_id;
  }

  listDirectConversationIds(): Promise<string[]> {
    return listSlackConversationIds({
      request: (method, params) => this.request(method, params),
      method: 'conversations.list',
      types: 'im,mpim',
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

  async searchMentionsSince(
    userId: string,
    oldestTs: string | null,
  ): Promise<SlackMentionHit[]> {
    const hits: SlackMentionHit[] = [];
    for (let page = 1; page <= SEARCH_MAX_PAGES; page += 1) {
      const body = await this.request('search.messages', {
        query: `<@${userId}>`,
        sort: 'timestamp',
        sort_dir: 'desc',
        count: SEARCH_PAGE_SIZE,
        page: String(page),
      });
      const { matches, pages } = searchMatchesOf(body);
      let reachedOldestTs = false;
      for (const match of matches) {
        const hit = mentionHitOf(match);
        if (oldestTs !== null && Number(hit.raw.ts) <= Number(oldestTs)) {
          reachedOldestTs = true;
          continue;
        }
        hits.push(hit);
      }
      if (reachedOldestTs || page >= pages) return hits;
    }
    throw new Error(
      `Slack search.messages has more than ${SEARCH_MAX_PAGES} pages; narrow the mention window`,
    );
  }
}
