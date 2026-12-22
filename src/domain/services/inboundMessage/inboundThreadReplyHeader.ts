import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const lacksThreadReplyHeaderInboundMessage = (
  message: InboundMessage,
): boolean =>
  message.channel === 'gmail' && message.threadHeaders === 'noReplyHeader';
