import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
export const chatMessageEventToInboundMessage = (
  i: { ceType: string; data: unknown },
  mailboxUserName: string,
): InboundMessage | null => {
  if (
    i.ceType !== 'google.workspace.chat.message.v1.created' ||
    typeof i.data !== 'object' ||
    i.data === null
  )
    return null;
  const m = (i.data as { message?: Record<string, unknown> }).message;
  if (
    !m ||
    typeof m.name !== 'string' ||
    typeof m.sender !== 'object' ||
    m.sender === null ||
    typeof (m.sender as { name?: unknown }).name !== 'string' ||
    typeof m.createTime !== 'string' ||
    typeof m.text !== 'string'
  )
    return null;
  const sender = (m.sender as { name: string }).name;
  const thread =
    typeof (m.thread as { name?: unknown })?.name === 'string'
      ? (m.thread as { name: string }).name
      : m.name;
  return {
    messageId: m.name,
    channel: 'chat',
    conversationId: thread,
    senderAddress: sender,
    sentAtIso: m.createTime,
    subject: '',
    body: m.text,
    labelIds: [],
    isSentByMailbox: sender === mailboxUserName,
  };
};
