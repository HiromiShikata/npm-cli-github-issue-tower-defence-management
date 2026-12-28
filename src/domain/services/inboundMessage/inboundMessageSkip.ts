import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { isForwardingDeliveryFailureInboundMessage } from './inboundDeliveryFailure';

export type InboundSkipReason =
  'sentByMailbox' | 'draft' | 'skipLabel' | 'forwardingDeliveryFailure';

export const inboundMessageSkipReason = (
  message: InboundMessage,
  skipLabelIds: readonly string[],
): InboundSkipReason | null => {
  if (message.isSentByMailbox) return 'sentByMailbox';
  if (message.labelIds.includes('DRAFT')) return 'draft';
  if (message.labelIds.some((labelId) => skipLabelIds.includes(labelId)))
    return 'skipLabel';
  if (isForwardingDeliveryFailureInboundMessage(message))
    return 'forwardingDeliveryFailure';
  return null;
};

export const isSkippedInboundMessage = (
  message: InboundMessage,
  skipLabelIds: readonly string[],
): boolean => inboundMessageSkipReason(message, skipLabelIds) !== null;
