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
  if (!record(i.data)) return null;
  const data = i.data;
  const m = record(data.message) ? data.message : null;
  if (
    !m ||
    typeof m.name !== 'string' ||
    typeof m.sender !== 'object' ||
    m.sender === null ||
    !record(m.sender) ||
    typeof m.sender.name !== 'string' ||
    typeof m.createTime !== 'string' ||
    typeof m.text !== 'string'
  )
    return null;
  const sender = m.sender.name;
  const thread =
    record(m.thread) && typeof m.thread.name === 'string'
      ? m.thread.name
      : m.name;
  const space = record(m.space) ? m.space : null;
  const isDirectMessage =
    space !== null &&
    (space.spaceType === 'DIRECT_MESSAGE' || space.type === 'DM');
  const spaceName =
    space !== null && typeof space.name === 'string' ? space.name : null;
  const directMessageSpaceName =
    isDirectMessage && spaceName !== null ? spaceName : null;
  return {
    ...(directMessageSpaceName === null ? {} : { directMessageSpaceName }),
    ...(spaceName === null ? {} : { chatSpaceName: spaceName }),
    messageId: m.name,
    channel: 'chat',
    conversationId: thread,
    senderAddress: sender,
    senderDisplayName:
      typeof m.sender.displayName === 'string' &&
      m.sender.displayName.trim() !== ''
        ? m.sender.displayName.trim()
        : null,
    sentAtIso: m.createTime,
    subject: '',
    body: m.text,
    labelIds: [],
    isSentByMailbox: sender === mailboxUserName,
  };
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
