import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
export type SlackRawMessage = {
  ts: string;
  text?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  thread_ts?: string;
};
export type SlackPolledEntry = {
  channelId: string;
  ts: string;
  message: InboundMessage | null;
};
const SYSTEM_SUBTYPES = new Set([
  'channel_join',
  'channel_leave',
  'channel_topic',
  'channel_purpose',
  'channel_name',
  'channel_archive',
  'channel_unarchive',
  'bot_add',
  'bot_remove',
  'pinned_item',
  'unpinned_item',
  'message_changed',
  'message_deleted',
]);
export const slackInboundMessageOf = (input: {
  channelId: string;
  raw: SlackRawMessage;
  botUserId: string;
  selfUserId?: string;
}): InboundMessage | null => {
  const { raw } = input;
  if (
    raw.user === input.botUserId ||
    (input.selfUserId !== undefined && raw.user === input.selfUserId) ||
    (raw.subtype !== undefined && SYSTEM_SUBTYPES.has(raw.subtype)) ||
    raw.text === undefined ||
    raw.text.trim() === '' ||
    (raw.user === undefined && raw.bot_id === undefined)
  )
    return null;
  const firstLine = raw.text.split('\n', 1)[0].trim().slice(0, 200);
  const result: InboundMessage = {
    messageId: `${input.channelId}/${raw.ts}`,
    channel: 'slack',
    conversationId: `${input.channelId}/${raw.thread_ts ?? raw.ts}`,
    senderAddress:
      raw.bot_id !== undefined ? `bot:${raw.bot_id}` : `slack:${raw.user}`,
    sentAtIso: new Date(Number(raw.ts) * 1000).toISOString(),
    subject: firstLine,
    body: raw.text,
    labelIds: [],
    isSentByMailbox: false,
    senderDisplayName: null,
  };
  Object.defineProperty(result, 'senderDisplayName', {
    value: null,
    enumerable: false,
  });
  return result;
};
