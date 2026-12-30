import type {
  InboundChannelKind,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';

const CHANNEL_KINDS: readonly InboundChannelKind[] = ['gmail', 'chat', 'slack'];

const stringArrayOf = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null;
  const strings: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    strings.push(item);
  }
  return strings;
};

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
    const channel = CHANNEL_KINDS.find((kind) => kind === item.channel);
    if (channel === undefined) {
      throw new Error(
        `${path}.channel must be one of ${CHANNEL_KINDS.join(', ')}`,
      );
    }
    const labelIds = stringArrayOf(item.labelIds);
    if (labelIds === null) {
      throw new Error(`${path}.labelIds must be an array of strings`);
    }
    if (typeof item.isSentByMailbox !== 'boolean') {
      throw new Error(`${path}.isSentByMailbox must be a boolean`);
    }
    const senderDisplayName =
      typeof item.senderDisplayName === 'string'
        ? item.senderDisplayName
        : null;
    return {
      messageId: stringField(item, 'messageId', path),
      channel,
      conversationId: stringField(item, 'conversationId', path),
      senderAddress: stringField(item, 'senderAddress', path),
      senderDisplayName,
      sentAtIso: stringField(item, 'sentAtIso', path),
      subject: stringField(item, 'subject', path),
      body: stringField(item, 'body', path),
      labelIds,
      isSentByMailbox: item.isSentByMailbox,
      ...(item.origin === 'calendarDecline'
        ? { origin: 'calendarDecline' as const }
        : {}),
    };
  });
};
