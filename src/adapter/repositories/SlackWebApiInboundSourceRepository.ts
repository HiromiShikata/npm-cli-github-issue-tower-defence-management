import type { InboundSlackSourceRepository } from '../../domain/usecases/adapter-interfaces/InboundSlackSourceRepository';
import type { SlackRawMessage } from '../../domain/services/inboundMessage/inboundSlackMessage';
type SlackResponse = {
  ok: boolean;
  error?: string;
  channels?: { id: string }[];
  messages?: SlackRawMessage[];
  response_metadata?: { next_cursor?: string };
};
const isSlackResponse = (value: unknown): value is SlackResponse =>
  typeof value === 'object' &&
  value !== null &&
  'ok' in value &&
  typeof value.ok === 'boolean';
export class SlackWebApiInboundSourceRepository implements InboundSlackSourceRepository {
  constructor(
    private readonly input: {
      botToken: string;
      channelTypes?: ('public_channel' | 'private_channel')[];
      fetchFunction?: (url: string, init: RequestInit) => Promise<Response>;
    },
  ) {}
  private async request(
    method: string,
    params: Record<string, string>,
  ): Promise<SlackResponse> {
    const url = new URL(`https://slack.com/api/${method}`);
    Object.entries(params).forEach(([key, value]) =>
      url.searchParams.set(key, value),
    );
    const response = await (
      this.input.fetchFunction ??
      ((requestUrl, init) => fetch(requestUrl, init))
    )(url.toString(), {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.input.botToken}` },
    });
    if (!response.ok)
      throw new Error(`Slack request failed with status ${response.status}`);
    const body: unknown = JSON.parse(await response.text());
    if (!isSlackResponse(body))
      throw new Error(`Slack ${method} returned an invalid response`);
    if (!body.ok)
      throw new Error(
        `Slack ${method} failed: ${body.error ?? 'unknown error'}`,
      );
    return body;
  }
  async listMemberChannelIds(): Promise<string[]> {
    const ids: string[] = [];
    let cursor = '';
    for (let page = 0; page < 20; page += 1) {
      const body = await this.request('users.conversations', {
        types: (
          this.input.channelTypes ?? ['public_channel', 'private_channel']
        ).join(','),
        exclude_archived: 'true',
        limit: '200',
        ...(cursor ? { cursor } : {}),
      });
      for (const channel of body.channels ?? []) ids.push(channel.id);
      cursor = body.response_metadata?.next_cursor ?? '';
      if (!cursor) break;
      if (page === 19)
        throw new Error(
          'Slack users.conversations has more than 20 pages; narrow the channel list',
        );
    }
    return ids;
  }
  async readChannelHistorySince(
    channelId: string,
    oldestTs: string,
  ): Promise<SlackRawMessage[]> {
    const messages: SlackRawMessage[] = [];
    let cursor = '';
    for (let page = 0; page < 10; page += 1) {
      const body = await this.request('conversations.history', {
        channel: channelId,
        oldest: oldestTs,
        limit: '200',
        ...(cursor ? { cursor } : {}),
      });
      messages.push(...(body.messages ?? []));
      cursor = body.response_metadata?.next_cursor ?? '';
      if (!cursor) break;
      if (page === 9)
        throw new Error(
          'Slack conversations.history has more than 10 pages; narrow the poll window',
        );
    }
    return messages;
  }
}
