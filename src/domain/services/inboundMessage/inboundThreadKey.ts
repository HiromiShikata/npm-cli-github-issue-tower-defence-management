import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const inboundThreadKeyOf = (message: InboundMessage): string =>
  message.directMessageSpaceName === undefined
    ? message.conversationId
    : `directMessageSpace:${message.directMessageSpaceName}`;
