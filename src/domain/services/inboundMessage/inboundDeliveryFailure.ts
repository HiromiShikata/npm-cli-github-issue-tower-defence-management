import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const isDeliveryFailureInboundMessage = (
  message: InboundMessage,
): boolean => {
  if (message.channel !== 'gmail' || message.senderAddress === '') return false;
  const localPart = message.senderAddress.split('@')[0];
  return (
    localPart.toLowerCase() === 'mailer-daemon' ||
    localPart.toLowerCase() === 'postmaster'
  );
};
