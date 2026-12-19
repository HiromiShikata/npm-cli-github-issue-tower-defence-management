import { inboundBodyExcerptOf } from './inboundTriage';
import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS = 500;

export const INBOUND_TASK_COMMENT_HEADER_LABELS = [
  'Sender',
  'Sent at (UTC)',
  'Channel',
  'Conversation id',
  'Subject',
] as const;

export const inboundMessageKeyOf = (message: InboundMessage): string =>
  `${message.channel}:${message.messageId}`;

export const inboundTaskCommentBodyOf = (message: InboundMessage): string =>
  [
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[0]}: ${message.senderAddress}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[1]}: ${message.sentAtIso}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[2]}: ${message.channel}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[3]}: ${message.conversationId}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[4]}: ${message.subject}`,
    '',
    inboundBodyExcerptOf(message.body).slice(
      0,
      INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS,
    ),
  ].join('\n');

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
