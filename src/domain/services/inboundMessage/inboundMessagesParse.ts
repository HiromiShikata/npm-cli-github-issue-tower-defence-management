import type {
  InboundChannelKind,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';

const CHANNEL_KINDS: readonly InboundChannelKind[] = ['gmail', 'chat', 'slack'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringField = (
  record: Record<string, unknown>,
  key: string,
  path: string,
): string => {
  const value = record[key];
  if (typeof value !== 'string')
    throw new Error(`${path}.${key} must be a string`);
  return value;
};

export const parseInboundMessages = (raw: unknown): InboundMessage[] => {
  if (!Array.isArray(raw)) throw new Error('messages must be an array');
  return raw.map((item, index): InboundMessage => {
    const path = `messages[${index}]`;
    if (!isRecord(item)) throw new Error(`${path} must be an object`);
    const channel = item.channel;
    if (
      typeof channel !== 'string' ||
      !CHANNEL_KINDS.some((kind) => kind === channel)
    ) {
      throw new Error(
        `${path}.channel must be one of ${CHANNEL_KINDS.join(', ')}`,
      );
    }
    const labelIds = item.labelIds;
    if (
      !Array.isArray(labelIds) ||
      !labelIds.every((label) => typeof label === 'string')
    ) {
      throw new Error(`${path}.labelIds must be an array of strings`);
    }
    if (typeof item.isSentByMailbox !== 'boolean') {
      throw new Error(`${path}.isSentByMailbox must be a boolean`);
    }
    return {
      messageId: stringField(item, 'messageId', path),
      channel: channel as InboundChannelKind,
      conversationId: stringField(item, 'conversationId', path),
      senderAddress: stringField(item, 'senderAddress', path),
      sentAtIso: stringField(item, 'sentAtIso', path),
      subject: stringField(item, 'subject', path),
      body: stringField(item, 'body', path),
      labelIds,
      isSentByMailbox: item.isSentByMailbox,
    };
  });
};
