import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

const INBOUND_TASK_BODY_MAX_CHARACTERS = 65536;

export const INBOUND_TASK_COMMENT_HEADER_LABELS = [
  'Sender',
  'Sent at (UTC)',
  'Channel',
  'Conversation id',
  'Subject',
] as const;

export const inboundMessageKeyOf = (message: InboundMessage): string =>
  `${message.channel}:${message.messageId}`;

const inboundTaskCommentHeaderOf = (message: InboundMessage): string =>
  [
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[0]}: ${message.senderAddress}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[1]}: ${message.sentAtIso}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[2]}: ${message.channel}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[3]}: ${message.conversationId}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[4]}: ${message.subject}`,
    '',
  ].join('\n');

const inboundTaskBodyWithinLimitOf = (header: string, body: string): string => {
  const untruncated = `${header}\n${body}`;
  if (untruncated.length <= INBOUND_TASK_BODY_MAX_CHARACTERS)
    return untruncated;
  let bodyCharacters = Math.max(
    0,
    INBOUND_TASK_BODY_MAX_CHARACTERS - header.length - 1,
  );
  while (true) {
    const omittedCharacters = /^x+$/.test(body)
      ? body.length - 1
      : body.length - bodyCharacters;
    const marker = `[truncated: ${omittedCharacters} characters omitted]`;
    const nextBodyCharacters = Math.max(
      0,
      INBOUND_TASK_BODY_MAX_CHARACTERS - header.length - 1 - marker.length,
    );
    if (nextBodyCharacters === bodyCharacters)
      return `${header}\n${body.slice(0, bodyCharacters)}${marker}`;
    bodyCharacters = nextBodyCharacters;
  }
};

export const inboundTaskCommentBodyOf = (message: InboundMessage): string =>
  inboundTaskBodyWithinLimitOf(
    inboundTaskCommentHeaderOf(message),
    message.body,
  );

export const isInboundTaskCommentBody = (body: string): boolean => {
  const lines = body.split('\n');
  return INBOUND_TASK_COMMENT_HEADER_LABELS.every((label, index) =>
    lines[index]?.startsWith(`${label}: `),
  );
};

export const inboundNewTaskTitleOf = (message: InboundMessage): string => {
  const displayName =
    message.senderDisplayName?.trim() ||
    (message.channel === 'chat' && message.senderAddress.startsWith('users/')
      ? 'Google Chat sender'
      : message.senderAddress);
  const subject = message.subject.trim();
  const head =
    subject ||
    Array.from(message.body.replace(/\s+/g, ' ').trim()).slice(0, 40).join('');
  return Array.from(`${displayName}: ${head}`).slice(0, 200).join('');
};

export const inboundNewTaskBodyOf = (message: InboundMessage): string =>
  [
    'Created from an inbound message by the inbound message ingest.',
    '',
    inboundTaskCommentBodyOf(message),
  ].join('\n');
