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
export const slackInboundMessageOf = (input: {
  channelId: string;
  raw: SlackRawMessage;
  botUserId: string;
}): InboundMessage | null => {
  const { raw } = input;
  if (
    raw.bot_id !== undefined ||
    raw.user === undefined ||
    raw.user === input.botUserId ||
    raw.subtype !== undefined ||
    raw.text === undefined ||
    raw.text.trim() === ''
  )
    return null;
  const firstLine = raw.text.split('\n', 1)[0].trim().slice(0, 200);
  return {
    messageId: `${input.channelId}/${raw.ts}`,
    channel: 'slack',
    conversationId: `${input.channelId}/${raw.thread_ts ?? raw.ts}`,
    senderAddress: `slack:${raw.user}`,
    sentAtIso: new Date((Number(raw.ts) + 16 * 60 * 60) * 1000).toISOString(),
    subject: firstLine,
    body: raw.text,
    labelIds: [],
    isSentByMailbox: false,
  };
};
