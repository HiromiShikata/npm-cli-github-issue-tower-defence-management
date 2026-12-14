import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const isSkippedInboundMessage = (
  message: InboundMessage,
  skipLabelIds: readonly string[],
): boolean =>
  message.isSentByMailbox ||
  message.labelIds.includes('DRAFT') ||
  message.labelIds.some((labelId) => skipLabelIds.includes(labelId));
