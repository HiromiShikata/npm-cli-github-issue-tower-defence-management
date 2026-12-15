import type { SlackRawMessage } from '../../domain/services/inboundMessage/inboundSlackMessage';

export type SlackFetchFunction = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type SlackResponse = {
  ok: boolean;
  error?: string;
  channels?: unknown;
  messages?: unknown;
  user_id?: unknown;
  response_metadata?: { next_cursor?: string };
};

export type SlackRequest = (
  method: string,
  params: Record<string, string>,
) => Promise<SlackResponse>;

const LIST_PAGE_LIMIT = '200';
const CONVERSATION_LIST_MAX_PAGES = 20;
const HISTORY_MAX_PAGES = 10;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSlackResponse = (value: unknown): value is SlackResponse =>
  typeof value === 'object' &&
  value !== null &&
  'ok' in value &&
  typeof value.ok === 'boolean';

export const requestSlackWebApi = async (input: {
  token: string;
  cookie?: string;
  method: string;
  params: Record<string, string>;
  fetchFunction?: SlackFetchFunction;
}): Promise<SlackResponse> => {
  const url = new URL(`https://slack.com/api/${input.method}`);
  Object.entries(input.params).forEach(([key, value]) =>
    url.searchParams.set(key, value),
  );
  const response = await (
    input.fetchFunction ?? ((requestUrl, init) => fetch(requestUrl, init))
  )(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${input.token}`,
      ...(input.cookie === undefined ? {} : { Cookie: `d=${input.cookie}` }),
    },
  });
  if (!response.ok)
    throw new Error(`Slack request failed with status ${response.status}`);
  const body: unknown = JSON.parse(await response.text());
  if (!isSlackResponse(body))
    throw new Error(`Slack ${input.method} returned an invalid response`);
  if (!body.ok)
    throw new Error(
      `Slack ${input.method} failed: ${body.error ?? 'unknown error'}`,
    );
  return body;
};

const collectSlackPages = async <T>(input: {
  method: string;
  maxPages: number;
  fetchPage: (cursor: string) => Promise<SlackResponse>;
  itemsOf: (body: SlackResponse) => T[];
}): Promise<T[]> => {
  const items: T[] = [];
  let cursor = '';
  for (let page = 0; page < input.maxPages; page += 1) {
    const body = await input.fetchPage(cursor);
    items.push(...input.itemsOf(body));
    cursor = body.response_metadata?.next_cursor ?? '';
    if (!cursor) return items;
  }
  throw new Error(
    `Slack ${input.method} has more than ${input.maxPages} pages; narrow the poll window`,
  );
};

const recordsOf = (
  value: unknown,
  method: string,
): Record<string, unknown>[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isRecord))
    throw new Error(`Slack ${method} returned malformed items`);
  return value;
};

const stringFieldOf = (
  record: Record<string, unknown>,
  key: string,
  method: string,
): string => {
  const value = record[key];
  if (typeof value !== 'string')
    throw new Error(`Slack ${method} returned an item without ${key}`);
  return value;
};

const rawMessageOf = (
  record: Record<string, unknown>,
  method: string,
): SlackRawMessage => {
  return {
    ts: stringFieldOf(record, 'ts', method),
    ...(typeof record.text === 'string' ? { text: record.text } : {}),
    ...(typeof record.user === 'string' ? { user: record.user } : {}),
    ...(typeof record.bot_id === 'string' ? { bot_id: record.bot_id } : {}),
    ...(typeof record.subtype === 'string' ? { subtype: record.subtype } : {}),
    ...(typeof record.thread_ts === 'string'
      ? { thread_ts: record.thread_ts }
      : {}),
  };
};

export const listSlackConversationIds = (input: {
  request: SlackRequest;
  method: 'users.conversations' | 'conversations.list';
  types: string;
}): Promise<string[]> =>
  collectSlackPages({
    method: input.method,
    maxPages: CONVERSATION_LIST_MAX_PAGES,
    fetchPage: (cursor) =>
      input.request(input.method, {
        types: input.types,
        exclude_archived: 'true',
        limit: LIST_PAGE_LIMIT,
        ...(cursor ? { cursor } : {}),
      }),
    itemsOf: (body) =>
      recordsOf(body.channels, input.method).map((channel) =>
        stringFieldOf(channel, 'id', input.method),
      ),
  });

export const slackHistorySince = (input: {
  request: SlackRequest;
  channelId: string;
  oldestTs: string;
}): Promise<SlackRawMessage[]> =>
  collectSlackPages({
    method: 'conversations.history',
    maxPages: HISTORY_MAX_PAGES,
    fetchPage: (cursor) =>
      input.request('conversations.history', {
        channel: input.channelId,
        oldest: input.oldestTs,
        limit: LIST_PAGE_LIMIT,
        ...(cursor ? { cursor } : {}),
      }),
    itemsOf: (body) =>
      recordsOf(body.messages, 'conversations.history').map((message) =>
        rawMessageOf(message, 'conversations.history'),
      ),
  });

export const searchMatchesOf = (
  body: SlackResponse,
): { matches: Record<string, unknown>[]; pages: number } => {
  const messages = body.messages;
  if (!isRecord(messages))
    throw new Error('Slack search.messages returned no messages object');
  const paging = messages.paging;
  const pages =
    isRecord(paging) && typeof paging.pages === 'number' ? paging.pages : 1;
  return {
    matches: recordsOf(messages.matches, 'search.messages'),
    pages,
  };
};

export const mentionHitOf = (
  match: Record<string, unknown>,
): { channelId: string; raw: SlackRawMessage } => {
  const channel = match.channel;
  if (!isRecord(channel))
    throw new Error('Slack search.messages returned a match without channel');
  return {
    channelId: stringFieldOf(channel, 'id', 'search.messages'),
    raw: rawMessageOf(match, 'search.messages'),
  };
};
