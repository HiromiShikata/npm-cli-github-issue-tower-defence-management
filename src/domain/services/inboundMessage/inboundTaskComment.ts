import { inboundBodyExcerptOf } from './inboundTriage';
import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS = 500;

export const inboundMessageKeyOf = (message: InboundMessage): string =>
  `${message.channel}:${message.messageId}`;

export const inboundTaskCommentBodyOf = (message: InboundMessage): string =>
  [
    `Sender: ${message.senderAddress}`,
    `Sent at (UTC): ${message.sentAtIso}`,
    `Channel: ${message.channel}`,
    `Conversation id: ${message.conversationId}`,
    `Subject: ${message.subject}`,
    '',
    inboundBodyExcerptOf(message.body).slice(
      0,
      INBOUND_COMMENT_EXCERPT_MAX_CHARACTERS,
    ),
  ].join('\n');

export const inboundNewTaskTitleOf = (message: InboundMessage): string =>
  `Inbound message from ${message.senderAddress}: ${message.subject}`.slice(
    0,
    200,
  );

export const inboundNewTaskBodyOf = (message: InboundMessage): string =>
  [
    'Created from an inbound message by the inbound message ingest.',
    '',
    inboundTaskCommentBodyOf(message),
  ].join('\n');
